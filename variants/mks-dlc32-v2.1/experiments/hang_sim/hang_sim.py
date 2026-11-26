# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = ["mujoco", "numpy"]
# ///
"""Static hang test of the Mural bot on a wall, in MuJoCo.

Question: why does the bot hang with its top edge on the wall and its bottom edge 8 to 11 mm away
(measured by the user on 2026-11-23), and where must the pulleys be for a flat bot?

World: X along the wall (to the right), Y out of the wall, Z up. The wall is the plane Y = 0.
Bot frame: origin on the wall face of the bottom plate, on the pen axis, at the height of the pulleys.
The body hangs BELOW the pulleys: the top edge is 29 mm above them and the bottom edge 125 mm below.
(In the STEP frame of enclosure.py, +z is down the wall.)

The bot is one rigid body. Each belt is a chain of rigid links from its pulley to its wall hook:
  * rotation about the belt width (flatwise bending): soft
  * rotation about the belt axis (twist): soft
  * rotation about the belt thickness (edgewise bending): stiffness EI_edge / link length
At the pulley the belt can turn about the pulley axis only. At the hook it is a free ball joint.
The belt length is fixed (the motors hold). The hooks start at the pulley distance and move to the
wall in t_ramp seconds, then the model settles for t_settle seconds.

Inputs that are measured: bot 485 g without belts, cable, pen and servo; one motor unit 147 g;
belt at the pulley 41 mm from the wall; hooks at the wall, 1219 mm apart; bot about 400 mm down.
Inputs that are estimated: the centre of mass (39 to 42 mm from the wall, from the weights and the
CAD positions, see mass_model.py), the belt edge stiffness EI_edge (0.03 to 0.10 N m2), the wall
friction (0.3) and the slack loop of the belt (20 g on the pulleys).

Run one case:      uv run hang_sim.py NAME key=value ...
Run a case list:   uv run hang_sim.py cases/pulley_distance.txt      (writes results/pulley_distance.txt)
Parameters are the keys of BASE, in SI units (metres, kilograms).
"""
import math
import sys

import mujoco
import numpy as np

G = 9.81
PLATE_X = 0.085                    # half width of the bottom plate
PLATE_Z = (-0.1247, 0.0293)        # bottom edge and top edge, from the pulley height: the body hangs BELOW the pulleys
PULLEY_X = 0.04475                 # pulleys at +- this from the pen axis
BELT_W, BELT_T, BELT_KGM = 0.006, 0.00138, 0.0085
ROLLER_R = 0.004235                # 1/3 inch nylon ball of the ball transfer units


