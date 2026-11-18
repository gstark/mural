# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "bambu3mf @ git+https://github.com/gstark/bambu3mf",
# ]
# ///
"""Build mural-dlc32-v2.1.3mf: one Bambu Studio project with every part this variant prints.

    uv run variants/mks-dlc32-v2.1/make_3mf.py

Plate 1 holds the black parts and plate 2 the white parts, as in the upstream plates. The printer,
process and filaments are the upstream ones (Bambu Lab H2S, 0.20mm Standard, PETG HF), copied
from the upstream plate.

The new cover and bottom come from stl/. Every other part comes from the upstream plates in STLs/,
which are only read. Each part is turned onto the same bed face as upstream: Bambu Studio stores
each mesh in the upstream STEP axes, and the plate item holds the rotation onto the bed. The new
parts use the same STEP axes, so they take the rotation of the upstream part they replace.
"""

import os
import re
import struct
import tempfile
import zipfile

from bambu3mf import BambuProject

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
OUT = os.path.join(HERE, "mural-dlc32-v2.1.3mf")

BED = (340, 320)                    # Bambu Lab H2S, as upstream
GAP = 10.0                          # between parts on a plate
APP_VERSION = "BambuStudio-02.06.01.55"   # upstream's version, which wrote the settings below
PRINTER = "Bambu Lab H2S 0.4 nozzle"
PROCESS = "0.20mm Standard @BBL H2S"
FILAMENTS = [
    {"settings_id": "Bambu PETG HF @BBL H2S", "colour": "#000000", "type": "PETG"},
    {"settings_id": "Bambu PETG HF @BBL H2S", "colour": "#FFFFFF", "type": "PETG"},
]

# plate name, filament slot, upstream plate, [(upstream part, replacement STL or None)]
PLATES = [
    ("Black parts", 1, "black parts.3mf", [
        ("cover.stl", os.path.join(HERE, "stl", "cover.stl")),
        ("left motor carrier - bb.stl", None),
        ("right motor carrier - bb.stl", None),
        ("pd clamp.stl", None),
        ("pen.stl", None),
        # "screen holder.stl" is not printed: the TS24 replaces the OLED
    ]),
    ("White parts", 2, "white parts.3mf", [
        ("bottom.stl", os.path.join(HERE, "stl", "bottom.stl")),
        ("left belt loop.stl", None),
        ("right belt loop.stl", None),
        ("pulley spacer.stl", None),
        ("Spur Gear (20 teeth).stl", None),
    ]),
]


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


def on_bed(tris, rot):
    """Rotate onto the bed face and move to the origin, so the part sits at z=0."""
    tris = [[apply(rot, v) for v in t] for t in tris]
    lo = [min(v[i] for t in tris for v in t) for i in range(3)]
    return [[tuple(v[i] - lo[i] for i in range(3)) for v in t] for t in tris]


def size(tris):
    return [max(v[i] for t in tris for v in t) for i in range(2)]


def shelf_layout(sizes):
    """Simple shelf packing, biggest part first. Returns (x, y) min corners, or raises."""
    order = sorted(range(len(sizes)), key=lambda i: -sizes[i][1])
    pos, x, y, shelf_h = [None] * len(sizes), GAP, GAP, 0.0
    for i in order:
        w, d = sizes[i]
        if x + w > BED[0] - GAP:
            x, y, shelf_h = GAP, y + shelf_h + GAP, 0.0
        if y + d > BED[1] - GAP:
            raise SystemExit("parts do not fit on one plate")
        pos[i] = (x, y)
        x += w + GAP
        shelf_h = max(shelf_h, d)
    return pos


def main():
    project = BambuProject(bed_size=BED, app_version=APP_VERSION, printer_settings_id=PRINTER,
                           print_settings_id=PROCESS, filaments=FILAMENTS)
    with tempfile.TemporaryDirectory() as tmp:
        for plate_name, slot, upstream, entries in PLATES:
            parts = upstream_parts(upstream)
            files = []
            for name, replacement in entries:
                tris, rot = parts[name]
                if replacement:
                    tris = read_stl(replacement)
                    name = name.replace(".stl", " - DLC32 V2.1.stl")
                path = os.path.join(tmp, name)
                write_stl(path, on_bed(tris, rot))
                files.append(path)
            plate = project.add_plate(name=plate_name)
            sizes = [size(read_stl(f)) for f in files]
            for path, xy in zip(files, shelf_layout(sizes)):
                plate.add_stl(path, position=xy, extruder=slot)
        project.save(OUT)
    use_upstream_settings(OUT)
    print("wrote", os.path.relpath(OUT, REPO))


def use_upstream_settings(path):
    """Replace bambu3mf's minimal project settings with the complete ones from the upstream plate.

    bambu3mf writes only the preset names. The Bambu Studio GUI fills in the rest, but the CLI
    crashes on the missing keys. The upstream plates hold the complete settings for the same
    printer, process and filaments (slot 1 black PETG HF, slot 2 white PETG HF).
    """
    with zipfile.ZipFile(os.path.join(REPO, "STLs", "black parts.3mf")) as z:
        settings = z.read("Metadata/project_settings.config")
    with zipfile.ZipFile(path) as z:
        files = {n: z.read(n) for n in z.namelist()}
    files["Metadata/project_settings.config"] = settings
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for n, d in files.items():
            z.writestr(n, d)


if __name__ == "__main__":
    main()
