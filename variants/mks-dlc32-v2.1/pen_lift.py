# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = [
#   "cadquery-ocp==7.7.2",
#   "numpy<2",
#   "matplotlib",
# ]
# ///
"""Horn-lift pen mechanism: the new pen holder and the changes to the bottom part for it.

The upstream mechanism drives a printed rack with a printed gear. Three printed fits decide if it
works (guide bore, gear bore on the servo spline, rack mesh). This design has none of them:

  * The stock single-arm horn of the MG90S replaces the printed gear. No printed part is on the spline.
  * The holder has a slot with a roof and a floor. The round end of the horn arm turns in the slot.
    It pushes the roof to lift the pen and the floor to lower it. No spring is necessary.
  * Pen down is a cone seat: the end of the tube is a cone, and a matching cone ring at the bottom
    of the guide bore centres it. The loose tube is free in the bore when it is up, and centred
    when it is down.
  * The build has no spring. The test rig still has the parts for one (spring=True: a fin on the
    holder, holes through the block behind the pen guide and the plate, an anchor groove), as a
    fallback test if the pen is not steady at pen down. The slot is SLOT_H high for the 4 mm arm
    end, so with a spring the arm can float in the slot while the spring holds the holder in its
    seat. Remove the spring code when the rig test shows that no spring is necessary.
  * The tube is 19.6 mm in the 21.3 mm guide bore, so a print error of 0.3 mm on both cannot bind it.
  * A KW12-3 roller lever switch closes when the holder is more than about SWITCH_LIFT up. The lever
    does not touch the holder at pen down, so it adds no friction there.

Frame: the upstream STEP frame of enclosure.py (x across, y away from the wall, z up the wall).
Holder sizes are given at pen down. LIFT is the travel of the holder away from the wall.

This module has no main. enclosure.py uses it for the build (stl/pen_holder.stl, the bottom, the
check in check/report.txt and the pen_lift_*.png pictures). experiments/pen_lift/pen_lift_rig.py
uses it for the test rig.
"""

from __future__ import annotations

import math
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import enclosure as E  # noqa: E402
from OCP.BRepAdaptor import BRepAdaptor_Curve  # noqa: E402
from OCP.BRepAlgoAPI import BRepAlgoAPI_Section  # noqa: E402
from OCP.BRepBuilderAPI import (BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakePolygon,  # noqa: E402
                                BRepBuilderAPI_Transform)
from OCP.BRepPrimAPI import BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakePrism  # noqa: E402
from OCP.GCPnts import GCPnts_QuasiUniformDeflection  # noqa: E402
from OCP.TopAbs import TopAbs_EDGE  # noqa: E402
from OCP.TopExp import TopExp_Explorer  # noqa: E402
from OCP.TopoDS import TopoDS  # noqa: E402
from OCP.gp import gp_Ax1, gp_Ax2, gp_Dir, gp_Pln, gp_Pnt, gp_Trsf, gp_Vec  # noqa: E402

# --- Upstream parts ------------------------------------------------------------------------------
PEN_HOLDER = 22                     # index in the upstream "others" solids
SERVO = (18, 19, 20, 1)
NOT_OBSTACLES = (0, 21, 22)         # upstream gear (not used), old test rig body, the upstream holder
AXIS_X, AXIS_Z = E.PEN_AXIS_XZ      # (45, -104): the holder slides along y on this axis
SERVO_X, SERVO_Y = E.SERVO_AXIS_XY  # (72.641, 9.5): the servo shaft, along z
KEY_BOX = (53.5, -3.2, -108.0, 64.0, 13.2, -100.0)   # the upstream rack key and its foot, removed
PEN_BORE_R = 8.4                    # upstream
TUBE_R_UP = 10.4                    # upstream tube radius, kept above the guide
STOP_Y = E.PLATE_TOP_Y              # -3: the plate top is the pen-down stop
CARRIER_Y = 27.3                    # underside of the motor carrier plates

# --- Travel ----------------------------------------------------------------------------------------
LIFT_UP = 12.5                      # pen up
LIFT_LOAD = 4.0                     # the user clamps the pen here
SWITCH_LIFT = 7.0                   # the switch closes near this lift
DOWN_HOLD = 0.5                     # without a spring, the servo holds pen down this far above the seat,
                                    # so it does not push against the seat and stall

