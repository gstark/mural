# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "bambu3mf>=0.1.0",
# ]
# ///
"""Build output/3mf/mural-dlc32-v2.1.3mf: one Bambu Studio project with every part this variant prints.

    uv run variants/mks-dlc32-v2.1/make_3mf.py [output.3mf]

The project has 1 plate for a Bambu Lab P1S, in the layout from LAYOUT and NEW_PARTS: the bottom in the
back right corner, and the other parts in the strips at its left and in front of it. The build has
no cover, so all parts fit on one plate. check_layout() stops the script if a part breaks a rule of
the layout. Every part prints with filament slot FILAMENT_SLOT, so the plate needs no prime tower. The complete
project settings (printer, process, filaments) are in bambu_project_settings.config, saved from
Bambu Studio; PRINT_SETTINGS changes some of them.

The build has no cover. The new bottom, pen holder, motor carriers, belt guides, belt loops, servo
clamp, screen holder, OLED bezel, cable clip and printed servo horns come from output/stl/. The upstream plates in STLs/ are only read:
they give each part its bed face. Bambu Studio stores each mesh in its own axes, and the plate item
holds the rotation onto the bed. The new parts use the same axes as the upstream part they replace
(the STEP axes for the bottom and the carriers), so they take its rotation. The pen holder is the
exception: its STL already stands on the bed (ON_BED). The build has no spur gear: a printed servo
horn drives the pen holder. The plate has one horn for each hole size; the user keeps the one that
presses onto the spline firmly.
"""

import json
import math
import os
import re
import struct
import sys
import tempfile
import zipfile

from bambu3mf import BambuProject

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
STL = os.path.join(HERE, "output", "stl")   # the parts that enclosure.py writes
OUT = os.path.join(HERE, "output", "3mf", "mural-dlc32-v2.1.3mf")
SETTINGS = os.path.join(HERE, "bambu_project_settings.config")
APP_VERSION = "BambuStudio-02.09.01.70"   # the version that saved bambu_project_settings.config

# Bambu PETG HF in bambu_project_settings.config, as upstream. The servo pilot holes were tested
# in PETG HF only.
FILAMENT_SLOT = 1

# Changes from bambu_project_settings.config. The servo rig printed with these (2026-11-22/23), so
# the tested servo pilot holes apply only with them.
PRINT_SETTINGS = {
    "wall_loops": "4",              # the small servo posts print almost solid
    "sparse_infill_density": "25%",
    "sparse_infill_pattern": "gyroid",  # grid crosses itself in one layer; the nozzle catches PETG there
    "bottom_shell_layers": "4",     # stiffer floor under the posts
}

# (upstream plate, upstream part, replacement STL or None)
PARTS = [
    ("black parts.3mf", "left motor carrier - bb.stl", os.path.join(STL, "left_motor_carrier.stl")),
    ("black parts.3mf", "right motor carrier - bb.stl", os.path.join(STL, "right_motor_carrier.stl")),
    ("black parts.3mf", "pen.stl", os.path.join(STL, "pen_holder.stl")),
    ("white parts.3mf", "bottom.stl", os.path.join(STL, "bottom.stl")),
    ("white parts.3mf", "left belt loop.stl", os.path.join(STL, "left_belt_loop.stl")),     # belt_loop.scad
    ("white parts.3mf", "right belt loop.stl", os.path.join(STL, "right_belt_loop.stl")),
]
ON_BED = {"pen.stl", "left belt loop.stl", "right belt loop.stl"}     # replacements whose STL already stands on the bed, so they get no rotation
# The layout of the plate (2026-11-29). The bottom is in the back right corner, 178 x 180 mm of the
# 256 x 256 mm bed. The other parts are in the strip at its left (71 mm wide) and the strip in front of
# it (69 mm deep). The rules, on the bounding boxes of the parts: BED_EDGE from the bed edge,
# PART_GAP between parts, and EXCLUSION_GAP from the bed exclusion area at the front left
# (bed_exclude_area in the settings, 18 x 28 mm) and from the nozzle load line. check_layout() tests them.
BED_EDGE, PART_GAP, EXCLUSION_GAP = 2.0, 3.0, 6.0
# The nozzle load line: the strip of filament that the P1S lays down before each print ("nozzle load
# line" in machine_start_gcode of the settings). It goes along the front of the bed at y 1.0 and 1.5,
# from x 18 to 240, with a short leg up to y 11 at its right end. (x0, y0, x1, y1) of its 2 legs, with
# the line width. The front row of parts was 2.3 mm from it at first, so the row is now at y 10.
LOAD_LINE = [(17.75, 0.75, 240.25, 1.75), (239.25, 0.75, 240.25, 11.25)]

