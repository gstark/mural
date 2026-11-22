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
bottom. The rig is cut from the same bottom part that enclosure.py builds, so it matches the case.
Fit the servo, the spur gear, the pen guide and the pen holder from your existing parts.

The rig also tests stronger servo posts (see SERVO_POSTS): 1.6 mm pilot holes in place of the
upstream 1.0 mm, and a shorter left hole that keeps 2 mm of plastic to the pen holder's bore.

Run:  uv run variants/mks-dlc32-v2.1/servo_rig.py
Out:  stl/servo_rig.stl (floor on the bed, as the bottom prints) and check/servo_rig_*.png
"""

from __future__ import annotations

import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import enclosure as E  # noqa: E402
from OCP.BRepBuilderAPI import BRepBuilderAPI_Transform  # noqa: E402
from OCP.BRepPrimAPI import BRepPrimAPI_MakeCone, BRepPrimAPI_MakeCylinder  # noqa: E402
from OCP.gp import gp_Ax1, gp_Ax2, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec  # noqa: E402

# Rig area in the upstream frame (x across the Mural, y away from the wall, z up the wall). It holds
# the servo (x 51..84, z -98..-69, ears at about z -91), the gear below it, and the pen guide
# (x 28..93, z -129..-79) with its mounting points around the pen hole.
RIG_X = (24.0, 96.0)
RIG_Z = (-133.4, -64.0)

# Servo ear posts. The servo screws go in along z, parallel to the print layers, into a 1.0 mm
# upstream pilot hole. A 2 mm self-tapping screw in that hole wedges the layers apart, and near the
# end of the left hole only about 0.6 mm of plastic separates it from the pen holder's bore.
# The rig fills the old holes and cuts new ones: 1.6 mm (the usual pilot for a 2 mm self-tapping
# screw in plastic) with a lead-in chamfer. The left hole stops where 2 mm of wall remains to the
# pen holder (checked against the upstream pen holder solid).
EAR_FACE_Z = -90.1                  # top of both posts: the servo ears rest here
OLD_HOLE_R = 0.5
PILOT_D = 1.6
PILOT_CHAMFER = 0.3
# (x, y, old hole bottom z, new hole bottom z)
SERVO_POSTS = [
    (53.4, 9.5, -96.1, -94.0),      # left post, next to the pen holder bore: 3.9 mm deep
    (81.1, 9.5, -95.9, -95.9),      # right post: through, as upstream
]

# Upstream parts placed on the rig in the renders: servo, gear, pen guide and pen holder.
SERVO = (18, 19, 20, 1)
GEAR = (0,)
PEN = (21, 22)


def zcyl(x, y, r, z0, z1):
    return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x, y, z0), gp_Dir(0, 0, 1)), r, z1 - z0).Shape()


def improve_servo_posts(b):
    """Fill the upstream 1.0 mm servo screw holes and cut 1.6 mm pilots with a lead-in chamfer."""
    r = PILOT_D / 2
    for x, y, old_bottom, new_bottom in SERVO_POSTS:
        b = E.fuse_many([b, zcyl(x, y, OLD_HOLE_R + 0.05, old_bottom, EAR_FACE_Z)])
        b = E.cut(b, zcyl(x, y, r, new_bottom, EAR_FACE_Z + 0.1))
        cone = BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(x, y, EAR_FACE_Z - PILOT_CHAMFER), gp_Dir(0, 0, 1)),
                                    r, r + PILOT_CHAMFER + 0.1, PILOT_CHAMFER + 0.1).Shape()
        b = E.cut(b, cone)
    return b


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
    new_bottom = improve_servo_posts(E.modify_bottom(bottom))
    rig = E.common(new_bottom, E.box(RIG_X[0], -50, RIG_Z[0], RIG_X[1], 50, RIG_Z[1]))
    n = len(list(E.solids(rig)))
    if n != 1:
        raise SystemExit(f"rig is {n} pieces, expected 1: move RIG_X/RIG_Z")

    os.makedirs(E.STL_OUT, exist_ok=True)
    os.makedirs(E.OUT, exist_ok=True)
    E.write_stl(on_bed(rig), os.path.join(E.STL_OUT, "servo_rig.stl"))

    grey, blue, orange, green = (0.85, 0.85, 0.85), (0.35, 0.45, 0.95), (0.95, 0.6, 0.25), (0.3, 0.75, 0.35)
    shapes = [(rig, grey, 1)]
    shapes += [(others[i], blue, 1) for i in SERVO]
    shapes += [(others[i], orange, 1) for i in GEAR]
    shapes += [(others[i], green, 1) for i in PEN]
    E.render(shapes, os.path.join(E.OUT, "servo_rig_iso.png"), "iso", "Servo rig with servo (blue), gear (orange), pen parts (green)")
    E.render([(rig, grey, 1)], os.path.join(E.OUT, "servo_rig_top.png"), "top", "Servo rig, seen from inside the case")

    x0, y0, z0, x1, y1, z1 = E.bbox(on_bed(rig))
    print(f"servo_rig.stl: {x1 - x0:.1f} x {y1 - y0:.1f} x {z1 - z0:.1f} mm, {E.volume(rig) / 1000:.1f} cm3")
    return 0


if __name__ == "__main__":
    sys.exit(main())