# --- MG90S horn, measured on the user's servo (2026-11-24) -----------------------------------------
# The user has double-arm horns: 30.0 mm end to end. One arm must be cut off at the hub, because at
# pen up the second arm would hit the bottom plate. Calipers: hub 7.0 mm, arm 2.15 mm thick, ear
# 2.6 mm thick, back face of the ear to the outer face of the arm 15.4 mm with the horn fully on the
# shaft. So the outer face of the arm is 12.8 mm from the ear face that rests on the posts
# (E.EAR_FACE_Z). Photo with a 30.0 mm scale: arm 4.0 mm wide at the end, 5.0 mm at 4 mm from the
# axis; the arm is at the outer end of the hub, and the hub sticks out 1.5 mm toward the servo.
HORN_TIP_R = 15.0                   # shaft axis to the end of the arm
HORN_TIP_W = 4.0                    # arm width at the end (the end is round)
HORN_HUB_W = 5.6                    # arm width at the axis, from the taper (5.0 at 4 mm from the axis)
HORN_ARM_T = 2.15                   # arm thickness
HORN_HUB_D = 7.0
HORN_HUB_H = HORN_ARM_T + 1.5
HORN_ARM_Z0 = E.EAR_FACE_Z - 12.8   # -102.9: outer face of the arm and of the hub
HORN_HUB_Z1 = HORN_ARM_Z0 + HORN_HUB_H   # hub face on the servo side
HORN_SCREW = (5.0, 1.5)             # head diameter and height, past the hub (not measured)
HORN_RC = HORN_TIP_R - HORN_TIP_W / 2   # axis to the centre of the round end
ARM_Z = (HORN_ARM_Z0, HORN_ARM_Z0 + HORN_ARM_T)
# The real servo has a round gear boss around the shaft that is longer than the upstream servo model
# (which ends at z -97.65). From the MG90S drawing: about 11.8 mm diameter, to 8.4 mm from the ear face.
SERVO_BOSS = (6.0, -98.6, -97.6)    # radius, z0, z1: added to the servo for the checks

# --- Holder ----------------------------------------------------------------------------------------
TUBE_R = 9.8                        # 19.6 mm in the 21.3 mm bore
SEAT_ANGLE = 30.0                   # cone seat at the tube end, angle from the tube axis. Steeper than the
                                    # friction angle of the plastic (about 17 degrees), so it cannot stick
SEAT_TIP_R = 8.8                    # tube radius at its end (the pen bore is 8.4)
SEAT_GAP = 0.4                      # the holder rests on the cone, this far above the plate, so the cone
                                    # decides the position and not the flat end
SEAT_H = (TUBE_R - SEAT_TIP_R) / math.tan(math.radians(SEAT_ANGLE))
HOLDER_Y0 = STOP_Y + SEAT_GAP       # wall end of the holder at pen down
SLIDE_Y = (HOLDER_Y0, 32.6)         # the part of the tube that is made smaller (below the clamp boss)
BORE_R = (E.PEN_BORE_D + E.PEN_GUIDE_GROW) / 2   # 10.65
RIB_R, RIB_AT_R = 0.9, 8.5          # two ribs in the pen bore, opposite the clamp bolt: a V seat
RIB_ANGLE = 45.0

ROOF_Y = 6.2                        # underside of the roof at pen down: the arm pushes here to lift
ROOF_T = 2.0
SLOT_H = 6.5                        # roof to floor. The arm end is 4.0 mm, so the holder has 2.5 mm of play.
                                    # The wider root of the arm needs part of it at the ends of the travel.
FLOOR_Y = ROOF_Y - SLOT_H           # top of the floor at pen down: the arm pushes here to lower
KEY_X = (54.5, 67.5)                # cheek A, from the tube to the end of the flag
SLOT_X1 = 62.5                      # the roof and the floor end here, so they touch only the round end
                                    # of the arm (its centre moves between x 59.6 and 61.9)
SLIT_X0 = 55.9                      # the arm end comes in to x 57.6
CHEEK_A_Z = (-107.2, -103.6)        # carries the roof and the floor; in the guide slot (z -108.15..-99.85)
SLIT_Z = (-103.6, -100.1)           # the arm (z ARM_Z, -102.9..-100.75) turns in here: 0.65 mm each side
CHEEK_B_Z = (-100.1, -98.9)         # second support, so the roof prints as a bridge
CHEEK_B_X0 = 58.3                   # outside the guide tower (its ring ends at x 57.6 here)
GUSSET_CUT = (57.6, 63.2, 2.0, 0.3)  # x0, x1, y top, margin in z: the gusset of the plate beside the guide
                                    # slot is cut away here, so cheek B and the floor clear it

FLAG_X = (62.0, 67.5)               # switch cam: outside the tower and the plate gusset
FLAG_Z = (-113.0, CHEEK_A_Z[0])
FLAG_RAMP = 4.0                     # 45 degree ramp above the flat face, this long in x and y
FLAG_LEAD_IN = 4.0                  # 45 degree chamfer at the wall end, so the flag pushes the roller of a
                                    # fitted switch aside when the holder is put in from above

# Spring parts: only with spring=True (the test rig).
SPRING_X, SPRING_Z = 53.2, -120.5   # spring axis, along y
FIN_X = (52.0, 54.4)                # fin on the holder for the spring screw
FIN_Z = (-125.0, -110.6)            # from inside the tube wall
FIN_Y = (31.5, 49.0)                # lowest point (1.2 above the block roof at pen down) to the tube top
FIN_SCREW_Y = (43.5, 46.5)          # two positions, to tune the spring force
M2_CLEAR_R = 1.2

