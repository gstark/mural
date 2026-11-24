# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "bambu3mf @ git+https://github.com/gstark/bambu3mf",
# ]
# ///
"""Build servo_rig.3mf: the pen-lift test rig, ready to print in PETG.

    uv run variants/mks-dlc32-v2.1/experiments/servo_rig/make_rig_3mf.py [output.3mf]

Uses the same printer, filament and print settings as mural-dlc32-v2.1.3mf (make_3mf.py). Build
servo_rig.stl first with servo_rig.py.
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

RIG_STL = os.path.join(HERE, "servo_rig.stl")
OUT = os.path.join(HERE, "servo_rig.3mf")


def main():
    out = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else OUT
    settings = json.load(open(SETTINGS))
    w, h = (int(float(v)) for v in settings["printable_area"][2].split("x"))
    project = BambuProject(
        bed_size=(w, h), app_version=APP_VERSION,
        printer_settings_id=settings["printer_settings_id"], print_settings_id=settings["print_settings_id"],
        filaments=[{"settings_id": s, "colour": c, "type": t} for s, c, t in
                   zip(settings["filament_settings_id"], settings["filament_colour"], settings["filament_type"])])
    plate = project.add_plate(name="Servo rig")
    tris = read_stl(RIG_STL)
    size = [max(v[i] for t in tris for v in t) for i in range(2)]
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "servo rig.stl")
        write_stl(path, tris)
        plate.add_stl(path, position=((w - size[0]) / 2, (h - size[1]) / 2), extruder=FILAMENT_SLOT)
        project.save(out)
    write_settings(out, settings)
    print("wrote", os.path.relpath(out, REPO))


if __name__ == "__main__":
    main()
