# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "bambu3mf>=0.1.0",
# ]
# ///
"""Build calibration_pen.3mf: the calibration pen and its 4 scale strips on one plate.

    uv run variants/mks-dlc32-v2.1/experiments/calibration_pen/make_3mf.py [petg|pla]

The AMS slots are those of bambu_project_settings.config:
  petg (default): pen and strips in slot 2 (white PETG HF), marks in slot 1 (black PETG HF).
  pla: pen and strips in slot 4 (white PLA Matte), marks in slot 3 (blue PLA Matte).
Each strip is one object with 2 parts. Run openscad for the 3 STLs first (see calibration_pen.scad).
"""

import json
import os
import sys

from bambu3mf import BambuProject

HERE = os.path.dirname(os.path.abspath(__file__))
VARIANT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, VARIANT)
import make_3mf as M  # noqa: E402

# (body slot, marks slot, file name)
MATERIALS = {"petg": (2, 1, "calibration_pen.3mf"), "pla": (4, 3, "calibration_pen_pla.3mf")}


def main():
    body_slot, marks_slot, name = MATERIALS[sys.argv[1] if len(sys.argv) > 1 else "petg"]
    out = os.path.join(HERE, name)
    settings = json.load(open(M.SETTINGS))
    project = BambuProject(
        bed_size=(256, 256), app_version=M.APP_VERSION,
        printer_settings_id=settings["printer_settings_id"], print_settings_id=settings["print_settings_id"],
        filaments=[{"settings_id": s, "colour": c, "type": t} for s, c, t in
                   zip(settings["filament_settings_id"], settings["filament_colour"], settings["filament_type"])])
    plate = project.add_plate(name="Calibration pen")
    plate.add_stl(os.path.join(HERE, "calibration_pen_pen.stl"), position=(90, 120), extruder=body_slot)
    for i in range(4):
        plate.add_stl_group([(os.path.join(HERE, "calibration_pen_strip_body.stl"), body_slot),
                             (os.path.join(HERE, "calibration_pen_strip_marks.stl"), marks_slot)],
                            position=(120, 90 + 15 * i))
    project.save(out)
    M.write_settings(out, settings)
    print("wrote", out)


if __name__ == "__main__":
    main()
