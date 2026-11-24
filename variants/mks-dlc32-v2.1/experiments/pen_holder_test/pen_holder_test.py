# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = [
#   "cadquery-ocp==7.7.2",
#   "numpy<2",
#   "matplotlib",
# ]
# ///
"""Pen holder test set: 9 pen holders with small changes, to find one that fits the pen guide.

The upstream holder (tube 20.8 mm) is too loose in the opened pen guide (bore 21.3 mm) of the
printed bottom (2026-11-24). A larger tube also sits the rack closer to the gear, so each holder
changes two sizes from the upstream holder:

  * Letter = outer diameter of the tube, below the clamp tab (the part that slides in the guide).
      D = 20.9 mm, E = 21.0 mm, F = 21.1 mm (upstream 20.8 mm plus 0.1, 0.2, 0.3).
  * Digit = rack key moved in toward the tube axis (teeth and key, all together).
      1 = not moved, 2 = 0.1 mm in, 3 = 0.2 mm in.

The first set (2026-11-23, A1..C3) made the tube smaller (A/B/C = 0.1/0.2/0.3 mm) and moved the key
0/0.2/0.4 mm in. Its letters are not used again, so the two sets cannot be mixed up.

The label is engraved on the tube, opposite the rack key and above the guide, letter over digit.

Run:  uv run variants/mks-dlc32-v2.1/experiments/pen_holder_test/pen_holder_test.py
Out:  stl/<label>.stl, pen_holder_test.stl (all 9 upright on one bed) and pen_holder_test.png,
      in this folder. Then make_pen_test_3mf.py builds pen_holder_test.3mf.
"""

import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
VARIANT = os.path.dirname(os.path.dirname(HERE))   # variants/mks-dlc32-v2.1
sys.path.insert(0, VARIANT)
import enclosure as E  # noqa: E402
from OCP.BRepBuilderAPI import BRepBuilderAPI_Transform  # noqa: E402
from OCP.BRepPrimAPI import BRepPrimAPI_MakePrism  # noqa: E402
from OCP.StdPrs import StdPrs_BRepFont, StdPrs_BRepTextBuilder  # noqa: E402
from OCP.Graphic3d import Graphic3d_HTA_CENTER, Graphic3d_VTA_CENTER  # noqa: E402
from OCP.NCollection import NCollection_Utf8String  # noqa: E402
from OCP.gp import gp_Ax3, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec  # noqa: E402

PEN_HOLDER = 22                     # index in the upstream "others" solids
AXIS_X, AXIS_Z = E.PEN_AXIS_XZ      # the holder slides along y on this axis
TUBE_R = 10.4                       # upstream outer radius (20.8 mm)
PEN_BORE_R = 8.4                    # the pen goes in here; kept as upstream
SLIDE_Y = (-2.4, 32.6)              # tube length that changes: above the bottom chamfer (ends at -2.4),
                                    # below the clamp tab (32.89)
# Rack key: x from the tube surface (54.64) to the tooth tips (63.64), 7.8 mm wide in z.
KEY_BOX = (53.5, -2.7, -108.0, 64.0, 13.1, -100.0)

DIAMETER = {"D": 0.1, "E": 0.2, "F": 0.3}   # outer diameter made larger by this
RACK_IN = {"1": 0.0, "2": 0.1, "3": 0.2}     # rack key moved toward the axis by this

FONT = "/System/Library/Fonts/Supplemental/Arial Bold.ttf"
LABEL_H = 5.0                       # character height
LABEL_Y = (42.5, 36.0)              # centres of the letter and the digit (above the guide, y 32)
LABEL_DEPTH = 0.8                   # at the centre of a character
SPACING = 40.0                      # bed grid pitch


def text_cut(text, y):
    """Engraving tool for `text`, read from -x with +y up, centred at (y, AXIS_Z)."""
    font = StdPrs_BRepFont(NCollection_Utf8String(FONT), LABEL_H)
    x0 = AXIS_X - TUBE_R - 2.0
    ax = gp_Ax3(gp_Pnt(x0, y, AXIS_Z), gp_Dir(-1, 0, 0), gp_Dir(0, 0, 1))
    faces = StdPrs_BRepTextBuilder().Perform(font, NCollection_Utf8String(text), ax,
                                           Graphic3d_HTA_CENTER, Graphic3d_VTA_CENTER)
    depth = (AXIS_X - TUBE_R + LABEL_DEPTH) - x0
    return BRepPrimAPI_MakePrism(faces, gp_Vec(depth, 0, 0)).Shape()


def make_holder(holder, d_more, rack_in, label):
    key = E.common(holder, E.box(*KEY_BOX))
    body = E.cut(holder, key)
    r = TUBE_R + d_more / 2
    sleeve = E.cut(E.ycyl(AXIS_X, AXIS_Z, r, *SLIDE_Y), E.ycyl(AXIS_X, AXIS_Z, TUBE_R - 0.5, *SLIDE_Y))
    h = E.fuse_many([body, sleeve, E.translate(key, dx=-rack_in)])
    h = E.cut(h, E.ycyl(AXIS_X, AXIS_Z, PEN_BORE_R, -4.0, 50.0))   # the moved key must not enter the pen bore
    for ch, y in zip(label, LABEL_Y):
        h = E.cut(h, text_cut(ch, y))
    solids = list(E.solids(h))
    if len(solids) != 1:
        raise SystemExit(f"{label}: {len(solids)} solids, expected 1")
    return solids[0]


def upright(shape, bx, by):
    """Stand the holder on its bottom end: (x, y, z) -> (x, -z, y), then put its min corner at (bx, by, 0)."""
    t = gp_Trsf()
    t.SetValues(1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0)
    s = BRepBuilderAPI_Transform(shape, t, True).Shape()
    x0, y0, z0, *_ = E.bbox(s)
    return E.translate(s, bx - x0, by - y0, -z0)


def main():
    _bottom, _cover, others = E.load_sources()
    holder = others[PEN_HOLDER]
    out_dir = os.path.join(HERE, "stl")
    os.makedirs(out_dir, exist_ok=True)
    placed = []
    for row, (letter, d_more) in enumerate(DIAMETER.items()):
        for col, (digit, rack_in) in enumerate(RACK_IN.items()):
            label = letter + digit
            h = make_holder(holder, d_more, rack_in, label)
            print(f"{label}: diameter {2 * TUBE_R + d_more:.1f} mm, rack key {rack_in:.1f} mm in, "
                  f"volume {E.volume(h) / 1000:.2f} cm3")
            E.write_stl(upright(h, 0, 0), os.path.join(out_dir, f"{label}.stl"))
            placed.append((label, upright(h, col * SPACING, (2 - row) * SPACING)))
    E.write_stl(E.compound([s for _, s in placed]), os.path.join(HERE, "pen_holder_test.stl"))
    E.render([(s, (0.85, 0.85, 0.85), 1) for _, s in placed], os.path.join(HERE, "pen_holder_test.png"),
             "iso", "Pen holder test set (D/E/F = diameter 20.9/21.0/21.1, 1/2/3 = rack key 0/0.1/0.2 in)")


if __name__ == "__main__":
    main()