# Parts that upstream does not have. Their STL stands on the bed. (name, STL, bed position of the bounding-box min corner)
NEW_PARTS = [
    # the left strip, from the back, below the 2 motor carriers
    ("OLED bezel - DLC32 V2.1.stl", os.path.join(STL, "oled_bezel.stl"), (5.00, 107.40)),
    ("Screen holder - DLC32 V2.1.stl", os.path.join(STL, "screen_holder.stl"), (50.50, 107.40)),
    ("Left belt guide OUT - DLC32 V2.1.stl", os.path.join(STL, "left_belt_guide_out.stl"), (5.00, 63.50)),
    ("Right belt guide OUT - DLC32 V2.1.stl", os.path.join(STL, "right_belt_guide_out.stl"), (30.60, 63.50)),
    # the front strip, from the left, after the pen holder
    ("Left belt guide IN - DLC32 V2.1.stl", os.path.join(STL, "left_belt_guide_in.stl"), (63.00, 10.00)),
    ("Right belt guide IN - DLC32 V2.1.stl", os.path.join(STL, "right_belt_guide_in.stl"), (90.70, 10.00)),
    ("Servo clamp - DLC32 V2.1.stl", os.path.join(STL, "servo_clamp.stl"), (118.40, 10.00)),
    ("Cable clip - DLC32 V2.1.stl", os.path.join(STL, "cable_clip.stl"), (171.60, 10.00)),
    # behind the servo clamp: one printed servo horn for each hole size (pen_lift.PRINTED_HORN_BORES)
    ("Servo horns - DLC32 V2.1.stl", os.path.join(STL, "servo_horns.stl"), (120.00, 41.00)),
]

# Part name: (turn about Z in degrees, bed position of the bounding-box min corner in mm), after
# the part is on its upstream bed face. The motor carriers lie with the top of their plate on the
# bed (enclosure.carrier_in_plate_axes).
LAYOUT = {
    "bottom.stl": (90.0, (75.80, 73.80)),
    "left motor carrier - bb.stl": (0.0, (5.00, 199.00)),
    "right motor carrier - bb.stl": (0.0, (5.00, 143.20)),
    "pen.stl": (0.0, (27.00, 10.00)),
    "left belt loop.stl": (0.0, (56.20, 77.40)),
    "right belt loop.stl": (0.0, (198.60, 10.00)),
}


def read_stl(path):
    data = open(path, "rb").read()
    n = struct.unpack("<I", data[80:84])[0]
    return [[struct.unpack("<3f", data[84 + 50 * i + 12 + 12 * k:84 + 50 * i + 24 + 12 * k]) for k in range(3)]
            for i in range(n)]


def write_stl(path, tris):
    with open(path, "wb") as f:
        f.write(b"\0" * 80 + struct.pack("<I", len(tris)))
        for t in tris:
            f.write(struct.pack("<3f", 0, 0, 0))
            for v in t:
                f.write(struct.pack("<3f", *v))
            f.write(b"\0\0")


def matrix(transform):
    """3MF transform string -> 3x3 rotation (rows) and translation; points are row vectors."""
    m = [float(x) for x in transform.split()]
    return [m[0:3], m[3:6], m[6:9]], m[9:12]


def apply(rot, p):
    return tuple(sum(p[i] * rot[i][j] for i in range(3)) for j in range(3))


def upstream_parts(plate):
    """{part name: (triangles in mesh axes, bed rotation)} from an upstream Bambu plate."""
    with zipfile.ZipFile(os.path.join(REPO, "STLs", plate)) as z:
        settings = z.read("Metadata/model_settings.config").decode()
        model = z.read("3D/3dmodel.model").decode()
        parts = {}
        for oid, block in re.findall(r'  <object id="(\d+)">(.*?)\n  </object>', settings, re.S):
            name = re.search(r'<metadata key="name" value="([^"]+)"', block).group(1)
            obj = re.search(rf'<object id="{oid}"[^>]*>\s*<components>\s*<component p:path="/([^"]+)"[^>]*'
                            r'transform="([^"]+)"', model)
            item = re.search(rf'<item objectid="{oid}"[^>]*transform="([^"]+)"', model).group(1)
            mesh = z.read(obj.group(1)).decode()
            verts = [tuple(map(float, v)) for v in
                     re.findall(r'<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"', mesh)]
            comp_rot, comp_t = matrix(obj.group(2))
            verts = [tuple(a + b for a, b in zip(apply(comp_rot, v), comp_t)) for v in verts]
            tris = [[verts[int(a)], verts[int(b)], verts[int(c)]] for a, b, c in
                    re.findall(r'<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"', mesh)]
            parts[name] = (tris, matrix(item)[0])
    return parts


def turn_z(degrees):
    a = math.radians(degrees)
    return [[math.cos(a), math.sin(a), 0.0], [-math.sin(a), math.cos(a), 0.0], [0.0, 0.0, 1.0]]


def on_bed(tris, rot, degrees):
    """Rotate onto the bed face, turn about Z, and move to the origin, so the part sits at z=0."""
    turn = turn_z(degrees)
    tris = [[apply(turn, apply(rot, v)) for v in t] for t in tris]
    lo = [min(v[i] for t in tris for v in t) for i in range(3)]
    return [[tuple(v[i] - lo[i] for i in range(3)) for v in t] for t in tris]