# --- Bottom part -----------------------------------------------------------------------------------
BLOCK_ROOF_Y = 30.3                 # top of the hollow block behind the guide
SPRING_HOLE_R = 3.25                # through the block roof
PLATE_HOLE_R = 2.5                  # through the plate
PIN_GROOVE = (47.0, 59.4, 2.4, 2.2)  # x0, x1, width in z, depth: holds an M2 screw across the plate hole,
                                     # 0.2 mm below the wall face. The plate is 3.5 mm thick here.

# KW12-3 roller lever switch (HiLetgo listing drawing): body 20 x 10.2 x 6.4, two 2.5 mm holes 9.5
# apart on a line 2.9 above the base, operating position 14.5 +/-0.5 above the hole line.
SW_L, SW_H, SW_T = 20.0, 10.2, 6.4
SW_HOLE_LINE, SW_HOLE_PITCH, SW_OP = 2.9, 9.5, 14.5
SW_PRESS = 1.0                      # the flag pushes the roller this far past the operating position
SW_PRETRAVEL = 2.6
SW_ROLLER_R = 2.5
SW_ROLLER_FROM_END = 1.0            # ASSUMED: roller centre to the end of the body, to be measured
SW_PINS = 6.4
SW_Z = (-113.5, -107.1)             # the body, below the horn screw
SW_HOLE_X = FLAG_X[1] - SW_PRESS + SW_OP                 # 81.0
SW_X = (SW_HOLE_X - (SW_H - SW_HOLE_LINE), SW_HOLE_X + SW_HOLE_LINE)   # top face .. base
# The flag has a flat face up to FLAG_FACE_Y (at pen down) and a 45 degree ramp above it. On the
# ramp, the roller reaches the operating position SW_PRESS above the top of the flat face.
FLAG_FACE_Y = 8.5
SW_ROLLER_Y = FLAG_FACE_Y + SW_PRESS + SWITCH_LIFT       # 16.5
SW_Y = (SW_ROLLER_Y + SW_ROLLER_FROM_END - SW_L, SW_ROLLER_Y + SW_ROLLER_FROM_END)
SW_WALL_Z = (-117.5, SW_Z[0])
SW_WALL = (SW_X[0] - 0.5, SW_X[1] + 0.5, STOP_Y, SW_Y[1] + 0.5)   # x0, x1, y0, y1
NUT_AF, NUT_DEPTH = 4.3, 1.8        # M2 nut trap in the back of the wall

# Pen for the pictures: a Crayola broad line marker (BOM.md). Approximate sizes, not measured.
WALL_Y = -6.0                       # the wall side of the bottom plate (no rollers)
PEN_BODY_R, PEN_NOSE_R, PEN_NIB_R = 6.75, 3.5, 0.8
PEN_NOSE_L, PEN_NIB_L, PEN_L = 12.0, 6.0, 120.0

# The checks cut the bottom down to this area around the pen guide and the servo, so they are fast
# with the mesh bottom. It is also the area of the test rig.
LOCAL_X = (24.0, 96.0)
LOCAL_Z = (-133.4, -64.0)


# --- Geometry helpers ------------------------------------------------------------------------------
def prism(points, axis, a0, a1):
    """Polygon extruded along `axis` from a0 to a1. Points are (x, y) for z, (y, z) for x."""
    def p3(u, v):
        return gp_Pnt(u, v, a0) if axis == "z" else gp_Pnt(a0, u, v)
    poly = BRepBuilderAPI_MakePolygon()
    for u, v in points:
        poly.Add(p3(u, v))
    poly.Close()
    face = BRepBuilderAPI_MakeFace(poly.Wire()).Face()
    d = gp_Vec(0, 0, a1 - a0) if axis == "z" else gp_Vec(a1 - a0, 0, 0)
    return BRepPrimAPI_MakePrism(face, d).Shape()


def xcyl(y, z, r, x0, x1):
    return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x0, y, z), gp_Dir(1, 0, 0)), r, x1 - x0).Shape()


def one_solid(shape, name):
    parts = list(E.solids(shape))
    if len(parts) != 1:
        raise SystemExit(f"{name}: {len(parts)} solids, expected 1")
    return parts[0]


# --- Kinematics ------------------------------------------------------------------------------------
def arm_outline(theta, n=60):
    """Points (x, y) on both edges of the arm and on its round end, at servo angle theta (degrees;
    0 = arm toward the pen, positive = away from the wall)."""
    t = math.radians(theta)
    d = np.array([-math.cos(t), math.sin(t)])      # along the arm
    up = np.array([math.sin(t), math.cos(t)])      # across the arm, away from the wall at theta 0
    a = np.array([SERVO_X, SERVO_Y])
    pts = [a + u * d + side * (HORN_HUB_W / 2 + (HORN_TIP_W - HORN_HUB_W) / 2 * u / HORN_RC) * up
           for u in np.linspace(0, HORN_RC, n) for side in (1, -1)]
    pts += [a + HORN_RC * d + HORN_TIP_W / 2 * (math.cos(b) * up + math.sin(b) * d) for b in np.linspace(0, math.pi, n)]
    return np.array(pts)


