# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = [
#   "cadquery-ocp==7.7.2",
#   "numpy<2",
#   "matplotlib",
#   "bambu3mf>=0.1.0",
# ]
# ///
"""Spacers that lift both motor carriers 13 mm, so the belt leaves the pulley 41 mm from the wall.

    uv run variants/mks-dlc32-v2.1/experiments/belt_41mm/make_spacers.py

Question: is the low force toward the wall the reason the pen loses the wall at the lower corners?
That force is weight x (belt distance from the wall) / (depth below the hooks). Upstream has the
belt at 41 mm, this variant at 28 mm (MOTOR_DROP). The carrier holds the motor, the pulley, the
idler bearings and the belt guides, so a lift of the whole carrier moves the belt path out by
MOTOR_DROP and changes nothing inside it.

Writes into this folder:
  * carrier_spacers.stl: CARRIER_COUNT tubes, one under each carrier screw, between the top of its
    post in the bottom part and the underside of the carrier plate. 6 of the 7 posts in
    enclosure.CARRIER_SCREWS are under a carrier (3 each); the post at x 45 is not. 2 are spares.
  * homing_spacers.stl: 2 tubes, one under each homing thumb screw, on the pad of the ear. They are
    wider than the 11.8 mm hole of the belt loop, so the loop rests on the top of the tube, under
    the head, at the new belt height, and cannot slide down.
  * spacers.3mf: both on one plate (PETG HF, as the build).
  * preview.png
"""

import json
import math
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
VARIANT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, VARIANT)

import enclosure as E  # noqa: E402
import pen_lift as P  # noqa: E402
from OCP.BRepPrimAPI import BRepPrimAPI_MakeCone  # noqa: E402
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt  # noqa: E402

LIFT = E.MOTOR_DROP                 # 13 mm: the belt goes back to BELT_CENTRE_Y0, 41 mm from the wall
HOLE_D = 3.4                        # M3 clearance
CARRIER_OD = 8.0                    # the posts are 8.2 to 8.9 mm at their top (y 27.3 in bottom.stl)
CARRIER_COUNT = 8                   # 6 carrier screws and 2 spares
HOMING_OD = 14.0                    # over the 11.8 mm hole of the belt loop; 1.5 mm from the side wall
HOMING_COUNT = 2
CHAMFER = 0.4                       # both ends: no elephant foot on the bed side, an easy start on top


def zcone(x, y, r0, r1, z0, z1):
    """Cone along z: radius r0 at z0, r1 at z1 (z1 > z0)."""
    if r0 > r1:
        return BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(x, y, z1), gp_Dir(0, 0, -1)), r1, r0, z1 - z0).Shape()
    return BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(x, y, z0), gp_Dir(0, 0, 1)), r0, r1, z1 - z0).Shape()


def tube(od, name):
    """Tube on the bed (z 0), axis at the origin, LIFT high, outer edges chamfered."""
    r, h, c = od / 2, LIFT, CHAMFER
    body = E.cut(E.zcyl(0, 0, r, 0, h), E.zcyl(0, 0, HOLE_D / 2, -1, h + 1))
    edges = E.fuse_many([
        E.cut(E.zcyl(0, 0, r + 1, -0.01, c), zcone(0, 0, r - c, r + 0.01, -0.01, c)),
        E.cut(E.zcyl(0, 0, r + 1, h - c, h + 0.01), zcone(0, 0, r + 0.01, r - c, h - c, h + 0.01)),
    ])
    return P.one_solid(E.cut(body, edges), name)


def row(od, count, name):
    pitch = od + 4.0
    parts = E.compound([E.translate(tube(od, f"{name} {i + 1}"), i * pitch, 0) for i in range(count)])
    x0, y0, z0, *_ = E.bbox(parts)
    return E.translate(parts, -x0, -y0, -z0)


def main():
    paths = {}
    for key, od, count in (("carrier", CARRIER_OD, CARRIER_COUNT), ("homing", HOMING_OD, HOMING_COUNT)):
        parts = row(od, count, f"{key} spacer")
        path = os.path.join(HERE, f"{key}_spacers.stl")
        E.write_stl(parts, path)
        paths[key] = path
        print(os.path.basename(path), "bbox", [round(v, 1) for v in E.bbox(parts)],
              "open / non-manifold edges:", E.stl_edge_defects(path))
    write_3mf(paths)
    write_preview(paths)


def write_3mf(paths):
    import make_3mf as M
    from bambu3mf import BambuProject

    settings = json.load(open(M.SETTINGS))
    w, h = (int(float(v)) for v in settings["printable_area"][2].split("x"))
    project = BambuProject(
        bed_size=(w, h), app_version=M.APP_VERSION,
        printer_settings_id=settings["printer_settings_id"], print_settings_id=settings["print_settings_id"],
        filaments=[{"settings_id": s, "colour": c, "type": t} for s, c, t in
                   zip(settings["filament_settings_id"], settings["filament_colour"], settings["filament_type"])])
    plate = project.add_plate(name="Belt at 41 mm spacers")
    with tempfile.TemporaryDirectory() as tmp:
        for name, key, corner in (("Carrier spacers.stl", "carrier", (60.0, 120.0)),
                                  ("Homing spacers.stl", "homing", (60.0, 140.0))):
            dst = os.path.join(tmp, name)
            M.write_stl(dst, M.read_stl(paths[key]))
            plate.add_stl(dst, position=corner, extruder=M.FILAMENT_SLOT)
        out = os.path.join(HERE, "spacers.3mf")
        project.save(out)
    M.write_settings(out, settings)
    print("wrote", os.path.relpath(out, VARIANT))


def write_preview(paths):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np
    from mpl_toolkits.mplot3d.art3d import Poly3DCollection
    import make_3mf as M

    fig = plt.figure(figsize=(12, 5), dpi=120)
    for k, (key, title) in enumerate((("carrier", f"carrier spacers: {CARRIER_OD} x {LIFT} mm"),
                                      ("homing", f"homing spacers: {HOMING_OD} x {LIFT} mm"))):
        t = np.array(M.read_stl(paths[key]), dtype=float)
        ax = fig.add_subplot(1, 2, k + 1, projection="3d")
        n = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
        n /= np.linalg.norm(n, axis=1)[:, None] + 1e-9
        light = np.clip(n @ np.array([0.3, -0.5, 0.8]), 0, 1) * 0.7 + 0.25
        ax.add_collection3d(Poly3DCollection(t, facecolors=plt.cm.Greys(1 - light * 0.8), edgecolor="none"))
        mn, mx = t.reshape(-1, 3).min(0), t.reshape(-1, 3).max(0)
        c, r = (mn + mx) / 2, (mx - mn).max() / 2
        ax.set_xlim(c[0] - r, c[0] + r); ax.set_ylim(c[1] - r, c[1] + r); ax.set_zlim(c[2] - r, c[2] + r)
        ax.view_init(35, -60); ax.set_axis_off(); ax.set_title(title)
    fig.savefig(os.path.join(HERE, "preview.png"), bbox_inches="tight", facecolor="white")


if __name__ == "__main__":
    main()
