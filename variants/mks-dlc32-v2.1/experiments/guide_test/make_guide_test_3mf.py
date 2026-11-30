# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "bambu3mf>=0.1.0",
# ]
# ///
"""Build guide_test.3mf: the OUT channel parts with other shapes, one plate for each side.

    uv run variants/mks-dlc32-v2.1/experiments/guide_test/make_guide_test_3mf.py [output.3mf]

Uses the same printer, filament and print settings as output/3mf/mural-dlc32-v2.1.3mf (make_3mf.py).
Build the STLs first with guide_test.py.
"""

import json
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(os.path.dirname(HERE)))   # variants/mks-dlc32-v2.1

from make_3mf import (APP_VERSION, FILAMENT_SLOT, REPO, SETTINGS, read_stl, write_settings,
                      write_stl)
from bambu3mf import BambuProject

PARTS = [("OUT part, no floor", "out_hook_no_floor.stl"),
         ("OUT part, fin ramp", "out_hook_fin_ramp.stl"),
         ("OUT part, fin ramp, no floor", "out_hook_fin_ramp_no_floor.stl"),
         ("OUT part, tongue", "out_hook_tongue.stl"),
         ("OUT part, tall", "out_hook_tall.stl"),
         ("OUT part, fin ramp, tall", "out_hook_fin_ramp_tall.stl")]
OUT = os.path.join(HERE, "guide_test.3mf")
GAP = 10.0
MARGIN = 30.0     # from the left and right edges of the bed (the bed has an exclusion area in one corner)


def main():
    out = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else OUT
    settings = json.load(open(SETTINGS))
    w, h = (int(float(v)) for v in settings["printable_area"][2].split("x"))
    project = BambuProject(
        bed_size=(w, h), app_version=APP_VERSION,
        printer_settings_id=settings["printer_settings_id"], print_settings_id=settings["print_settings_id"],
        filaments=[{"settings_id": s, "colour": c, "type": t} for s, c, t in
                   zip(settings["filament_settings_id"], settings["filament_colour"], settings["filament_type"])])
    with tempfile.TemporaryDirectory() as tmp:
        for side in ("left", "right"):
            plate = project.add_plate(name=f"OUT parts for the {side} carrier")
            meshes = [(name, read_stl(os.path.join(HERE, f"{side}_{stl}"))) for name, stl in PARTS]
            sizes = [[max(v[i] for t in tris for v in t) for i in range(2)] for _, tris in meshes]
            # Rows from the front of the bed: a part that does not fit in a row starts the next row.
            rows, x = [[]], MARGIN
            for i, size in enumerate(sizes):
                if rows[-1] and x + size[0] > w - MARGIN:
                    rows.append([])
                    x = MARGIN
                rows[-1].append((i, x))
                x += size[0] + GAP
            y = (h - sum(max(sizes[i][1] for i, _ in row) for row in rows) - GAP * (len(rows) - 1)) / 2
            for row in rows:
                for i, x in row:
                    name, tris = meshes[i]
                    path = os.path.join(tmp, f"{side} {name}.stl")
                    write_stl(path, tris)
                    plate.add_stl(path, position=(x, y), extruder=FILAMENT_SLOT)
                y += max(sizes[i][1] for i, _ in row) + GAP
        project.save(out)
    write_settings(out, settings)
    print("wrote", os.path.relpath(out, REPO))


if __name__ == "__main__":
    main()
