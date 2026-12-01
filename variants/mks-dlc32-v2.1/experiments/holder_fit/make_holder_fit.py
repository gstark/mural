# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = [
#   "cadquery-ocp==7.7.2",
#   "numpy<2",
#   "matplotlib",
#   "bambu3mf>=0.1.0",
# ]
# ///
"""A pen holder with less play in the pen guide, and plugs to test the fit first.

    uv run variants/mks-dlc32-v2.1/experiments/holder_fit/make_holder_fit.py

The build holder has a 19.6 mm tube in the 21.3 mm guide bore (pen_lift.TUBE_R), 0.85 mm of play
on each side, so that a print error of 0.3 mm on both parts could not bind it. Calipers on the
printed parts (2026-11-30): bore 21.3 mm, tube 19.6 mm, both as designed. The play lets the tube
tilt when the arm pushes 15 mm beside its axis, and the pen tip moves with it.

Writes into this folder:
  * pen_holder_snug.stl: the build holder with the tube at HOLDER_TUBE_D. Nothing else changes:
    key, lips, pen bore and cone seat are those of pen_lift.make_holder.
  * fit_plugs.stl: a plug for each diameter in PLUG_DS, 10 mm long, with a post to pull it back
    out. Holes in the top of the plug count the size: 1 hole for the first.
  * holder_fit.3mf: the plugs and the holder on one plate, for printing (PETG HF, as the build).
  * preview.png

Use: push each plug through the whole guide bore by its post, from the top end down to the cone
ring. The largest plug that slides all the way with no catch gives the tube size. Then print the
holder at that size (change HOLDER_TUBE_D and run this again, if it is not the one here).
"""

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

HOLDER_TUBE_D = 21.1                # 0.1 mm per side in the 21.3 mm bore (was 19.6). Plug test 2026-12-01: the 21.1 plug (5 holes) fit best
PLUG_DS = (20.7, 20.8, 20.9, 21.0, 21.1)   # 0.3 to 0.1 mm per side
PLUG_H = 10.0
PLUG_CHAMFER = 0.5                  # both ends: an easy start, and no elephant foot on the bed side
POST_R, POST_H = 3.0, 40.0
COUNT_HOLE_R, COUNT_HOLE_DEPTH, COUNT_RING_R = 1.0, 1.5, 6.5


def zcone(x, y, r0, r1, z0, z1):
    """Cone along z: radius r0 at z0, r1 at z1 (z1 > z0)."""
    if r0 > r1:
        return BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(x, y, z1), gp_Dir(0, 0, -1)), r1, r0, z1 - z0).Shape()
    return BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(x, y, z0), gp_Dir(0, 0, 1)), r0, r1, z1 - z0).Shape()


def plug(d, count):
    """Plug on the bed (z 0), axis at the origin, post up."""
    r = d / 2
    c = PLUG_CHAMFER
    body = E.zcyl(0, 0, r, 0, PLUG_H)
    chamfers = E.fuse_many([
        E.cut(E.zcyl(0, 0, r + 1, -0.01, c), zcone(0, 0, r - c, r + 0.01, -0.01, c)),
        E.cut(E.zcyl(0, 0, r + 1, PLUG_H - c, PLUG_H + 0.01), zcone(0, 0, r + 0.01, r - c, PLUG_H - c, PLUG_H + 0.01)),
    ])
    body = E.cut(body, chamfers)
    post = E.zcyl(0, 0, POST_R, PLUG_H - 0.01, PLUG_H + POST_H)
    holes = [E.zcyl(COUNT_RING_R * math.cos(2 * math.pi * i / count), COUNT_RING_R * math.sin(2 * math.pi * i / count),
                    COUNT_HOLE_R, PLUG_H - COUNT_HOLE_DEPTH, PLUG_H + 1) for i in range(count)]
    return P.one_solid(E.cut(E.fuse_many([body, post]), E.fuse_many(holes)), f"plug {d}")


def main():
    # The holder: pen_lift.make_holder with the new tube. SEAT_H follows TUBE_R.
    P.TUBE_R = HOLDER_TUBE_D / 2
    P.SEAT_H = (P.TUBE_R - P.SEAT_TIP_R) / math.tan(math.radians(P.SEAT_ANGLE))
    if P.TUBE_R >= P.BORE_R:
        raise SystemExit(f"tube {HOLDER_TUBE_D} does not fit the {2 * P.BORE_R} mm bore")
    _bottom, others = E.load_sources()
    holder = P.upright(P.make_holder(others[P.PEN_HOLDER]))
    holder_path = os.path.join(HERE, "pen_holder_snug.stl")
    E.write_stl(holder, holder_path)

    gap = 4.0
    pitch = max(PLUG_DS) + gap
    plugs = E.compound([E.translate(plug(d, i + 1), i * pitch, 0) for i, d in enumerate(PLUG_DS)])
    x0, y0, z0, *_ = E.bbox(plugs)
    plugs = E.translate(plugs, -x0, -y0, -z0)
    plugs_path = os.path.join(HERE, "fit_plugs.stl")
    E.write_stl(plugs, plugs_path)
    for path in (holder_path, plugs_path):
        print(os.path.basename(path), "open / non-manifold edges:", E.stl_edge_defects(path))
    print("holder bbox", [round(v, 1) for v in E.bbox(holder)])
    print("plugs bbox", [round(v, 1) for v in E.bbox(plugs)])

    write_3mf(holder_path, plugs_path, E.bbox(plugs))
    write_preview(holder_path, plugs_path)


def write_3mf(holder_path, plugs_path, plugs_bbox):
    import json
    import make_3mf as M
    from bambu3mf import BambuProject

    settings = json.load(open(M.SETTINGS))
    w, h = (int(float(v)) for v in settings["printable_area"][2].split("x"))
    project = BambuProject(
        bed_size=(w, h), app_version=M.APP_VERSION,
        printer_settings_id=settings["printer_settings_id"], print_settings_id=settings["print_settings_id"],
        filaments=[{"settings_id": s, "colour": c, "type": t} for s, c, t in
                   zip(settings["filament_settings_id"], settings["filament_colour"], settings["filament_type"])])
    plate = project.add_plate(name="Pen holder fit")
    with tempfile.TemporaryDirectory() as tmp:
        for name, path, corner in (("Fit plugs.stl", plugs_path, (60.0, 120.0)),
                                   ("Pen holder snug.stl", holder_path, (60.0, 160.0))):
            dst = os.path.join(tmp, name)
            M.write_stl(dst, M.read_stl(path))
            plate.add_stl(dst, position=corner, extruder=M.FILAMENT_SLOT)
        out = os.path.join(HERE, "holder_fit.3mf")
        project.save(out)
    M.write_settings(out, settings)
    print("wrote", os.path.relpath(out, VARIANT))


def write_preview(holder_path, plugs_path):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np
    from mpl_toolkits.mplot3d.art3d import Poly3DCollection
    import make_3mf as M

    fig = plt.figure(figsize=(12, 5), dpi=120)
    for k, (path, title) in enumerate(((plugs_path, "fit plugs: holes count the size"),
                                        (holder_path, f"pen holder, tube {HOLDER_TUBE_D} mm"))):
        t = np.array(M.read_stl(path), dtype=float)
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