def in_slot(theta):
    pts = arm_outline(theta)
    return pts[(pts[:, 0] >= SLIT_X0) & (pts[:, 0] <= SLOT_X1)]


def lift_roof(theta):
    """Holder lift when the roof rests on the arm (the arm lifts, or the user pushes the pen in)."""
    pts = in_slot(theta)
    return pts[:, 1].max() - ROOF_Y if len(pts) else 99.0     # 99: the arm has left the slot


def lift_floor(theta):
    """Holder lift when the floor rests on the arm (the arm lowers, or the wall pushes the pen back)."""
    pts = in_slot(theta)
    return pts[:, 1].min() - FLOOR_Y if len(pts) else 99.0


def solve(lift_fn, lift):
    """Servo angle that gives `lift` (bisection; both lift functions rise with the angle)."""
    lo, hi = -50.0, 50.0
    for _ in range(50):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if lift_fn(mid) < lift else (lo, mid)
    return (lo + hi) / 2


def theta_roof(lift):
    return solve(lift_roof, lift)


def theta_floor(lift):
    return solve(lift_floor, lift)


def theta_float():
    """With a spring: the angle that puts the arm end in the middle of the slot at pen down."""
    return (theta_roof(0.0) + theta_floor(0.0)) / 2


def horn(theta):
    hub = E.zcyl(SERVO_X, SERVO_Y, HORN_HUB_D / 2, HORN_HUB_Z1 - HORN_HUB_H, HORN_HUB_Z1)
    screw = E.zcyl(SERVO_X, SERVO_Y, HORN_SCREW[0] / 2, HORN_HUB_Z1 - HORN_HUB_H - HORN_SCREW[1],
                   HORN_HUB_Z1 - HORN_HUB_H)
    x1 = SERVO_X - HORN_RC
    arm = prism([(SERVO_X, SERVO_Y - HORN_HUB_W / 2), (x1, SERVO_Y - HORN_TIP_W / 2),
                 (x1, SERVO_Y + HORN_TIP_W / 2), (SERVO_X, SERVO_Y + HORN_HUB_W / 2)], "z", *ARM_Z)
    end = E.zcyl(x1, SERVO_Y, HORN_TIP_W / 2, *ARM_Z)
    t = gp_Trsf()
    t.SetRotation(gp_Ax1(gp_Pnt(SERVO_X, SERVO_Y, 0), gp_Dir(0, 0, 1)), -math.radians(theta))
    return BRepBuilderAPI_Transform(E.fuse_many([hub, screw, arm, end]), t, True).Shape()


# --- Parts -----------------------------------------------------------------------------------------
def pen_outline(lift, centre):
    """Side view of the marker as (h, y) points, clamped so that its tip touches the wall at
    LIFT_LOAD. A side view, not a section: a section beside the pen axis cuts off the tip."""
    tip = WALL_Y + lift - LIFT_LOAD
    y1, y2, y3 = tip + PEN_NIB_L, tip + PEN_NIB_L + PEN_NOSE_L, tip + PEN_L
    half = [(PEN_NIB_R, tip), (2.5, y1), (PEN_NOSE_R, y1), (PEN_BODY_R, y2), (PEN_BODY_R, y3)]
    return np.array([(centre + r, y) for r, y in half] + [(centre - r, y) for r, y in reversed(half)]
                    + [(centre + PEN_NIB_R, tip)])


