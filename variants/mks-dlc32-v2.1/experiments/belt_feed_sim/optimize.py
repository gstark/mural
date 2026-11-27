# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = ["mujoco", "numpy", "shapely", "matplotlib"]
# ///
"""Search for the guide shapes of a motor carrier, with the model of belt_feed_sim.py.

The pulley feeds a new belt from the top rim (reverse=1 drive=1). There are 2 goals:

  input:   the belt meets the pulley where the straight strand meets it, and along its surface, and it does not go to the
           inner side of the carrier before the pulley.
  output:  the belt end finds the slack tunnel and goes through all of it.

Each goal has its own list of shapes, because the 2 sides of the pulley do not change each other. Each shape gets a set of
belts (curl, stiffness, cut of the end) and a set of position errors of the guides (shift_in, shift).

    uv run optimize.py input | output [RUNS.jsonl]      (writes results/optimize_input.txt or results/optimize_output.txt)
    uv run optimize.py NAME key=value ...

With a NAME, it runs the full check of one design: both sides, both feed directions, at the normal speed.
"""
import json
import os
import sys
from concurrent.futures import ProcessPoolExecutor

import belt_feed_sim as b

HERE = os.path.dirname(os.path.abspath(__file__))
# the carrier of 2026-11-27, and the feed. The speed is 2 times that of the case lists: the results are the same, in half the time.
CARRIER = dict(shoe_r=6.6, idler_gap=0.4, shoe_gap=0.4, funnel=1, drive=1, fmax=2.0, mu_groove=1.0, reverse=1, speed=0.04)
CURLS = (-0.03, 0.0, 0.03, 0.06)

INPUT = {"printed": {}, "fin": dict(fin_lip=1)}
for room in (0.2, 0.4, 0.7):
    for v1 in (-6.0, -3.0):
        for fin in (0, 1):
            INPUT[f"throat{room}_v{v1:g}" + ("_fin" if fin else "")] = dict(throat=room, throat_v1=v1, fin_lip=fin)
INPUT_BELTS = [dict(curl=c, ei=e, tip_tooth=t, shift_in=s) for c in CURLS for e in (10.0, 40.0) for t in (0, 1) for s in (-0.3, 0.3)]
INPUT_RUN = dict(stop_theta=30.0, feed=30.0)

OUTPUT = {"printed": {}, "lip": dict(lip_r=6.6)}
for v in (0.0, 1.0, 2.0):
    for deg in (10.0, 15.0, 22.0):
        OUTPUT[f"ramp_v{v:g}_{deg:g}deg"] = dict(lip_r=6.6, ramp=1, ramp_v=v, ramp_deg=deg)
for r in (6.6, 5.9, 5.3):
    for play in (0.3, 0.6):
        OUTPUT[f"strip{r}_play{play}"] = dict(strip_r=r, play=play)
OUTPUT_BELTS = [dict(curl=c, ei=20.0, tip_tooth=t, shift=s) for c in CURLS for t in (0, 1) for s in (0.0, 0.5, 1.0)]
OUTPUT_RUN = dict(exit_u=26.0, feed=58.0, length=75.0)


def one(job):
    name, params = job
    r = b.run(dict(b.BASE, **params))
    return name, params, r["result"], r["tip"], r["meas"]


def mean(xs):
    xs = [x for x in xs if x is not None]
    return sum(xs) / len(xs) if xs else float("nan")


def search(side):
    shapes, belts, how = (INPUT, INPUT_BELTS, INPUT_RUN) if side == "input" else (OUTPUT, OUTPUT_BELTS, OUTPUT_RUN)
    jobs = [(name, dict(CARRIER, **how, **shape, **belt)) for name, shape in shapes.items() for belt in belts]
    rows = {name: [] for name in shapes}
    with ProcessPoolExecutor() as ex:
        for name, params, result, tip, m in ex.map(one, jobs):
            rows[name].append((params, result, tip, m))
            print(f"{name:22s} {result:5s} tip {tip[0]:6.1f} {tip[1]:6.1f}", flush=True)
            if len(sys.argv) > 2:                    # every run, for another look at the numbers
                with open(sys.argv[2], "a") as f:
                    f.write(json.dumps(dict(name=name, params=params, result=result, tip=tip, meas=m)) + "\n")
    table = []
    for name, rs in rows.items():
        if side == "input":
            bad = sum(result != "grab" for _, result, _, m in rs)
            strayed = sum(m["inside"] for *_, m in rs)
            touch, attack, inner = (mean([m[k] for *_, m in rs]) for k in ("touch", "attack", "inner"))
            worst = max(m["inner"] for *_, m in rs)
            score = bad * 10 + touch / 10 + attack / 10 + inner            # 10 degrees count as 1 mm
            table.append((score, f"{name:22s} {bad:3d} of {len(rs)} fail   touch {touch:5.1f} deg   attack {attack:5.1f} deg   "
                                 f"inner {inner:4.2f} mm (worst {worst:4.2f}, past the pulley edge in {strayed:2d})   score {score:5.2f}"))
        else:
            by = {s: sum(result == "pass" for p, result, _, _ in rs if p["shift"] == s) for s in (0.0, 0.5, 1.0)}
            n = len(rs) // 3
            found = sum(m["found"] for *_, m in rs)
            torque = mean([m["torque"] for _, result, _, m in rs if result == "pass"])
            score = (len(rs) - sum(by.values())) * 10 + torque / 10
            table.append((score, f"{name:22s} pass {by[0.0]:2d} {by[0.5]:2d} {by[1.0]:2d} of {n} at 0, 0.5, 1.0 mm   found {found:2d} of {len(rs)}   "
                                 f"torque {torque:5.1f} N mm   score {score:5.2f}"))
    table.sort()
    with open(os.path.join(HERE, "results", f"optimize_{side}.txt"), "w") as f:
        for _, line in table:
            print(line)
            f.write(line + "\n")


def check(name, words):
    """One design: the input, the output with the position errors, and a feed from the slack tunnel. At the normal speed."""
    shape = {k: type(b.BASE[k])(float(v)) for k, v in (w.split("=") for w in words)}
    base = dict(CARRIER, speed=0.02, **shape)
    jobs = [("input", dict(base, **INPUT_RUN, **belt)) for belt in INPUT_BELTS]
    jobs += [("output", dict(base, **OUTPUT_RUN, **belt)) for belt in OUTPUT_BELTS]
    jobs += [("from tunnel", dict(base, reverse=0, curl=c, ei=e, tip_tooth=t)) for c in CURLS for e in (10.0, 40.0) for t in (0, 1)]
    good = {"input": 0, "output": 0, "from tunnel": 0}
    count = dict(good)
    inner = []
    with ProcessPoolExecutor() as ex:
        for part, params, result, tip, m in ex.map(one, jobs):
            count[part] += 1
            good[part] += result == ("grab" if part == "input" else "pass") and not m["inside"]
            if part == "input":
                inner.append(m["inner"])
    print(f"{name}: input {good['input']} of {count['input']} (inner side {mean(inner):.2f} mm, worst {max(inner):.2f}), "
          f"output {good['output']} of {count['output']}, from the slack tunnel {good['from tunnel']} of {count['from tunnel']}")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    if sys.argv[1] in ("input", "output"):
        search(sys.argv[1])
    else:
        check(sys.argv[1], sys.argv[2:])
