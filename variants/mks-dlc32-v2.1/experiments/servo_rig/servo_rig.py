# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = [
#   "cadquery-ocp==7.7.2",
#   "numpy<2",
#   "matplotlib",
# ]
# ///
"""Pen-lift test rig: the corner of the bottom part that holds the servo and the pen guide.

Print it to try the servo mounting, the gear mesh and the pen holder without printing the whole
bottom. The rig is cut from the same bottom part that enclosure.py builds, so it matches the case:
it has the opened pen guide (PEN_GUIDE_GROW) and the 1.6 mm servo pilot holes (SERVO_POSTS). Fit
the servo, the spur gear (stl/spur_gear.stl) and the pen holder.

Run:  uv run variants/mks-dlc32-v2.1/experiments/servo_rig/servo_rig.py
Out:  servo_rig.stl (floor on the bed, as the bottom prints) and servo_rig_*.png, in this folder
"""

from __future__ import annotations

import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
VARIANT = os.path.dirname(os.path.dirname(HERE))   # variants/mks-dlc32-v2.1
sys.path.insert(0, VARIANT)
import enclosure as E  # noqa: E402
from OCP.BRepBuilderAPI import BRepBuilderAPI_Transform  # noqa: E402
from OCP.gp import gp_Ax1, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec  # noqa: E402

# Rig area in the upstream frame (x across the Mural, y away from the wall, z up the wall). It holds
# the servo (x 51..84, z -98..-69, ears at about z -91), the gear below it, and the pen guide
# (x 28..93, z -129..-79) with its mounting points around the pen hole.
RIG_X = (24.0, 96.0)
RIG_Z = (-133.4, -64.0)

# Upstream parts placed on the rig in the renders: servo, pen guide and pen holder.
SERVO = (18, 19, 20, 1)
GEAR = 0
PEN = (21, 22)


def on_bed(shape):
    """Rotate +90 degrees about x so the floor (y = -6) lies on the bed (z = 0), then move to the origin."""
    t = gp_Trsf()
    t.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0)), 3.141592653589793 / 2)
    s = BRepBuilderAPI_Transform(shape, t, True).Shape()
    x0, y0, z0, *_ = E.bbox(s)
    t2 = gp_Trsf()
    t2.SetTranslation(gp_Vec(-x0, -y0, -z0))
    return BRepBuilderAPI_Transform(s, t2, True).Shape()


def main():
    bottom, _cover, others = E.load_sources()
    print("Building the bottom part...")
    rig = E.common(E.modify_bottom(bottom), E.box(RIG_X[0], -50, RIG_Z[0], RIG_X[1], 50, RIG_Z[1]))
    n = len(list(E.solids(rig)))
    if n != 1:
        raise SystemExit(f"rig is {n} pieces, expected 1: move RIG_X/RIG_Z")

    E.write_stl(on_bed(rig), os.path.join(HERE, "servo_rig.stl"))

    grey, blue, orange, green = (0.85, 0.85, 0.85), (0.35, 0.45, 0.95), (0.95, 0.6, 0.25), (0.3, 0.75, 0.35)
    shapes = [(rig, grey, 1)]
    shapes += [(others[i], blue, 1) for i in SERVO]
    shapes += [(E.make_gear(others[GEAR]), orange, 1)]
    shapes += [(others[i], green, 1) for i in PEN]
    E.render(shapes, os.path.join(HERE, "servo_rig_iso.png"), "iso", "Servo rig with servo (blue), gear (orange), pen parts (green)")
    E.render([(rig, grey, 1)], os.path.join(HERE, "servo_rig_top.png"), "top", "Servo rig, seen from inside the case")

    x0, y0, z0, x1, y1, z1 = E.bbox(on_bed(rig))
    print(f"servo_rig.stl: {x1 - x0:.1f} x {y1 - y0:.1f} x {z1 - z0:.1f} mm, {E.volume(rig) / 1000:.1f} cm3")
    return 0


if __name__ == "__main__":
    sys.exit(main())