def make_holder(upstream, spring=False):
    y0, y1 = SLIDE_Y
    body = E.cut(upstream, E.common(upstream, E.box(*KEY_BOX)))
    body = E.cut(body, E.box(AXIS_X - 30, STOP_Y - 5, AXIS_Z - 30, AXIS_X + 30, y0, AXIS_Z + 30))   # shorter by SEAT_GAP
    # smaller tube in the guide
    body = E.cut(body, E.cut(E.ycyl(AXIS_X, AXIS_Z, 12.0, y0 - 0.1, y1), E.ycyl(AXIS_X, AXIS_Z, TUBE_R, y0 - 0.2, y1 + 0.1)))
    tube = E.ycyl(AXIS_X, AXIS_Z, TUBE_R, y0, y1)
    # seat cone on the end of the tube (cut before the key is added, so the key keeps its feet)
    cone_cut = E.cut(E.ycyl(AXIS_X, AXIS_Z, 12.0, y0 - 0.1, y0 + SEAT_H),
                     E.ycone(AXIS_X, AXIS_Z, SEAT_TIP_R, TUBE_R, y0 - 0.001, y0 + SEAT_H))
    body, tube = E.cut(body, cone_cut), E.cut(tube, cone_cut)

    roof_top = ROOF_Y + ROOF_T
    (kx0, kx1), (az0, az1), (bz0, bz1) = KEY_X, CHEEK_A_Z, CHEEK_B_Z
    key = [
        E.box(kx0, y0, az0, kx1, roof_top, az1),                         # cheek A
        E.box(CHEEK_B_X0, y0, bz0, SLOT_X1, roof_top, bz1),              # cheek B
        E.box(kx0, ROOF_Y, az0, CHEEK_B_X0, roof_top, SLIT_Z[1]),        # roof inside the guide slot
        E.box(CHEEK_B_X0, ROOF_Y, az0, SLOT_X1, roof_top, bz1),          # roof outside the tower
        E.box(kx0, y0, az0, CHEEK_B_X0, FLOOR_Y, SLIT_Z[1]),             # floor inside the guide slot, on the bed
        E.box(CHEEK_B_X0, y0, az0, SLOT_X1, FLOOR_Y, bz1),               # floor outside the tower
        E.box(kx0, y0, SLIT_Z[0], SLIT_X0, roof_top, SLIT_Z[1]),         # closed end of the slot, at the tube
    ]
    fx0, fx1 = FLAG_X
    flag = prism([(fx0, y0), (fx1 - FLAG_LEAD_IN, y0), (fx1, y0 + FLAG_LEAD_IN), (fx1, FLAG_FACE_Y),
                  (fx1 - FLAG_RAMP, FLAG_FACE_Y + FLAG_RAMP),
                  (fx0, FLAG_FACE_Y + FLAG_RAMP)], "z", *FLAG_Z)

    pieces = [body, tube, flag] + key
    if spring:
        # spring fin: the underside rises at 45 degrees from the tube, so it prints without support
        (fz0, fz1), (fy0, fy1) = FIN_Z, FIN_Y
        pieces.append(prism([(fy0, fz1), (fy0 + (fz1 - fz0), fz0), (fy1, fz0), (fy1, fz1)], "x", *FIN_X))
    h = E.fuse_many(pieces)
    h = E.cut(h, E.ycyl(AXIS_X, AXIS_Z, PEN_BORE_R, y0 - 1.0, 50.0))
    if spring:
        for y in FIN_SCREW_Y:
            h = E.cut(h, xcyl(y, SPRING_Z, M2_CLEAR_R, FIN_X[0] - 1, FIN_X[1] + 1))
    a = math.radians(RIB_ANGLE)
    ribs = [E.ycyl(AXIS_X + s * RIB_AT_R * math.sin(a), AXIS_Z + RIB_AT_R * math.cos(a), RIB_R, y0, 49.0) for s in (-1, 1)]
    inside = E.ycyl(AXIS_X, AXIS_Z, SEAT_TIP_R - 0.05, y0, 49.0)      # the ribs must not come through the seat cone
    h = E.fuse_many([h] + [E.common(r, inside) for r in ribs])
    return one_solid(h, "pen holder")


def switch_parts():
    """(body with pins, zone of the lever and roller) for the checks and the renders."""
    body = E.box(SW_X[0], SW_Y[0], SW_Z[0], SW_X[1], SW_Y[1], SW_Z[1])
    pins = [E.box(SW_X[1], y - 0.4, SW_Z[0] + 1.5, SW_X[1] + SW_PINS, y + 0.4, SW_Z[1] - 1.5)
            for y in (SW_Y[0] + 1.6, SW_Y[0] + 10.4, SW_Y[0] + 17.7)]
    free_x = FLAG_X[1] - SW_PRESS - SW_PRETRAVEL            # roller surface with nothing on it
    zone = E.box(free_x, SW_Y[0] + 2.0, SW_Z[0] + 0.8, SW_X[0], SW_Y[1] + 1.5, SW_Z[1] - 0.8)
    return E.fuse_many([body] + pins), zone


def switch_holes():
    y_mid = (SW_Y[0] + SW_Y[1]) / 2
    return [(SW_HOLE_X, y_mid - SW_HOLE_PITCH / 2), (SW_HOLE_X, y_mid + SW_HOLE_PITCH / 2)]


