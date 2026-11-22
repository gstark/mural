# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "bambu3mf @ git+https://github.com/gstark/bambu3mf",
# ]
# ///
"""Build servo_rig.3mf: the pen-lift test rig on one plate, ready to print in PETG.

    uv run variants/mks-dlc32-v2.1/make_rig_3mf.py [output.3mf]

Starts from the variant's Bambu Studio settings (bambu_project_settings.config, a P1S with a
textured PEI plate) and changes only RIG_SETTINGS. Build stl/servo_rig.stl first with servo_rig.py.
"""

import json
import os
import sys
import tempfile
import zipfile

from make_3mf import APP_VERSION, HERE, REPO, SETTINGS, read_stl, replace_in_zip, write_stl
from bambu3mf import BambuProject

RIG_STL = os.path.join(HERE, "stl", "servo_rig.stl")
OUT = os.path.join(HERE, "servo_rig.3mf")
FILAMENT_SLOT = 1                   # Bambu PETG HF in bambu_project_settings.config

# Changes from the variant settings, for PETG and for screws in the servo posts.
RIG_SETTINGS = {
    "wall_loops": "4",              # the small servo posts print almost solid
    "sparse_infill_density": "25%",
    "sparse_infill_pattern": "gyroid",  # grid crosses itself in one layer; the nozzle catches PETG there
    "bottom_shell_layers": "4",     # stiffer floor under the posts
}


def main():
    out = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else OUT
    settings = json.load(open(SETTINGS))
    settings.update(RIG_SETTINGS)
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
    # bambu3mf writes only preset names; put in the complete settings, with the rig changes.
    # Bambu Studio reloads the process preset by name when it opens a project and keeps only the
    # keys listed in different_settings_to_system (process; each filament; printer), so list them.
    settings["different_settings_to_system"] = (
        [";".join(sorted(RIG_SETTINGS))] + [""] * len(settings["filament_settings_id"]) + [""])
    replace_in_zip(out, "Metadata/project_settings.config", json.dumps(settings, indent=4).encode())
    # Also store them on the part, as per-object settings, which Bambu Studio always keeps.
    with zipfile.ZipFile(out) as z:
        model = z.read("Metadata/model_settings.config").decode()
    marker = f'<metadata key="extruder" value="{FILAMENT_SLOT}" />'
    if marker not in model:
        raise SystemExit("model_settings.config has no extruder entry to add the part settings after")
    extra = "".join(f'<metadata key="{k}" value="{v}" />' for k, v in RIG_SETTINGS.items())
    replace_in_zip(out, "Metadata/model_settings.config", model.replace(marker, marker + extra, 1).encode())
    print("wrote", os.path.relpath(out, REPO))


if __name__ == "__main__":
    main()