def build(p):
    d, hy = p["pulley_y"], p["hook_y"]
    hooks = [(0.0, hy, 0.0), (p["hook_span"], hy, 0.0)]
    bot0 = np.array([p["bot_x"], 0.0003 + p["roller_h"], -p["drop"]])
    alpha = math.radians(p.get("init_pitch", 0.0))      # start with the bottom away from the wall
    # mass and centre of mass, with an optional hanging cable
    m_bot, com = p["mass"], np.array([0.0, p["com_y"], p["com_z"]])
    m_cab, cab = p["cable_mass"], np.array([0.0, 0.015, -0.11])
    m_loop, loop = p["loop_mass"], np.array([0.0, d, 0.0])     # slack belt loop, hangs from both pulleys
    m = m_bot + m_cab + m_loop
    com = (m_bot * com + m_cab * cab + m_loop * loop) / m
    belts, sites, eqs = "", "", ""
    info = []
    for side, (sx, hook) in enumerate(zip((-PULLEY_X, PULLEY_X), hooks)):
        pw = bot0 + np.array([sx, d, 0.0])
        dx, dz = hook[0] - pw[0], hook[2] - pw[2]
        length = math.sqrt(dx * dx + dz * dz + (hook[1] - pw[1]) ** 2)
        n = max(12, int(round(length / p["ds"])))
        ds = length / n
        th = math.atan2(dx, dz)
        ke, kf, kt = p["EI_edge"] / ds, p["EI_flat"] / ds, p["GJ"] / ds
        de, df = 2 * math.sqrt(ke * p["arm"]) * 0.7, 2 * math.sqrt(kf * p["arm"]) * 0.7 + 2e-5
        link_m = BELT_KGM * ds
        geom = (f'<geom type="box" size="{BELT_T/2} {BELT_W/2} {ds/2}" pos="0 0 {ds/2}" mass="{link_m}" '
                f'contype="0" conaffinity="0" rgba="0.1 0.6 0.1 1"/>')
        s = (f'<body name="b{side}_0" pos="{sx} {d} 0" quat="{math.cos(th/2)} 0 {math.sin(th/2)} 0">'
             f'<joint type="hinge" axis="0 1 0" damping="{df}" armature="{p["arm"]}"/>{geom}')
        for i in range(1, n):
            s += (f'<body name="b{side}_{i}" pos="0 0 {ds}">'
                  f'<joint type="hinge" axis="1 0 0" stiffness="{ke}" damping="{de}" armature="{p["arm"]}"/>'
                  f'<joint type="hinge" axis="0 1 0" stiffness="{kf}" damping="{df}" armature="{p["arm"]}"/>'
                  f'<joint type="hinge" axis="0 0 1" stiffness="{kt}" damping="{df}" armature="{p["arm"]}"/>{geom}')
        s += f'<site name="tip{side}" pos="0 0 {ds}" size="0.002"/>' + "</body>" * n
        belts += s
        sites += (f'<body name="hook{side}" mocap="true" pos="{hook[0]} {d} {hook[2]}">'
                  f'<site name="hook{side}" size="0.004" rgba="1 0 0 1"/></body>')
        eqs += f'<connect site1="tip{side}" site2="hook{side}" solref="0.003 1" solimp="0.99 0.999 0.0001"/>'
        info.append((length, n, ds))
    zc, zh = sum(PLATE_Z) / 2, (PLATE_Z[1] - PLATE_Z[0]) / 2
    # ball rollers in the plate: the balls stand roller_h out of the wall face. A pair at +-x for each row,
    # one roller on the pen axis when x is 0. Rolling is a contact with low friction.
    rollers = ""
    if p["roller_h"] > 0:
        rows = [(p["roller_top_x"], p["roller_top_z"]), (p["roller_low_x"], p["roller_low_z"])]
        for i, (rx, rz) in enumerate(rows):
            for j, x in enumerate((0.0,) if rx == 0 else (-rx, rx)):
                rollers += (f'<geom name="roller{i}{j}" type="sphere" size="{ROLLER_R}" pos="{x} {ROLLER_R - p["roller_h"]} {rz}" '
                            f'mass="0" friction="{p["roller_mu"]} 0.005 0.0001"/>')
    xml = f"""
<mujoco>
  <option timestep="{p['dt']}" integrator="implicitfast" gravity="0 0 -{G}"/>
  <default><geom solref="0.003 1" solimp="0.99 0.999 0.0001"/></default>
  <worldbody>
    <geom name="wall" type="plane" zaxis="0 1 0" size="3 3 0.1" friction="{p['mu']} 0.005 0.0001"/>
    {sites}
    <body name="bot" pos="{bot0[0]} {bot0[1] + PLATE_Z[1] * math.sin(alpha)} {bot0[2]}" quat="{math.cos(alpha/2)} {math.sin(alpha/2)} 0 0">
      <freejoint/>
      <inertial pos="{com[0]} {com[1]} {com[2]}" mass="{m}" diaginertia="0.00113 0.00218 0.00135"/>
      <geom name="plate" type="box" size="{PLATE_X} 0.0015 {zh}" pos="0 0.0015 {zc}" friction="{p['mu']} 0.005 0.0001"/>
      {rollers}
      {belts}
    </body>
  </worldbody>
  <equality>{eqs}</equality>
</mujoco>"""
    return xml, hooks, info


