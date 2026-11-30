# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = ["cadquery-ocp==7.7.2", "numpy<2", "matplotlib"]
# ///
import os
import sys
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))   # variants/mks-dlc32-v2.1
import enclosure as E
import pen_lift
from OCP.GProp import GProp_GProps
from OCP.BRepGProp import BRepGProp

def props(s):
    g = GProp_GProps(); BRepGProp.VolumeProperties_s(s, g)
    c = g.CentreOfMass()
    return g.Mass(), (c.X(), c.Y(), c.Z())

bottom, cover, others = E.load_sources()
nb = pen_lift.modify_bottom(E.modify_bottom(E.load_bottom_base()))
holder = pen_lift.make_holder(others[pen_lift.PEN_HOLDER])
nc = E.modify_cover(cover)
nb = E.stretch(nb, 2, E.BASE_STRETCH_Z, E.BASE_STRETCH)
nc = E.stretch(nc, 2, E.BASE_STRETCH_Z, E.BASE_STRETCH)
lc, rc = E.find_carriers(others)
gp = E.belt_guide_parts()
carriers = E.make_carriers(lc, rc, gp["core"])
parts = {"bottom": nb, "cover": nc, "left carrier": carriers["left_motor_carrier"], "right carrier": carriers["right_motor_carrier"], "pen holder": holder}
for kind in ("in", "out"):       # the 2 channel parts of each carrier
    m = E.guide_module(kind, gp[kind])
    parts[f"left belt guide {kind}"], parts[f"right belt guide {kind}"] = E.mirror_x(m), m
print("PRINTED PARTS: volume cm3, centroid x y z, distance from wall (y+6)")
for n, s in parts.items():
    v, c = props(s)
    print(f"{n:14s} {v/1000:7.2f}  {c[0]:7.1f} {c[1]:7.1f} {c[2]:7.1f}   wall {c[1]+6:6.1f}  bbox {[round(b,1) for b in E.bbox(s)]}")
print("OTHERS")
for i, s in enumerate(others):
    v, c = props(s)
    bb = E.bbox(s)
    if v > 300:
        print(f"{i:3d} vol {v/1000:7.2f}  c {c[0]:7.1f} {c[1]:7.1f} {c[2]:7.1f}  size {bb[3]-bb[0]:.1f} {bb[4]-bb[1]:.1f} {bb[5]-bb[2]:.1f}  y {bb[1]:.1f}..{bb[4]:.1f}")