def modify_bottom(b, spring=False):
    """The changes to the bottom part for the horn lift (after enclosure.modify_bottom)."""
    x0, x1, y0, y1 = SW_WALL
    wz0, wz1 = SW_WALL_Z
    b = E.fuse_many([b, E.box(x0, y0 - 0.5, wz0, x1, y1, wz1)])
    gx0, gx1, gy1, gm = GUSSET_CUT
    b = E.cut(b, E.box(gx0, STOP_Y, CHEEK_B_Z[0] - gm, gx1, gy1, CHEEK_B_Z[1] + gm))
    # cone seat: a ring at the bottom of the guide bore. It opens away from the plate, so it prints
    # without support. It is left out at the guide slot, where the key of the holder comes down.
    c = 0.02
    top = HOLDER_Y0 + (BORE_R - SEAT_TIP_R) / math.tan(math.radians(SEAT_ANGLE))
    ring = E.cut(E.ycyl(AXIS_X, AXIS_Z, BORE_R + 0.3, STOP_Y - 0.2, top), E.ycyl(AXIS_X, AXIS_Z, SEAT_TIP_R + c, STOP_Y - 1, HOLDER_Y0 + 0.001))
    ring = E.cut(ring, E.ycone(AXIS_X, AXIS_Z, SEAT_TIP_R + c, BORE_R + c, HOLDER_Y0, top + 0.001))
    g = E.PEN_GUIDE_GROW / 2 + 0.1
    ring = E.cut(ring, E.box(AXIS_X, STOP_Y - 1, E.PEN_SLOT_Z[0] - g, AXIS_X + 20, top + 1, E.PEN_SLOT_Z[1] + g))
    b = E.fuse_many([b, ring])
    r_hex = NUT_AF / 2 / math.cos(math.radians(30))
    for x, y in switch_holes():
        b = E.cut(b, E.zcyl(x, y, M2_CLEAR_R, wz0 - 1, wz1 + 1))
        hexagon = [(x + r_hex * math.cos(math.radians(60 * i + 30)), y + r_hex * math.sin(math.radians(60 * i + 30)))
                   for i in range(6)]
        b = E.cut(b, prism(hexagon, "z", wz0 - 1, wz0 + NUT_DEPTH))
    if spring:
        # spring path: block roof, plate, and the groove for the anchor screw on the wall side
        b = E.cut(b, E.ycyl(SPRING_X, SPRING_Z, SPRING_HOLE_R, 8.0, BLOCK_ROOF_Y + 1))
        b = E.cut(b, E.ycyl(SPRING_X, SPRING_Z, PLATE_HOLE_R, -7.0, 4.0))
        gx0, gx1, gw, gd = PIN_GROOVE
        b = E.cut(b, E.box(gx0, -7.0, SPRING_Z - gw / 2, gx1, -6.0 + gd, SPRING_Z + gw / 2))
    return b


# --- Checks and pictures ---------------------------------------------------------------------------
def overlap(a, b):
    return E.volume(E.common(a, b))


def section_lines(shape, axis, val):
    n = {"x": (1, 0, 0), "y": (0, 1, 0), "z": (0, 0, 1)}[axis]
    p = [0.0, 0.0, 0.0]
    p["xyz".index(axis)] = val
    s = BRepAlgoAPI_Section(shape, gp_Pln(gp_Pnt(*p), gp_Dir(*n)), False)
    s.Build()
    ex = TopExp_Explorer(s.Shape(), TopAbs_EDGE)
    while ex.More():
        c = BRepAdaptor_Curve(TopoDS.Edge_s(ex.Current()))
        d = GCPnts_QuasiUniformDeflection(c, 0.05)
        yield np.array([[d.Value(i).X(), d.Value(i).Y(), d.Value(i).Z()] for i in range(1, d.NbPoints() + 1)])
        ex.Next()


def section_plot(parts, axis, val, h, v, xlim, ylim, name, title, wall=False, note=None, pen_lift=None):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    fig, ax = plt.subplots(figsize=(11, 11 * (ylim[1] - ylim[0]) / (xlim[1] - xlim[0])), dpi=110)
    ih, iv = "xyz".index(h), "xyz".index(v)
    seen = set()
    for shape, color, lw, label in parts:
        for line in section_lines(shape, axis, val):
            ax.plot(line[:, ih], line[:, iv], color=color, lw=lw, label=None if label in seen else label)
            seen.add(label)
    if pen_lift is not None:
        o = pen_outline(pen_lift, AXIS_X if h == "x" else AXIS_Z)
        ax.fill(o[:, 0], o[:, 1], facecolor="tab:brown", alpha=0.18, edgecolor="tab:brown", lw=1.2, label="pen (side view)", zorder=0)
    if wall:
        ax.fill_between(xlim, ylim[0], WALL_Y, facecolor="none", edgecolor="0.6", hatch="////", lw=0)
        ax.plot(xlim, [WALL_Y, WALL_Y], color="0.4", lw=1.0)
        ax.text(xlim[0] + 1, WALL_Y - 2.5, "wall", fontsize=10, color="0.3", bbox=dict(fc="white", ec="none", pad=1))
    if note:
        ax.text(0.02, 0.97, note, transform=ax.transAxes, fontsize=9, va="top", bbox=dict(fc="white", ec="0.7", pad=4))
    ax.set_xlim(*xlim)
    ax.set_ylim(*ylim)
    ax.set_aspect("equal")
    ax.grid(True, lw=0.3)
    ax.set_xlabel(f"{h} (mm)")
    ax.set_ylabel(f"{v} (mm)")
    ax.set_title(f"{title} (section at {axis} = {val})")
    ax.legend(loc="upper right", fontsize=8, framealpha=0.9)
    fig.savefig(name, bbox_inches="tight")
    plt.close(fig)


