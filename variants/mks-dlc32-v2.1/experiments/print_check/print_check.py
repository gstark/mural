# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "scipy", "matplotlib"]
# ///
"""Find the places in a sliced project where the printer puts a line on nothing.

    uv run variants/mks-dlc32-v2.1/experiments/print_check/print_check.py [project.3mf | sliced.gcode.3mf] [--png DIR]

The script slices every plate of the project with the Bambu Studio command line, or it reads a
sliced file that Bambu Studio exported. Then it follows each line of each layer and measures how
far the line is from the plastic of the layer below, part by part. A mesh check cannot do this: a
flat face that points down can be a bridge with both ends on plastic, or a ring that starts in the
air. Only the tool paths show the difference.

A line is "in the air" where it is more than AIR from every line of the layer below. A stretch in
the air that goes more than DEEP from the layer below is one of these:

    loop in the air     a closed line with no support at all
    line in the air     an open line with no support at all
    free end            the line starts or ends in the air
    curved line         both ends are on plastic, but the line is not straight between them, so
                        the nozzle pulls it off its path
    long bridge         straight, both ends on plastic, longer than BRIDGE_MAX
    bridge              straight, both ends on plastic: no problem, only its length is reported

The first 4 are problems, a long bridge is a warning. A stretch that stays nearer than DEEP is an
overhang: the report gives only the total length of those.

Not a problem, and not reported: sparse infill, and lines over the sparse infill of the layer
below (the first solid layer over infill always bridges from infill line to infill line).

The script does not know supports: a part on supports has a gap under it, so the script would
report it. No part of this variant needs supports.

With --png, the script writes one picture for each place into DIR.
"""

import argparse
import itertools
import json
import math
import os
import re
import subprocess
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from collections import defaultdict
from dataclasses import dataclass

import numpy as np
from scipy.ndimage import distance_transform_edt, label
from scipy.spatial import cKDTree

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.join(os.path.dirname(os.path.dirname(HERE)), "output", "3mf", "mural-dlc32-v2.1.3mf")   # in variants/mks-dlc32-v2.1
BAMBU_STUDIO = "/Applications/BambuStudio.app/Contents/MacOS/BambuStudio"

SAMPLE = 0.2        # mm between the points that the script puts on each line
AIR = 0.35          # a point is in the air when it is farther than this from the lines of the layer
                    # below. A 0.42 mm line then has less than a quarter of its width on plastic.
DEEP = 1.0          # a stretch in the air counts only when it goes farther than this from the layer below
SAG = 0.8           # a line between 2 supports is curved when it leaves the straight line by more than this
BRIDGE_MAX = 30.0   # mm, a longer bridge gets a warning
INFILL_CELL = 8.0   # mm, the largest cell of the sparse infill that counts as closed
GRID = 0.2          # mm, the grid for the area of the sparse infill
NEAR = 2.0          # mm, findings of one layer that are this near are one place
SEAM = 0.8          # mm, a path is a loop when its 2 ends are this near

NOT_CHECKED = ("Sparse infill", "Support", "Support interface", "Support transition", "Skirt", "Brim", "Prime tower", "Custom")
PROBLEMS = ("loop in the air", "line in the air", "free end", "curved line")
KINDS = PROBLEMS + ("long bridge",)


@dataclass(eq=False)
class Layer:
    """The lines of one part in one layer, as points SAMPLE apart."""
    z: float
    pts: np.ndarray      # (n, 2) plate coordinates, mm
    feat: np.ndarray     # (n,) index into the list of line types
    path: np.ndarray     # (n,) number of the path. A path is a line that the nozzle prints without a travel.


@dataclass(eq=False)
class Finding:
    kind: str
    layer: int
    z: float
    pts: np.ndarray      # the points of the stretch in the air
    depth: float         # largest distance from the layer below
    span: float          # for a bridge: the distance between its 2 supports


# ----------------------------------------------------------------------------------------------
# Slice and read
# ----------------------------------------------------------------------------------------------
def slice_project(project, folder):
    """Slice all plates of a project. Returns the path of the sliced file."""
    if not os.path.exists(BAMBU_STUDIO):
        raise SystemExit(f"Bambu Studio is not at {BAMBU_STUDIO}")
    subprocess.run([BAMBU_STUDIO, "--slice", "0", "--outputdir", folder, "--export-3mf", "sliced.gcode.3mf", project],
                   capture_output=True, check=False)
    result = os.path.join(folder, "result.json")
    code = None
    if os.path.exists(result):
        with open(result) as f:
            code = json.load(f)["return_code"]
    if code != 0:
        raise SystemExit(f"Bambu Studio did not slice {project} (return code {code})")
    return os.path.join(folder, "sliced.gcode.3mf")


