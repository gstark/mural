# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "bambu3mf @ git+https://github.com/gstark/bambu3mf",
# ]
# ///
"""Build pen_holder_test.3mf: the 9 pen holders of the test set on one plate, ready to print in PETG.

    uv run variants/mks-dlc32-v2.1/experiments/pen_holder_test/make_pen_test_3mf.py [output.3mf]

Uses the same printer, filament and print settings as mural-dlc32-v2.1.3mf (make_3mf.py). Build
stl/*.stl in this folder first with pen_holder_test.py. Each holder is its own object, named by its
label, in the same grid as on the bed: rows D, E, F from back to front, columns 1, 2, 3 from left.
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

STL_DIR = os.path.join(HERE, "stl")
OUT = os.path.join(HERE, "pen_holder_test.3mf")
PITCH = 40.0                        # grid pitch on the bed, as in pen_holder_test.py
LETTERS = "DEF"                     # tube diameter, as DIAMETER in pen_holder_test.py
DIGITS = "123"                      # rack key offset, as RACK_IN in pen_holder_test.py


def main():
    out = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else OUT
    settings = json.load(open(SETTINGS))
    w, h = (int(float(v)) for v in settings["printable_area"][2].split("x"))
    project = BambuProject(
        bed_size=(w, h), app_version=APP_VERSION,
        printer_settings_id=settings["printer_settings_id"], print_settings_id=settings["print_settings_id"],
        filaments=[{"settings_id": s, "colour": c, "type": t} for s, c, t in
                   zip(settings["filament_settings_id"], settings["filament_colour"], settings["filament_type"])])
    plate = project.add_plate(name="Pen holder test")
    x0, y0 = w / 2 - PITCH, h / 2 - PITCH     # the 3 x 3 grid, centred on the bed
    with tempfile.TemporaryDirectory() as tmp:
        for row, letter in enumerate(LETTERS):
            for col, digit in enumerate(DIGITS):
                label = letter + digit
                tris = read_stl(os.path.join(STL_DIR, f"{label}.stl"))
                path = os.path.join(tmp, f"{label}.stl")
                write_stl(path, tris)
                plate.add_stl(path, position=(x0 + col * PITCH, y0 + (2 - row) * PITCH), extruder=FILAMENT_SLOT)
        project.save(out)
    write_settings(out, settings)
    print("wrote", os.path.relpath(out, REPO))


if __name__ == "__main__":
    main()