def upright(shape):
    """Stand the holder on its wall end: (x, y, z) -> (x, -z, y), min corner at the origin."""
    t = gp_Trsf()
    t.SetValues(1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0)
    s = BRepBuilderAPI_Transform(shape, t, True).Shape()
    x0, y0, z0, *_ = E.bbox(s)
    return E.translate(s, -x0, -y0, -z0)


def on_bed(shape):
    """Rotate +90 degrees about x so the floor (y = -6) lies on the bed, then move to the origin."""
    t = gp_Trsf()
    t.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0)), math.pi / 2)
    s = BRepBuilderAPI_Transform(shape, t, True).Shape()
    x0, y0, z0, *_ = E.bbox(s)
    return E.translate(s, -x0, -y0, -z0)


def local_area(shape):
    return E.common(shape, E.box(LOCAL_X[0], -50, LOCAL_Z[0], LOCAL_X[1], 50, LOCAL_Z[1]))


class Scene:
    """The parts around the pen mechanism, for the check and the pictures."""

    def __init__(self, bottom, holder, others, spring=False):
        self.spring = spring
        self.bottom = local_area(bottom)
        self.holder = holder
        self.carriers = [E.make_carrier(c, m) for c, m in zip(E.find_carriers(others), (True, False))]
        self.servo = E.compound([others[i] for i in SERVO] + [E.zcyl(SERVO_X, SERVO_Y, *SERVO_BOSS)])
        self.sw_body, self.sw_zone = switch_parts()
        self.near = [(i, s) for i, s in enumerate(others) if i not in NOT_OBSTACLES and i not in SERVO
                     and E.bbox(s)[5] > -140 and E.bbox(s)[2] < -70 and E.bbox(s)[3] > 15 and E.bbox(s)[0] < 100]


def cases(spring=False):
    c = [("pen up", LIFT_UP, theta_roof(LIFT_UP)), ("switch, going up", SWITCH_LIFT, theta_roof(SWITCH_LIFT)),
         ("load", LIFT_LOAD, theta_roof(LIFT_LOAD)), ("lowering", 6.0, theta_floor(6.0)),
         ("pen down", DOWN_HOLD, theta_floor(DOWN_HOLD)), ("in the seat", 0.0, theta_floor(0.0))]
    return c + [("pen down, with a spring", 0.0, theta_float())] if spring else c


def check(scene):
    """(report lines, largest overlap in mm3). Up to 0.05 mm3 is contact, not a clash."""
    s = scene
    lines = ["Horn-lift pen mechanism: interference report (overlap volumes in mm3, 0.00 = clear)", ""]
    lines.append("servo angle in degrees (0 = arm toward the pen): " + ", ".join(f"{n} {t:.1f}" for n, _l, t in cases(s.spring)))
    lines.append(f"switch edge: {theta_roof(SWITCH_LIFT):.1f} going up, {theta_floor(SWITCH_LIFT):.1f} going down "
                 f"(the difference is the {SLOT_H - HORN_TIP_W:.1f} mm of play in the slot)")
    lines.append("lift on the roof (mm) by angle: " + ", ".join(f"{a}: {lift_roof(a):.1f}" for a in range(-40, 41, 10)))
    lines.append("lift on the floor (mm) by angle: " + ", ".join(f"{a}: {lift_floor(a):.1f}" for a in range(-40, 41, 10)))
    lines.append(f"the arm leaves the slot above {next(a for a in range(30, 91) if lift_roof(a) > 90) - 1} degrees")
    lines.append(f"roof top at pen up: y {ROOF_Y + ROOF_T + LIFT_UP:.1f} (carrier plate at {CARRIER_Y})")
    lines.append(f"cone seat: {SEAT_ANGLE:.0f} degrees from the axis, {SEAT_H:.2f} mm high on the tube. Side play of the tube end: "
                 f"0 in the seat, {DOWN_HOLD * math.tan(math.radians(SEAT_ANGLE)):.2f} mm at {DOWN_HOLD} mm above it, "
                 f"{BORE_R - TUBE_R:.2f} mm when lifted")
    lines.append(f"switch: body x {SW_X[0]:.1f}..{SW_X[1]:.1f}, y {SW_Y[0]:.1f}..{SW_Y[1]:.1f}; roller at y {SW_ROLLER_Y:.1f}; "
                 f"flag flat face up to y {FLAG_FACE_Y:.1f} at pen down")
    lines.append("")
    worst = 0.0
    switch = E.fuse_many([s.sw_body, s.sw_zone])
    for name, lift, theta in cases(s.spring):
        h = E.translate(s.holder, dy=lift)
        arm = horn(theta)
        pairs = {"holder / bottom": (h, s.bottom), "holder / servo": (h, s.servo), "holder / switch body": (h, s.sw_body),
                 "holder / left carrier": (h, s.carriers[0]), "holder / right carrier": (h, s.carriers[1]),
                 "holder / horn": (h, arm), "horn / bottom": (arm, s.bottom), "horn / switch": (arm, switch),
                 "horn / servo body": (arm, s.servo)}
        for i, other in s.near:
            pairs[f"holder / upstream solid #{i}"] = (h, other)
        hits = {k: v for k, v in ((k, overlap(a, b)) for k, (a, b) in pairs.items()) if v > 0.05}
        worst = max([worst] + list(hits.values()))
        lines.append(f"{name} (lift {lift:.1f} mm, {theta:.1f} degrees): " + (", ".join(f"{k} {v:.2f}" for k, v in hits.items()) or "clear"))
    fixed = {"switch / bottom": overlap(switch, s.bottom), "switch / servo": overlap(s.sw_body, s.servo),
             "switch / right carrier": overlap(s.sw_body, s.carriers[1])}
    lines.append("fixed parts: " + (", ".join(f"{k} {v:.2f}" for k, v in fixed.items() if v > 0.05) or "clear"))
    worst = max([worst] + list(fixed.values()))
    lines += ["", "PASS" if worst <= 0.05 else f"FAIL: largest overlap {worst:.2f} mm3"]
    return lines, worst