def read_sliced(path):
    """-> [(plate number, seconds, grams, {part id: name}, G-code text)]"""
    plates = []
    with zipfile.ZipFile(path) as z:
        for plate in ET.fromstring(z.read("Metadata/slice_info.config")).iter("plate"):
            meta = {m.get("key"): m.get("value") for m in plate.iter("metadata")}
            names = {int(o.get("identify_id")): o.get("name") for o in plate.iter("object")}
            gcode = z.read(f"Metadata/plate_{meta['index']}.gcode").decode("utf-8", "replace")
            plates.append((int(meta["index"]), int(meta["prediction"]), float(meta["weight"]), names, gcode))
    return plates


NUMBER = re.compile(r"([XYEIJ])(-?\d*\.?\d+)")


def read_gcode(gcode, part_ids):
    """-> ({part id: {layer number: Layer}}, list of line types). Arcs become chords."""
    if "\nM83" not in gcode:
        raise SystemExit("the G-code does not use relative extrusion (M83): this script cannot read it")
    feat_id = {}
    segs = defaultdict(list)             # (part, layer) -> [(x0, y0, x1, y1, line type, path)]
    heights = {}
    only = part_ids[0] if len(part_ids) == 1 else None      # a plate with one part has no part marks
    part, layer, feat, path, new_path, x, y = only, 0, 0, 0, True, 0.0, 0.0
    for line in gcode.split("\n"):
        if line.startswith(";"):
            if line.startswith("; CHANGE_LAYER"):
                layer, new_path = layer + 1, True
            elif line.startswith("; Z_HEIGHT:"):
                heights[layer] = float(line[11:])
            elif line.startswith("; FEATURE:"):
                feat = feat_id.setdefault(line[10:].strip(), len(feat_id))
            elif line.startswith("; start printing object"):
                part, new_path = int(line.rsplit(":", 1)[1]), True
            elif line.startswith("; stop printing object"):
                part, new_path = only, True
            continue
        if not line.startswith(("G1 ", "G2 ", "G3 ", "G0 ")):
            continue
        w = {k: float(v) for k, v in NUMBER.findall(line.split(";", 1)[0])}
        nx, ny = w.get("X", x), w.get("Y", y)
        if w.get("E", 0.0) > 0 and (nx != x or ny != y) and layer > 0 and part is not None:
            if new_path:
                path, new_path = path + 1, False
            out = segs[(part, layer)]
            if line[1] == "1":
                out.append((x, y, nx, ny, feat, path))
            else:
                cx, cy = x + w.get("I", 0.0), y + w.get("J", 0.0)
                r = math.hypot(x - cx, y - cy)
                a0, a1 = math.atan2(y - cy, x - cx), math.atan2(ny - cy, nx - cx)
                turn = (a1 - a0) % (2 * math.pi) if line[1] == "3" else -((a0 - a1) % (2 * math.pi))
                if turn == 0:
                    turn = 2 * math.pi if line[1] == "3" else -2 * math.pi
                n = max(1, math.ceil(abs(turn) * r / 0.3))
                px, py = x, y
                for k in range(1, n + 1):
                    a = a0 + turn * k / n
                    qx, qy = (nx, ny) if k == n else (cx + r * math.cos(a), cy + r * math.sin(a))
                    out.append((px, py, qx, qy, feat, path))
                    px, py = qx, qy
        elif nx != x or ny != y or w.get("E", 0.0) < 0:      # a travel or a retraction ends the path
            new_path = True
        x, y = nx, ny
    features = [name for name, _ in sorted(feat_id.items(), key=lambda kv: kv[1])]
    parts = defaultdict(dict)
    for (part, layer), s in segs.items():
        parts[part][layer] = sample(np.array(s), heights.get(layer, 0.0))
    return parts, features


def sample(s, z):
    """Put points SAMPLE apart on the segments (x0, y0, x1, y1, line type, path), and the end point of each path."""
    p0, p1, path = s[:, 0:2], s[:, 2:4], s[:, 5].astype(int)
    n = np.maximum(1, np.ceil(np.hypot(*(p1 - p0).T) / SAMPLE)).astype(int)
    last = np.r_[path[1:] != path[:-1], True]
    count = n + last
    seg = np.repeat(np.arange(len(s)), count)
    k = np.arange(count.sum()) - np.repeat(np.cumsum(count) - count, count)
    t = (k / n[seg])[:, None]
    return Layer(z, p0[seg] + t * (p1 - p0)[seg], s[seg, 4].astype(int), path[seg])


