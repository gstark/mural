# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "bambu3mf @ git+https://github.com/gstark/bambu3mf",
# ]
# ///
"""Build pen_lift.3mf: the horn-lift test rig, the new pen holder and the stand for the rig.

    uv run variants/mks-dlc32-v2.1/experiments/pen_lift/make_pen_lift_3mf.py [output.3mf]

Uses the same printer, filament and print settings as output/3mf/mural-dlc32-v2.1.3mf (make_3mf.py). Build
the STLs first with pen_lift_rig.py and rig_stand.py.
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

PARTS = [("pen lift rig", "pen_lift_rig.stl"), ("pen holder", "pen_holder.stl"), ("rig stand", "rig_stand.stl")]
OUT = os.path.join(HERE, "pen_lift.3mf")
GAP = 10.0


def main():
    out = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else OUT
    settings = json.load(open(SETTINGS))
    w, h = (int(float(v)) for v in settings["printable_area"][2].split("x"))
    project = BambuProject(
        bed_size=(w, h), app_version=APP_VERSION,
        printer_settings_id=settings["printer_settings_id"], print_settings_id=settings["print_settings_id"],
        filaments=[{"settings_id": s, "colour": c, "type": t} for s, c, t in
                   zip(settings["filament_settings_id"], settings["filament_colour"], settings["filament_type"])])
    plate = project.add_plate(name="Pen lift rig")
    meshes = [(name, read_stl(os.path.join(HERE, stl))) for name, stl in PARTS]
    sizes = [[max(v[i] for t in tris for v in t) for i in range(2)] for _, tris in meshes]
    x = (w - sum(s[0] for s in sizes) - GAP * (len(sizes) - 1)) / 2
    with tempfile.TemporaryDirectory() as tmp:
        for (name, tris), size in zip(meshes, sizes):
            path = os.path.join(tmp, f"{name}.stl")
            write_stl(path, tris)
            plate.add_stl(path, position=(x, (h - size[1]) / 2), extruder=FILAMENT_SLOT)
            x += size[0] + GAP
        project.save(out)
    write_settings(out, settings)
    print("wrote", os.path.relpath(out, REPO))


if __name__ == "__main__":
    main()
