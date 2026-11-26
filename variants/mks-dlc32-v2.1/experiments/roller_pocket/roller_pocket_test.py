# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = [
#   "cadquery-ocp==7.7.2",
#   "numpy<2",
#   "matplotlib",
# ]
# ///
"""Test piece for the fit of a ball roller: one pocket of the bottom part in a small block.

Print it before the bottom part, which takes hours. The wall face is on the bed, as on the bottom
part. Push a roller in from the bed side. It must go in by hand or with light force, sit on its
flange, and not fall out. The ball must stand 1.5 mm above the face. A 3 mm pin through the small
hole pushes the roller out.

Run:  uv run variants/mks-dlc32-v2.1/experiments/roller_pocket/roller_pocket_test.py
Out:  roller_pocket_test.stl
"""

import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(os.path.dirname(HERE)))   # variants/mks-dlc32-v2.1
import enclosure as E  # noqa: E402

SIDE = 22.0     # the block, around one pocket


def main():
    h = SIDE / 2
    block = E.fuse_many([E.box(-h, E.WALL_FACE_Y, -h, h, E.PLATE_TOP_Y, h), E.roller_boss(0.0, 0.0)])
    piece = E.cut(block, E.roller_pocket(0.0, 0.0))
    x0, y0, z0, x1, y1, z1 = E.bbox(piece)
    turn = E.gp_Trsf()
    turn.SetRotation(E.gp_Ax1(E.gp_Pnt(0, 0, 0), E.gp_Dir(1, 0, 0)), E.np.pi / 2)      # y up -> z up
    on_bed = E.translate(E.BRepBuilderAPI_Transform(piece, turn, True).Shape(), dz=-y0)
    E.write_stl(on_bed, os.path.join(HERE, "roller_pocket_test.stl"))
    print(f"roller_pocket_test.stl: {x1 - x0:.1f} x {z1 - z0:.1f} x {y1 - y0:.1f} mm, {E.volume(piece) / 1000:.2f} cm3")
    print(f"pocket {E.ROLLER_BODY_D + E.ROLLER_FIT:.1f} mm, ribs to {E.ROLLER_BODY_D + E.ROLLER_FIT - 2 * E.ROLLER_RIB_H:.1f} mm, "
          f"flange seat {E.roller_seat_y() - E.WALL_FACE_Y:.2f} mm below the face")


if __name__ == "__main__":
    main()