def pictures(scene, out_dir, prefix, full=True):
    """Section pictures of the mechanism. full=False makes only the arm and seat pictures."""
    s = scene

    def parts(lift, theta):
        return [(s.bottom, "black", 1.0, "bottom"), (s.carriers[0], "tab:purple", 0.8, "motor carriers"),
                (s.carriers[1], "tab:purple", 0.8, "motor carriers"), (s.servo, "tab:blue", 0.7, "servo"),
                (E.translate(s.holder, dy=lift), "tab:green", 1.2, "holder"), (horn(theta), "tab:orange", 1.2, "horn"),
                (s.sw_body, "tab:red", 1.0, "switch"), (s.sw_zone, "tab:red", 0.5, "switch")]

    def path(name):
        return os.path.join(out_dir, prefix + name)
    arm_z = round(sum(ARM_Z) / 2, 2)
    sw_z = round(sum(SW_Z) / 2, 2)
    views = [("down", DOWN_HOLD, theta_floor(DOWN_HOLD),
              f"Pen down: the arm holds the floor, {DOWN_HOLD} mm above the cone seat. The pen is clamped at LOAD,\n"
              f"so the tip is drawn {LIFT_LOAD - DOWN_HOLD:.1f} mm past the wall face. The real bot moves back by that amount."),
             ("down_spring", 0.0, theta_float(),
              "Pen down, with the spring: the holder is in its cone seat and the arm floats in the slot."),
             ("load", LIFT_LOAD, theta_roof(LIFT_LOAD), "LOAD: the user pushes the pen to the wall and tightens the bolt."),
             ("up", LIFT_UP, theta_roof(LIFT_UP), f"Pen up: the tip is {LIFT_UP - LIFT_LOAD:.1f} mm from the wall.")]
    for tag, lift, theta, note in views:
        if (not full and tag not in ("down", "up")) or (tag == "down_spring" and not s.spring):
            continue
        section_plot(parts(lift, theta), "z", arm_z, "x", "y", (25, 95), (-14, 55), path(f"arm_{tag}.png"),
                     f"Horn arm plane, {tag.replace('_', ' with ')}, wall at the bottom", wall=True, note=note, pen_lift=lift)
        if not full:
            continue
        section_plot(parts(lift, theta), "z", AXIS_Z, "x", "y", (25, 65), (-10, 16), path(f"seat_{tag}.png"),
                     f"Cone seat on the pen axis, {tag.replace('_', ' with ')}", wall=True)
        if tag in ("down", "up"):
            section_plot(parts(lift, theta), "z", sw_z, "x", "y", (25, 95), (-14, 55), path(f"switch_{tag}.png"),
                         f"Switch plane, pen {tag}, wall at the bottom", wall=True, pen_lift=lift)
            if s.spring:
                section_plot(parts(lift, theta), "x", SPRING_X, "z", "y", (-135, -60), (-14, 65), path(f"spring_{tag}.png"),
                             f"Spring plane, pen {tag}, wall at the bottom", wall=True, pen_lift=lift)
    if full:
        section_plot(parts(DOWN_HOLD, theta_floor(DOWN_HOLD)), "y", 3.0, "x", "z", (25, 95), (-135, -75), path("key.png"),
                     "Key through the slot, pen down, seen from the cover side")