def check_layout(placed, settings):
    """Stop if a part breaks a rule of the layout. placed: [(name, x0, y0, x1, y1)], the bounding
    box of each part on the bed."""
    corners = [tuple(float(v) for v in p.split("x")) for p in settings["printable_area"]]
    bed_w, bed_h = max(c[0] for c in corners), max(c[1] for c in corners)
    ex = [tuple(float(v) for v in p.split("x")) for p in settings["bed_exclude_area"]]
    ex_w, ex_h = max(c[0] for c in ex), max(c[1] for c in ex)
    errors = []
    for i, (name, x0, y0, x1, y1) in enumerate(placed):
        if min(x0, y0, bed_w - x1, bed_h - y1) < BED_EDGE - 1e-6:
            errors.append(f"{name} is less than {BED_EDGE} mm from the bed edge: x {x0:.1f}..{x1:.1f}, y {y0:.1f}..{y1:.1f}")
        if x0 < ex_w + EXCLUSION_GAP - 1e-6 and y0 < ex_h + EXCLUSION_GAP - 1e-6:
            errors.append(f"{name} is less than {EXCLUSION_GAP} mm from the bed exclusion area")
        if any(max(a0 - x1, x0 - a1, b0 - y1, y0 - b1) < EXCLUSION_GAP - 1e-6 for a0, b0, a1, b1 in LOAD_LINE):
            errors.append(f"{name} is less than {EXCLUSION_GAP} mm from the nozzle load line")
        for other, a0, b0, a1, b1 in placed[i + 1:]:
            if max(a0 - x1, x0 - a1, b0 - y1, y0 - b1) < PART_GAP - 1e-6:
                errors.append(f"{name} and {other} are less than {PART_GAP} mm apart")
    if errors:
        raise SystemExit("layout:\n  " + "\n  ".join(errors))


def replace_in_zip(path, name, data):
    with zipfile.ZipFile(path) as z:
        files = {n: z.read(n) for n in z.namelist()}
    files[name] = data
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for n, d in files.items():
            z.writestr(n, d)


def write_settings(out, settings):
    """Put the complete settings, with PRINT_SETTINGS, into a project that bambu3mf saved.

    bambu3mf writes only preset names, and the Bambu Studio CLI crashes without the complete
    settings. Bambu Studio reloads the process preset by name when it opens a project and keeps
    only the keys listed in different_settings_to_system (process; each filament; printer), so list
    them. Also store them on each part, as per-object settings, which Bambu Studio always keeps."""
    settings = dict(settings, **PRINT_SETTINGS)
    settings["different_settings_to_system"] = (
        [";".join(sorted(PRINT_SETTINGS))] + [""] * len(settings["filament_settings_id"]) + [""])
    replace_in_zip(out, "Metadata/project_settings.config", json.dumps(settings, indent=4).encode())
    with zipfile.ZipFile(out) as z:
        model = z.read("Metadata/model_settings.config").decode()
    extra = "".join(f'<metadata key="{k}" value="{v}" />' for k, v in PRINT_SETTINGS.items())
    model, n = re.subn(r'(<metadata key="extruder" value="\d+" />)', lambda m: m.group(1) + extra, model)
    if n == 0:
        raise SystemExit("model_settings.config has no extruder entry to add the part settings after")
    replace_in_zip(out, "Metadata/model_settings.config", model.encode())


def main():
    out = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else OUT
    settings = json.load(open(SETTINGS))
    w, h = (int(float(v)) for v in settings["printable_area"][2].split("x"))
    project = BambuProject(
        bed_size=(w, h), app_version=APP_VERSION,
        printer_settings_id=settings["printer_settings_id"], print_settings_id=settings["print_settings_id"],
        filaments=[{"settings_id": s, "colour": c, "type": t} for s, c, t in
                   zip(settings["filament_settings_id"], settings["filament_colour"], settings["filament_type"])])
    plate = project.add_plate(name="Mural DLC32 V2.1")
    upstream = {p: upstream_parts(p) for p in {p for p, *_ in PARTS}}
    parts = []                                                  # (name, triangles on the bed at the origin, bed position)
    for source, name, replacement in PARTS:
        tris, rot = upstream[source][name]
        degrees, corner = LAYOUT[name]
        if replacement:
            tris = read_stl(replacement)
            if name in ON_BED:
                rot = turn_z(0.0)
            name = name.replace(".stl", " - DLC32 V2.1.stl")
        parts.append((name, on_bed(tris, rot, degrees), corner))
    parts += [(name, on_bed(read_stl(stl), turn_z(0.0), 0.0), corner) for name, stl, corner in NEW_PARTS]
    check_layout([(name, x, y, x + max(v[0] for t in tris for v in t), y + max(v[1] for t in tris for v in t))
                  for name, tris, (x, y) in parts], settings)
    with tempfile.TemporaryDirectory() as tmp:
        for name, tris, corner in parts:
            path = os.path.join(tmp, name)
            write_stl(path, tris)
            plate.add_stl(path, position=corner, extruder=FILAMENT_SLOT)
        os.makedirs(os.path.dirname(out), exist_ok=True)
        project.save(out)
    write_settings(out, settings)
    print("wrote", os.path.relpath(out, REPO))


if __name__ == "__main__":
    main()