def run(p, verbose=False):
    xml, hooks, info = build(p)
    model = mujoco.MjModel.from_xml_string(xml)
    data = mujoco.MjData(model)
    model.dof_damping[:6] = [0.4, 0.4, 0.4, 0.002, 0.002, 0.002]     # settle the bot; no effect on the rest pose
    bot = model.body("bot").id
    steps_ramp, steps_all = int(p["t_ramp"] / p["dt"]), int((p["t_ramp"] + p["t_settle"]) / p["dt"])
    d, hy = p["pulley_y"], p["hook_y"]
    for k in range(steps_all):
        a = min(1.0, k / steps_ramp)
        for side in range(2):
            data.mocap_pos[side] = [hooks[side][0], d + (hy - d) * a, hooks[side][2]]
        mujoco.mj_step(model, data)
        if not np.isfinite(data.qpos).all():
            return {"error": f"diverged at step {k}"}
    R = data.xmat[bot].reshape(3, 3)
    pos = data.xpos[bot]
    def gap(x, z):
        return (pos + R @ np.array([x, 0.0, z]))[1] * 1000
    out = {
        "bottom_left": gap(-PLATE_X, PLATE_Z[0]), "bottom_right": gap(PLATE_X, PLATE_Z[0]),
        "top_left": gap(-PLATE_X, PLATE_Z[1]), "top_right": gap(PLATE_X, PLATE_Z[1]),
        "pitch_deg": math.degrees(math.atan2(-R[1, 2], R[2, 2])),      # + = bottom away from the wall
        "roll_deg": math.degrees(math.atan2(R[2, 0], R[0, 0])),
        "pos_mm": pos * 1000, "speed": float(np.abs(data.qvel[:6]).max()), "belts": info,
        "pen_gap": gap(0.0, 0.0),
    }
    # wall force: normal force of each contact, split into the upper and the lower half of the plate
    f6, up, low = np.zeros(6), 0.0, 0.0
    zmid = sum(PLATE_Z) / 2
    for i in range(data.ncon):
        mujoco.mj_contactForce(model, data, i, f6)
        zb = (R.T @ (data.contact[i].pos - pos))[2]
        if zb > zmid:
            up += f6[0]
        else:
            low += f6[0]
    out["wall_top_N"], out["wall_bottom_N"] = up, low
    return out


BASE = dict(pulley_y=0.041, hook_y=0.003, hook_span=1.219, drop=0.400, bot_x=0.0, mass=0.498, com_y=0.041,
            cable_mass=0.0, EI_edge=0.03, EI_flat=5e-5, GJ=2e-4, ds=0.02, arm=2e-6, mu=0.3, dt=2e-4,
            t_ramp=3.0, t_settle=6.0, init_pitch=0.0, com_z=-0.021, loop_mass=0.02,
            # rollers: off with roller_h 0. With rollers, pulley_y and com_y stay distances from the plate.
            roller_h=0.0, roller_top_x=0.0625, roller_top_z=0.001, roller_low_x=0.045, roller_low_z=-0.1337,
            roller_mu=0.03)

COLUMNS = ["bottom_left", "bottom_right", "top_left", "top_right", "pen_gap", "pitch_deg", "roll_deg",
           "wall_top_N", "wall_bottom_N", "speed"]


def parse(words):
    name = " ".join(w for w in words if "=" not in w)
    over = {k: float(v) for k, v in (w.split("=") for w in words if "=" in w)}
    return name, over


def one(words):
    name, over = parse(words)
    r = run({**BASE, **over})
    args = " ".join(f"{k}={v:g}" for k, v in over.items())
    if "error" in r:
        return f"{name}\t{args}\t{r['error']}"
    return f"{name}\t{args}\t" + "\t".join(f"{r[c]:.3g}" if c == "speed" else f"{r[c]:.3f}" for c in COLUMNS)


if __name__ == "__main__":
    import multiprocessing
    import os
    header = "name\tparameters\t" + "\t".join(COLUMNS) + "    (gaps in mm, + pitch = bottom away from the wall)"
    if len(sys.argv) == 2 and sys.argv[1].endswith(".txt"):
        cases = [line.split() for line in open(sys.argv[1]) if line.strip() and not line.startswith("#")]
        with multiprocessing.Pool(min(10, os.cpu_count() or 2)) as pool:
            lines = pool.map(one, cases)
        out = os.path.join(os.path.dirname(os.path.abspath(sys.argv[1])), "..", "results", os.path.basename(sys.argv[1]))
        with open(os.path.normpath(out), "w") as f:
            f.write(header + "\n" + "\n".join(lines) + "\n")
        print("wrote", os.path.normpath(out), len(lines), "cases")
    else:
        print(header)
        print(one(sys.argv[1:]))