# ----------------------------------------------------------------------------------------------
# Check
# ----------------------------------------------------------------------------------------------
def over_infill(below, sparse, pts):
    """True for each point that is over the area of the sparse infill of the layer below.

    That area is the sparse lines with their cells closed (grown and shrunk by half of INFILL_CELL),
    cut by the other lines of the layer. Only the pieces that hold a sparse line count: a hole
    between 2 infill areas also closes, but the walls around it separate it from the infill."""
    is_sparse = below.feat == sparse
    if not is_sparse.any():
        return np.zeros(len(pts), bool)
    r = INFILL_CELL / 2 / GRID
    low = below.pts.min(axis=0) - INFILL_CELL
    shape = np.ceil((below.pts.max(axis=0) + INFILL_CELL - low) / GRID).astype(int) + 1

    def cells(p):
        ij = np.round((p - low) / GRID).astype(int)
        ok = ((ij >= 0) & (ij < shape)).all(axis=1)
        return ij, ok

    def raster(p):
        m = np.zeros(shape, bool)
        ij, _ = cells(p)
        m[ij[:, 0], ij[:, 1]] = True
        return m

    lines, walls = raster(below.pts[is_sparse]), raster(below.pts[~is_sparse])
    closed = distance_transform_edt(distance_transform_edt(~lines) <= r) > r
    pieces, _ = label(closed & (distance_transform_edt(~walls) > 2))
    infill = np.isin(pieces, np.unique(pieces[lines & (pieces > 0)]))
    infill = distance_transform_edt(~infill) <= 2            # up to the walls again
    ij, ok = cells(pts)
    out = np.zeros(len(pts), bool)
    out[ok] = infill[ij[ok, 0], ij[ok, 1]]
    return out


def check_part(layers, features):
    """-> (findings, mm of overhang by layer, longest bridge as (mm, layer))"""
    checked = ~np.isin(np.arange(len(features)), [features.index(f) for f in NOT_CHECKED if f in features])
    sparse = features.index("Sparse infill") if "Sparse infill" in features else -1
    findings, overhang, longest = [], defaultdict(float), (0.0, 0)
    numbers = sorted(layers)
    for below_n, n in itertools.pairwise(numbers):
        below, cur = layers[below_n], layers[n]
        d, _ = cKDTree(below.pts).query(cur.pts)
        air = (d > AIR) & checked[cur.feat]
        if not air.any():
            continue
        if (d[air] > DEEP).any():
            air &= ~over_infill(below, sparse, cur.pts)
        deep = np.unique(cur.path[air & (d > DEEP)])         # the paths that go far from the layer below
        for p in deep:
            i0, i1 = np.searchsorted(cur.path, [p, p + 1])
            a, dd, pts = air[i0:i1], d[i0:i1], cur.pts[i0:i1]
            closed = len(pts) * SAMPLE > 3 and np.hypot(*(pts[0] - pts[-1])) < SEAM      # a loop, open at its seam
            if a.all():
                findings.append(Finding("loop in the air" if closed else "line in the air", n, cur.z, pts, dd.max(), 0.0))
                continue
            if closed:                                      # start the loop on plastic
                shift = -int(np.argmin(a))
                a, dd, pts = np.roll(a, shift), np.roll(dd, shift), np.roll(pts, shift, axis=0)
            edges = np.flatnonzero(np.diff(np.r_[0, a.astype(int), 0]))
            for s, e in zip(edges[::2], edges[1::2]):
                if dd[s:e].max() <= DEEP:
                    overhang[n] += (e - s) * SAMPLE
                    continue
                if s == 0 or e == len(a):
                    kind, span = "free end", 0.0
                else:
                    a_pt, chord = pts[s - 1], pts[e] - pts[s - 1]
                    span = float(np.hypot(*chord))
                    off = pts[s:e] - a_pt
                    sag = np.abs(off[:, 0] * chord[1] - off[:, 1] * chord[0]).max() / span if span > 1e-6 else np.hypot(*off.T).max()
                    kind = "curved line" if sag > SAG else "long bridge" if span > BRIDGE_MAX else "bridge"
                if kind == "bridge":
                    longest = max(longest, (span, n))
                else:
                    findings.append(Finding(kind, n, cur.z, pts[s:e], float(dd[s:e].max()), span))
        overhang[n] += (air & ~np.isin(cur.path, deep)).sum() * SAMPLE
    return findings, overhang, longest


def places(findings):
    """Group the findings of one layer that are near each other. -> [[Finding]], farthest from the layer below first."""
    groups = []
    for f in findings:
        lo, hi = f.pts.min(axis=0) - NEAR, f.pts.max(axis=0) + NEAR
        near = [g for g in groups if g[0].layer == f.layer and any(
            (lo <= o.pts.max(axis=0)).all() and (o.pts.min(axis=0) <= hi).all() for o in g)]
        for g in near:
            groups.remove(g)
        groups.append([f] + [o for g in near for o in g])
    return sorted(groups, key=lambda g: (all(f.kind not in PROBLEMS for f in g), -max(f.depth for f in g)))


