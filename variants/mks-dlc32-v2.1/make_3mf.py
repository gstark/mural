# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "bambu3mf>=0.1.0",
# ]
# ///
"""Build output/3mf/mural-dlc32-v2.1.3mf: one Bambu Studio project with every part this variant prints.

    uv run variants/mks-dlc32-v2.1/make_3mf.py [output.3mf]

The project has 2 plates for a Bambu Lab P1S: the bottom alone on plate 1, and all other parts on
plate 2, in the layout from LAYOUT (arranged by hand in Bambu Studio; the parts nest). The bottom
has its own plate since it got 24 mm longer for the ball rollers: with it, the parts do not fit
on one plate. Every part prints with filament slot FILAMENT_SLOT, so a plate needs no prime tower. The complete
project settings (printer, process, filaments) are in bambu_project_settings.config, saved from
Bambu Studio; PRINT_SETTINGS changes some of them.

The new cover, bottom, pen holder, motor carriers, belt guides and PD adapter come from output/stl/. Every other part comes from
the upstream plates in STLs/, which are only read. Each part is turned onto the same bed face as
upstream: Bambu Studio stores each mesh in its own axes, and the plate item holds the rotation
onto the bed. The new parts use the same axes as the upstream part they replace (the STEP axes
for the bottom, the cover and the carriers), so they take its rotation. The pen holder is the
exception: its STL already stands on the bed (ON_BED). The build has no spur gear: the stock
servo horn drives the pen holder.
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
    ("black parts.3mf", "cover.stl", os.path.join(STL, "cover.stl")),
    ("black parts.3mf", "left motor carrier - bb.stl", os.path.join(STL, "left_motor_carrier.stl")),
    ("black parts.3mf", "right motor carrier - bb.stl", os.path.join(STL, "right_motor_carrier.stl")),
    ("black parts.3mf", "pd clamp.stl", None),
    ("black parts.3mf", "pen.stl", os.path.join(STL, "pen_holder.stl")),
    ("black parts.3mf", "screen holder.stl", os.path.join(STL, "screen_holder.stl")),
    ("white parts.3mf", "bottom.stl", os.path.join(STL, "bottom.stl")),
    ("white parts.3mf", "left belt loop.stl", os.path.join(STL, "left_belt_loop.stl")),     # belt_loop.scad
    ("white parts.3mf", "right belt loop.stl", os.path.join(STL, "right_belt_loop.stl")),
]
ON_BED = {"pen.stl", "screen holder.stl", "left belt loop.stl", "right belt loop.stl"}     # replacements whose STL already stands on the bed, so they get no rotation
# Parts that upstream does not have. Their STL stands on the bed. (name, STL, bed position)
NEW_PARTS = [
    ("PD adapter - DLC32 V2.1.stl", os.path.join(STL, "pd_adapter.stl"), (78.00, 110.00)),   # below the PD clamp
    ("Servo clamp - DLC32 V2.1.stl", os.path.join(STL, "servo_clamp.stl"), (105.00, 45.00)), # above pen & screen holder
    # The 2 channel parts of each motor carrier (enclosure.py, "Swappable channels"). Places from a
    # footprint search with the same rules as LAYOUT (2026-11-29): 3 at the front left, 1 at the right edge.
    ("Left belt guide IN - DLC32 V2.1.stl", os.path.join(STL, "left_belt_guide_in.stl"), (24.00, 2.00)),
    ("Left belt guide OUT - DLC32 V2.1.stl", os.path.join(STL, "left_belt_guide_out.stl"), (51.50, 2.00)),
    ("Right belt guide IN - DLC32 V2.1.stl", os.path.join(STL, "right_belt_guide_in.stl"), (74.00, 2.00)),
    ("Right belt guide OUT - DLC32 V2.1.stl", os.path.join(STL, "right_belt_guide_out.stl"), (231.00, 9.50)),
]

# Part name: (turn about Z in degrees, bed position of the bounding-box min corner in mm), after
# the part is on its upstream bed face. The positions are for plate 2. Found by a footprint search (2026-11-24) with the true
# outlines of the parts, after the base became 10 mm longer: 3 mm between all parts, 2 mm from the
# bed edge, 6 mm from the bed exclusion area (0..18 x 0..28). The parts use 247 of the 256 mm.
# The motor carriers lie with the top of their plate on the bed (enclosure.carrier_in_plate_axes), so
# each has the mirrored outline and takes the place that the other carrier had (2026-11-25).
LAYOUT = {
    "bottom.stl": (90.0, None),         # alone on plate 1, in the middle
    "cover.stl": (0.0, (118.50, 125.50)),
    "left motor carrier - bb.stl": (0.0, (165.50, 3.00)),
    "right motor carrier - bb.stl": (0.0, (41.00, 168.50)),
    "pen.stl": (0.0, (103.50, 3.00)),
    "pd clamp.stl": (0.0, (72.00, 147.50)),
    "screen holder.stl": (0.0, (139.50, 3.00)),
    "left belt loop.stl": (0.0, (3.00, 136.00)),
    "right belt loop.stl": (0.0, (166.50, 58.50)),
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
    bottom_plate = project.add_plate(name="Bottom")
    other_plate = project.add_plate(name="Other parts")
    upstream = {p: upstream_parts(p) for p in {p for p, *_ in PARTS}}
    with tempfile.TemporaryDirectory() as tmp:
        for source, name, replacement in PARTS:
            tris, rot = upstream[source][name]
            degrees, corner = LAYOUT[name]
            if replacement:
                tris = read_stl(replacement)
                if name in ON_BED:
                    rot = turn_z(0.0)
                name = name.replace(".stl", " - DLC32 V2.1.stl")
            path = os.path.join(tmp, name)
            write_stl(path, on_bed(tris, rot, degrees))
            plate = other_plate if corner else bottom_plate
            plate.add_stl(path, position=corner, extruder=FILAMENT_SLOT)
        for name, stl, corner in NEW_PARTS:
            path = os.path.join(tmp, name)
            write_stl(path, on_bed(read_stl(stl), turn_z(0.0), 0.0))
            other_plate.add_stl(path, position=corner, extruder=FILAMENT_SLOT)
        os.makedirs(os.path.dirname(out), exist_ok=True)
        project.save(out)
    write_settings(out, settings)
    print("wrote", os.path.relpath(out, REPO))


if __name__ == "__main__":
    main()
