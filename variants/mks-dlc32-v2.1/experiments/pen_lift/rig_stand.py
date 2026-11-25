# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = [
#   "cadquery-ocp==7.7.2",
#   "numpy<2",
#   "matplotlib",
# ]
# ///
"""Stand for the horn-lift test rig. It holds the rig upright, as the Mural hangs on a wall: the plate
of the rig is vertical, the top rim of the Mural is up, and the pen axis is horizontal.

The stand is a back wall on a base. The back wall is the wall for the pen. The rig slides in from the
top, between 2 side rails and behind a lip at its lower edge. The rails and the lip hold only the 3 mm
plate of the rig, at places where nothing stands on the plate.

Frame of the stand: y away from the wall (0 is the front of the back wall; rig STL Z), z up (0 is the
top of the base; rig STL Y, which is -(model z) - 64), and x = 72 - rig STL X. The x axis must run
against the rig X for a right-handed frame: with x = rig X the printed stand is a mirror image.

Run:  uv run variants/mks-dlc32-v2.1/experiments/pen_lift/rig_stand.py
Out:  rig_stand.stl, base on the bed. No supports.
"""

import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(os.path.dirname(HERE)))   # variants/mks-dlc32-v2.1
import enclosure as E  # noqa: E402
import pen_lift as P  # noqa: E402

# The rig, measured on pen_lift_rig.stl.
RIG_W = P.LOCAL_X[1] - P.LOCAL_X[0]     # 72
PLATE_T = 3.0
# Places where only the plate is at the edge of the rig (rig STL coordinates):
PEN_SIDE_FREE_Z = 17.0                  # edge at X 0, beside the pen: up to Y 20, then the carrier seat
SERVO_SIDE_FREE_Z = 30.0                # edge at X 72, beside the servo: free from Y 11 to 40 (below Y 11 the corner is
                                        # cut off). The rail stops at 30, below the camera view on the horn (Y 39).
LOWER_FREE_X = (2.0, 33.0)              # lower edge: up to X 36, then a 6 mm rib

GAP_T = 0.35                            # clearance on the plate thickness
GAP_SIDE = 0.3                          # clearance at each side edge
LIP_T, LIP_OVER, LIP_H = 2.0, 2.0, 5.0  # lips in front of the plate: thickness, overlap on the plate, height of the lower lip
SIDE = 6.0                              # width of the stand beside the rig, each side
WALL_T, WALL_H = 3.0, 52.0              # back wall: to 12 mm above the pen axis (rig Y 40)
BASE_T, BASE_FRONT, BASE_BACK = 3.0, 50.0, 18.0
GUSSET_H = 30.0


def make_stand():
    x0, x1 = -SIDE, RIG_W + SIDE
    slot = PLATE_T + GAP_T
    lip_y = (slot, slot + LIP_T)
    parts = [
        E.box(x0, -BASE_BACK, -BASE_T, x1, BASE_FRONT, 0.0),                                  # base
        E.box(x0, -WALL_T, 0.0, x1, 0.0, WALL_H),                                             # back wall
        E.box(RIG_W - LOWER_FREE_X[1], lip_y[0], 0.0, RIG_W - LOWER_FREE_X[0], lip_y[1], LIP_H),   # lower lip
        E.box(x0, 0.0, 0.0, -GAP_SIDE, lip_y[1], SERVO_SIDE_FREE_Z),                          # rail at the servo side
        E.box(-GAP_SIDE, lip_y[0], 0.0, LIP_OVER, lip_y[1], SERVO_SIDE_FREE_Z),
        E.box(RIG_W + GAP_SIDE, 0.0, 0.0, x1, lip_y[1], PEN_SIDE_FREE_Z),                     # rail at the pen side
        E.box(RIG_W - LIP_OVER, lip_y[0], 0.0, RIG_W + GAP_SIDE, lip_y[1], PEN_SIDE_FREE_Z),
    ]
    gusset = [(-WALL_T, 0.0), (-BASE_BACK, 0.0), (-WALL_T, GUSSET_H)]                         # (y, z), behind the wall
    parts += [P.prism(gusset, "x", a, a + WALL_T) for a in (x0, x1 - WALL_T)]
    return P.one_solid(E.fuse_many(parts), "rig stand")


def main():
    stand = make_stand()
    bx0, by0, bz0, bx1, by1, bz1 = E.bbox(stand)
    E.write_stl(E.translate(stand, -bx0, -by0, -bz0), os.path.join(HERE, "rig_stand.stl"))
    print(f"rig_stand.stl: {bx1 - bx0:.1f} x {by1 - by0:.1f} x {bz1 - bz0:.1f} mm, {E.volume(stand) / 1000:.1f} cm3")
    print(f"origin of the stand frame in the STL: {-bx0:.1f}, {-by0:.1f}, {-bz0:.1f}")


if __name__ == "__main__":
    main()