def describe(group):
    pts = np.concatenate([f.pts for f in group])
    lo, hi = pts.min(axis=0), pts.max(axis=0)
    kinds = ", ".join(f"{n} × {k}" for k in KINDS if (n := sum(f.kind == k for f in group)))
    f = group[0]
    text = (f"layer {f.layer} (z {f.z:.1f} mm) at x {(lo[0] + hi[0]) / 2:.1f} y {(lo[1] + hi[1]) / 2:.1f}, "
            f"{hi[0] - lo[0]:.1f} × {hi[1] - lo[1]:.1f} mm: {kinds}. {len(pts) * SAMPLE:.0f} mm of line, "
            f"up to {max(f.depth for f in group):.1f} mm from the layer below")
    spans = [f.span for f in group if f.kind == "long bridge"]
    return text + (f", longest bridge {max(spans):.1f} mm" if spans else "")


def picture(group, layers, name, path):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    f = group[0]
    numbers = sorted(layers)
    below, cur = layers[numbers[numbers.index(f.layer) - 1]], layers[f.layer]
    pts = np.concatenate([g.pts for g in group])
    c, half = (pts.min(axis=0) + pts.max(axis=0)) / 2, max(12.0, np.ptp(pts, axis=0).max() / 2 + 6)
    fig, ax = plt.subplots(figsize=(8, 8.4))
    for lay, color, size, text in ((below, "#9cc4e8", 9, "layer below"), (cur, "#404040", 1.2, "this layer")):
        ax.scatter(*lay.pts.T, s=size, c=color, linewidths=0, label=text)
    for kind, color in (("long bridge", "#e09000"), ("curved line", "#d000d0"), ("free end", "#e02020"),
                        ("line in the air", "#e02020"), ("loop in the air", "#e02020")):
        p = [g.pts for g in group if g.kind == kind]
        if p:
            ax.scatter(*np.concatenate(p).T, s=7, c=color, linewidths=0, label=kind)
    ax.set_xlim(c[0] - half, c[0] + half)
    ax.set_ylim(c[1] - half, c[1] + half)
    ax.set_aspect("equal")
    ax.set_title(f"{name}\nlayer {f.layer} (z {f.z:.1f} mm)", fontsize=11)
    ax.legend(loc="upper right", markerscale=3, fontsize=9)
    fig.tight_layout()
    fig.savefig(path, dpi=110)
    plt.close(fig)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("project", nargs="?", default=PROJECT, help="a Bambu Studio project, or a sliced .gcode.3mf")
    ap.add_argument("--png", metavar="DIR", help="write a picture of each place into this folder")
    args = ap.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        sliced = args.project if args.project.endswith(".gcode.3mf") else slice_project(os.path.abspath(args.project), tmp)
        plates = read_sliced(sliced)
    if args.png:
        os.makedirs(args.png, exist_ok=True)
    problems = 0
    for number, seconds, grams, names, gcode in plates:
        print(f"\nPlate {number}: {len(names)} parts, {seconds // 3600} h {seconds % 3600 // 60} min, {grams:.0f} g")
        parts, features = read_gcode(gcode, sorted(names))
        if any(f.startswith("Support") for f in features):
            print("  This plate has supports. The script does not know them: it reports the parts on them.")
        for part in sorted(parts, key=lambda p: names.get(p, "")):
            layers, name = parts[part], names.get(part, f"part {part}")
            findings, overhang, (span, span_layer) = check_part(layers, features)
            groups = places(findings)
            bad = [g for g in groups if any(f.kind in PROBLEMS for f in g)]
            problems += len(bad)
            print(f"\n  {name}: {len(layers)} layers")
            if overhang:
                worst = max(overhang, key=overhang.get)
                print(f"    overhang lines (less than {DEEP:.0f} mm from the layer below): {sum(overhang.values()):.0f} mm, "
                      f"of which {overhang[worst]:.0f} mm in layer {worst}")
            if span:
                print(f"    longest bridge: {span:.1f} mm, in layer {span_layer}")
            print(f"    {len(bad)} places with a line in the air, {len(groups) - len(bad)} with only a long bridge" if groups
                  else "    no line in the air")
            for i, g in enumerate(groups, 1):
                print(f"    {i}. {describe(g)}")
                if args.png:
                    safe = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
                    picture(g, layers, name, os.path.join(args.png, f"plate{number}_{safe}_layer{g[0].layer:03d}_{i}.png"))
    print(f"\n{problems} places with a line in the air")


if __name__ == "__main__":
    main()
