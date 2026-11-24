# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = [
#   "cadquery-ocp==7.7.2",
#   "numpy<2",
#   "matplotlib",
# ]
# ///
"""Generate Mural enclosure parts for the Makerbase MKS DLC32 V2.1 controller and its TS24 screen.

Based on the DLC32 V2.1 generator by michalrobertgora (github.com/michalrobertgora/mural, branch
dlc32-max). It reads the printed parts straight from the upstream STEP (exact B-rep), then:
  * STRETCHES the bottom and the cover along the wall-vertical axis (+z) by STRETCH_DZ at the
    featureless plane STRETCH_Z0. Everything above the plane (top corner posts, PD trigger clamp,
    top wall) moves up. The gap is filled with the extruded cross-section.
  * Removes the original controller's 4 standoffs, and adds 4 heat-set-insert bosses (upstream
    size) on the DLC32 V2.1 82 x 62 mm hole pattern.
  * Cuts a right-wall notch for the DC barrel plug and USB.
  * Replaces the OLED window with a TS24 mount on the outside of the cover.
  * Opens the pen guide bore and slot (PEN_GUIDE_GROW) and cuts 1.6 mm servo pilot holes
    (SERVO_POSTS). Makes the spur gear with a spline bore that grips (GEAR_BORE_D). These sizes
    were tested in PETG HF with the servo rig (servo_rig.py).
  * Builds the board envelope from Makerbase's V2.1 STEP model, adds the stepstick drivers,
    heatsinks and plug keep-outs, and checks it for interference against the new parts and every
    other upstream component (servo, PD board, ...).
  * Exports STLs, preview renders and a text report into stl/ (parts to print) and check/ (renders, report).

Run:  uv run variants/mks-dlc32-v2.1/enclosure.py   (the first run downloads the board STEP and parses the 40 MB
                                 upstream STEP, about 2 min; both are cached in .cache)

Coordinates (upstream STEP frame): x = across the bot (pen centre at x=45), y = height away from
the wall (bottom plate top at y=-3), z = vertical on the wall (+z = up, towards the belt pins).

Board placement: the board lies flat, 90 mm side along z, 70 mm side along x, parts facing away
from the wall. The motor-connector edge faces the low-x wall, the DC/USB/SD edge faces the high-x
("right") wall, and the ESP32/EXP end is at the bottom (z low). Seen from the front of the hanging
Mural, +x is on the viewer's left, so the motor connectors are on the viewer's right. This is the
only non-mirrored placement with this connector layout. Drivers go in the Y and Z sockets: the X socket sits under
the PD trigger.

Board STEP frame (Makerbase "MKS DLC32 V2.1_001 3D.step"): PCB at xs -90..0, ys 0..70, zs 0..1.6.
ys=70 is the motor-connector edge, xs=0 is the ESP32/EXP end. Mapping into the Mural frame:
  x = BOARD_X0 + 70 - ys,  y = BOSS_TOP_Y + zs,  z = BOARD_Z0 - xs
"""

from __future__ import annotations

import os
import sys
import urllib.request
from dataclasses import dataclass

import numpy as np
from OCP.BRep import BRep_Builder
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepAlgoAPI import BRepAlgoAPI_Common, BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepBuilderAPI import BRepBuilderAPI_Transform
from OCP.BRepExtrema import BRepExtrema_DistShapeShape
from OCP.BRepGProp import BRepGProp
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.BRepPrimAPI import (BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCone, BRepPrimAPI_MakeCylinder,
                             BRepPrimAPI_MakePrism)
from OCP.BRepTools import BRepTools
from OCP.Bnd import Bnd_Box
from OCP.GeomAbs import GeomAbs_Plane
from OCP.GProp import GProp_GProps
from OCP.ShapeUpgrade import ShapeUpgrade_UnifySameDomain
from OCP.StlAPI import StlAPI_Writer
from OCP.STEPControl import STEPControl_Reader
from OCP.TopAbs import TopAbs_FACE, TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS, TopoDS_Compound, TopoDS_Shape
from OCP.TopTools import TopTools_ListOfShape
from OCP.BRep import BRep_Tool
from OCP.gp import gp_Ax1, gp_Ax2, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
STEP_PATH = os.path.join(REPO, "STLs", "Mural v2.step")
CACHE = os.path.join(HERE, ".cache")
STL_OUT = os.path.join(HERE, "stl")      # parts to print
OUT = os.path.join(HERE, "check")        # envelopes, renders and the report
BOARD_STEP_URL = ("https://raw.githubusercontent.com/makerbase-mks/MKS-DLC32/HEAD/MKS-DLC32-main/"
                  "hardware/MKS%20DLC32%20V2.1_001/MKS%20DLC32%20V2.1_001%203D.step")

# ----------------------------------------------------------------------------------------------
# Parameters (all mm). Change here, re-run.
# ----------------------------------------------------------------------------------------------
STRETCH_Z0 = -25.0     # cut plane: prismatic region of both parts (between PD clamp and port panel)
STRETCH_DZ = 22.0      # how much longer the bay gets: Y-socket heatsink clears the PD trigger

BOARD_L, BOARD_W, BOARD_T = 90.0, 70.0, 1.6    # MKS DLC32 V2.1: 90 x 70, holes 82 x 62
HOLE_INSET = 4.0
BOARD_X0 = 10.0        # motor-connector edge; board centred on the pen axis x=45
BOARD_Z0 = -67.5       # ESP32/EXP edge; 1.8 mm above the servo body (top at z=-69.3)
PLATE_TOP_Y = -3.0     # bottom plate top surface
BOSS_TOP_Y = 0.0       # upstream boss height (3 mm); PCB underside sits here
BOSS_D = 8.0           # upstream 7.0; 8.0 leaves a 1.6 mm wall around the insert pocket
OLD_INSERT_D, OLD_INSERT_BOTTOM_Y = 4.2, -5.4        # upstream straight insert holes (filled)

# M3 tapered heat-set inserts, measured: 5.0 mm at the wide end, 4.2 at the narrow end, 4.0 long.
# The pocket has the same taper, INSERT_GRIP smaller on the diameter. The insert drops in about
# 1.5 mm, held upright along its full length, before the iron pushes it home.
INSERT_D_TOP, INSERT_D_BOTTOM, INSERT_L = 5.0, 4.2, 4.0
INSERT_GRIP = 0.3                   # pocket diameter less than the insert diameter
INSERT_EXTRA = 1.0                  # pocket depth below the insert, for displaced plastic
INSERT_CHAMFER = 0.4                # 45 degree lead-in at the opening

OLD_STANDOFFS = [(13.0, -65.5), (13.0, -1.5), (67.0, -65.5), (67.0, -1.5)]  # upstream controller

# Pen guide: the bore the pen holder slides in, along y, and the slot for the holder's rack key.
# Upstream leaves 0.1 mm per side (bore 21.0, holder 20.8; slot 8.0, key 7.8). Measured on prints
# (2026-11-22): both holders 20.61; the guide bore 20.83 in PLA (2 walls) but 20.61 in PETG
# (4 walls), so the PETG holder bound. PEN_GUIDE_GROW opens the bore and the slot on the diameter.
# Tested in the servo rig (PETG HF, 2026-11-23): the PETG holder slides freely.
PEN_AXIS_XZ = (45.0, -104.0)
PEN_BORE_D = 21.0                   # upstream
PEN_SLOT_Z = (-108.0, -100.0)       # upstream slot faces
PEN_SLOT_X_END = 57.47              # outer end of the slot walls
PEN_GUIDE_Y = (-3.0, 31.0)          # plate top to above the top of the guide (30.5)
PEN_GUIDE_GROW = 0.3

# Servo ear posts. The servo screws go in along z, parallel to the print layers. Upstream has a
# 1.0 mm pilot hole: a 2 mm self-tapping screw wedges the layers apart, and near the end of the
# left hole only about 0.6 mm of plastic separates it from the pen guide bore. These holes are
# filled and cut again at 1.6 mm (the usual pilot for a 2 mm self-tapping screw in plastic) with a
# lead-in chamfer. The left hole stops where 2 mm of wall remains to the opened pen guide bore.
# Tested in the servo rig (servo_rig.py), PETG HF, 2026-11-23.
EAR_FACE_Z = -90.1                  # top of both posts: the servo ears rest here
OLD_HOLE_R = 0.5
PILOT_D = 1.6
PILOT_CHAMFER = 0.3
# (x, y, old hole bottom z, new hole bottom z)
SERVO_POSTS = [
    (53.4, 9.5, -96.1, -93.85),     # left post, next to the pen guide bore: 3.75 mm deep
    (81.1, 9.5, -95.9, -95.9),      # right post: through, as upstream
]

# Spur gear on the MG90S spline. Upstream has a round 4.9 mm bore and holds the gear only with the
# horn screw, so it slipped. The bore must be small enough that the spline cuts its own teeth when
# the gear is pushed on by hand. Measured (2026-11-22/23, PETG HF on a P1S): spline 4.75 across the
# teeth; bores print about 0.35 under the design. Test gears: 4.5/4.6/4.7 printed 4.19/4.22/4.34
# and would not go on; 4.95 and 5.05 slipped; 4.85 gripped and drove the pen holder. In PLA, holes
# print about 0.2 larger than in PETG, so this size is for PETG only.
GEAR_AXIS_XY = (72.641, 9.5)
GEAR_BORE_Z = (-101.1, -98.1)       # spline bore, 3 mm deep, open at the servo end (z -98.1)
GEAR_BORE_R_UPSTREAM = 2.45
GEAR_BORE_D = 4.85
GEAR_BORE_CHAMFER = 0.3             # lead-in so the spline starts straight

RIGHT_WALL_X = (88.5, 93.0)         # cut range through the right wall (inner face x=89, outer 92)
POWER_USB_OPENING_U = (46.0, 77.0)  # u = -xs span of USB (u47.9-60.5) + DC jack (u64.6-75) + margin
POWER_USB_OPENING_TOP = 17.0        # y of opening top (connectors reach y=12.7)

CLEARANCE_MIN = 0.5    # required gap between envelope and any part
FOOTPRINT_MARGIN = 0.8  # cleared space around the PCB outline

# Driver sockets in the board STEP frame: xs span of the two header rows, ys span of the rows.
DRIVER_SOCKETS_XS = {"X": (-81.4, -66.2), "Y": (-65.3, -50.1), "Z": (-49.2, -34.0)}
DRIVER_SOCKET_YS = (41.2, 61.5)
DRIVER_SOCKET_TOP_ZS = 8.7
USED_SOCKETS = ("Y", "Z")
STEPSTICK_PCB_T, HEATSINK, HEATSINK_H = 1.6, 9.0, 10.0

# Plug and cable keep-outs in the board STEP frame: (xs0, xs1, ys0, ys1, zs0, zs1).
KEEP_OUTS = {
    "Y1 motor plug + cable": (-68.1, -55.7, 62.0, 69.0, 8.7, 18.0),
    "Z motor plug + cable": (-40.9, -28.5, 62.0, 69.0, 8.7, 18.0),
    "servo signal plug (TTL J18)": (-18.7, -8.8, 62.0, 69.0, 8.7, 18.0),
    "servo 5V plug (Probe J12)": (-25.1, -19.3, 51.0, 62.0, 8.7, 18.0),
    "EXP1/EXP2 ribbon plugs": (-20.5, 0.5, 8.0, 27.5, 10.8, 20.0),
    "PD power plug into DC jack": (-75.0, -64.6, -14.0, -3.8, 0.0, 11.4),
}

# Upstream assembly components to check against, keyed by bbox (x0, y0, z0, x1, y1, z1).
# Anything inside one of these volumes is dropped: the original controller board (replaced by
# the DLC32), and the OLED with its holder and wiring (replaced by the TS24).
DROPPED_COMPONENT_BOXES = {
    "original controller": (8.0, -2.0, -75.0, 81.0, 12.5, 2.0),
    "OLED + holder": (26.0, 15.0, -65.0, 66.0, 28.0, -39.0),
}

# MKS TS24 screen, mounted on the outside of the cover on 4 M3 male-female standoffs. The
# standoffs screw into heat-set inserts in bosses on the inside of the cover plate.
# Positions are in front-view coordinates (a, b) of the TS24 PCB: a = from the left edge,
# b = from the bottom edge, seen from the front (screen side). The EXP headers are on the back
# along the bottom edge, the buzzer near the top-left corner. Header and buzzer positions were
# measured with calipers on a real TS24 (2026-11-21); the shroud depth (9.2 mm) is from a photo.
# The frame is right-handed: seen from the front of the hanging Mural (looking towards the wall,
# -y), +x points to the viewer's LEFT. ts24_xz() does the mapping.
# TS24_LAYOUT "upright": headers at the bottom edge. "rotated": the TS24 is turned 180 degrees,
# headers at the top edge, and the firmware uses setRotation(3). Upright fails the check: its
# ribbon plugs hit the Z motor plug and the servo plug on the Probe connector.
TS24_LAYOUT = "rotated"
COVER_PLATE_Y = (27.3, 30.3)        # cover top plate, inner and outer face (outer = bed side), probed
TS24_W, TS24_H = 80.26, 50.0        # PCB, measured
TS24_X0 = 45.0 - TS24_W / 2         # left edge: centred on the pen axis
TS24_Z0 = -48.0                     # bottom edge: header plugs clear the board's EXP plugs
TS24_SPACER = 5.0                   # M3 spacer length: cover face to the back of the TS24 PCB
TS24_PCB_T = 1.6
# Hole centres are TS24_HOLE_INSET in from both edges: 73.56 x 43.30 mm centre to centre.
# Measured from 2 level photos of a real TS24, rectified on the PCB outline (2026-11-24): the
# holes are 3.1 to 3.6 mm in, about 3.35 on average. The first value, 4.55, put the standoffs 2.4 mm too close together.
# The headers start 10 mm from the bottom edge, so all four holes take a spacer.
TS24_HOLE_INSET = 3.35
_i = TS24_HOLE_INSET
TS24_HOLES_AB = [(_i, _i), (_i, TS24_H - _i), (TS24_W - _i, TS24_H - _i), (TS24_W - _i, _i)]
TS24_SCREW_HOLE_D = 3.2             # M3 clearance below the insert pocket
TS24_STUD_L = 6.0                   # longest standoff thread that the check allows
TS24_HEADERS_AB = (35.5, 79.5, 10.0, 19.2)  # EXP1 + EXP2 shrouds, end to end; 10.0 measured
TS24_HEADER_DEPTH = 20.0            # back of the PCB to the ribbon plug tips, measured
TS24_BUZZER = (8.0, 33.0, 12.0, 10.0)       # centre a, b, diameter, height; measured
TS24_FRONT_H = 5.0                  # display stack on the front (render only)
TS24_SLOT_MARGIN = 2.0              # around the header plugs
TS24_BUZZER_MARGIN = 1.0
# The plate is open under the whole TS24 outline, so every part on its back has room. Only a
# square pad in each corner stays, for the insert boss.
TS24_CORNER_PAD = 10.0              # pad size from each PCB edge; holes are 3.35 in, heads 6 wide
OLED_WINDOW_FILL = (26.0, 66.0, -61.0, -43.0)   # x0, x1, z0, z1 of the old OLED window


# ----------------------------------------------------------------------------------------------
# OCP helpers
# ----------------------------------------------------------------------------------------------
def box(x0, y0, z0, x1, y1, z1) -> TopoDS_Shape:
    return BRepPrimAPI_MakeBox(gp_Pnt(x0, y0, z0), gp_Pnt(x1, y1, z1)).Shape()


def ycyl(x, z, r, y0, y1) -> TopoDS_Shape:
    return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x, y0, z), gp_Dir(0, 1, 0)), r, y1 - y0).Shape()


def ycone(x, z, r0, r1, y0, y1) -> TopoDS_Shape:
    """Cone along y: radius r0 at y0, r1 at y1 (y1 > y0)."""
    return BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(x, y0, z), gp_Dir(0, 1, 0)), r0, r1, y1 - y0).Shape()


def zcyl(x, y, r, z0, z1) -> TopoDS_Shape:
    return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x, y, z0), gp_Dir(0, 0, 1)), r, z1 - z0).Shape()


def zchamfer(x, y, r, z_face, c) -> TopoDS_Shape:
    """45 degree lead-in of depth c at a hole of radius r that opens upward at z_face."""
    return BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(x, y, z_face - c), gp_Dir(0, 0, 1)),
                                r, r + c + 0.1, c + 0.1).Shape()


def insert_pocket(x, z, y_face, direction):
    """Tapered heat-set insert pocket that opens at y_face and goes in `direction` (+1 or -1)."""
    top, bottom = (INSERT_D_TOP - INSERT_GRIP) / 2, (INSERT_D_BOTTOM - INSERT_GRIP) / 2
    def span(d0, d1):
        a, b = y_face + direction * d0, y_face + direction * d1
        return (a, b) if a < b else (b, a)
    def taper(r_face, r_deep, d0, d1):
        y0, y1 = span(d0, d1)
        # the radius at the face end goes to whichever y the face end is
        return ycone(x, z, r_face, r_deep, y0, y1) if direction > 0 else ycone(x, z, r_deep, r_face, y0, y1)
    pieces = [
        taper(top + INSERT_CHAMFER, top, -0.01, INSERT_CHAMFER),
        taper(top, bottom, 0, INSERT_L),
        ycyl(x, z, bottom, *span(INSERT_L - 0.01, INSERT_L + INSERT_EXTRA)),
    ]
    return fuse_many(pieces)


def translate(s, dx=0.0, dy=0.0, dz=0.0) -> TopoDS_Shape:
    t = gp_Trsf()
    t.SetTranslation(gp_Vec(dx, dy, dz))
    return BRepBuilderAPI_Transform(s, t, True).Shape()


def _bool(op, a, b):
    o = op(a, b)
    o.SetFuzzyValue(1e-5)
    o.Build()
    if not o.IsDone():
        raise RuntimeError(f"{op.__name__} failed")
    return o.Shape()


def common(a, b):
    return _bool(BRepAlgoAPI_Common, a, b)


def cut(a, b):
    return _bool(BRepAlgoAPI_Cut, a, b)


def fuse_many(shapes):
    args, tools = TopTools_ListOfShape(), TopTools_ListOfShape()
    args.Append(shapes[0])
    for s in shapes[1:]:
        tools.Append(s)
    f = BRepAlgoAPI_Fuse()
    f.SetArguments(args)
    f.SetTools(tools)
    f.SetFuzzyValue(1e-5)
    f.Build()
    if not f.IsDone():
        raise RuntimeError("fuse failed")
    return unify(f.Shape())


def unify(s):
    u = ShapeUpgrade_UnifySameDomain(s, True, True, False)
    u.Build()
    return u.Shape()


def compound(shapes):
    c = TopoDS_Compound()
    b = BRep_Builder()
    b.MakeCompound(c)
    for s in shapes:
        b.Add(c, s)
    return c


def bbox(s):
    b = Bnd_Box()
    BRepBndLib.Add_s(s, b)
    return b.Get()


def volume(s):
    p = GProp_GProps()
    BRepGProp.VolumeProperties_s(s, p)
    return p.Mass()


def solids(s):
    ex = TopExp_Explorer(s, TopAbs_SOLID)
    while ex.More():
        yield ex.Current()
        ex.Next()


def write_stl(s, path, deflection=0.05):
    BRepMesh_IncrementalMesh(s, deflection, False, 0.3, True)
    w = StlAPI_Writer()
    w.ASCIIMode = False
    if not w.Write(s, path):
        raise RuntimeError(f"STL write failed: {path}")


def mesh_triangles(s, deflection=0.2):
    """Return (n,3,3) triangle array of a shape."""
    BRepMesh_IncrementalMesh(s, deflection, False, 0.5, True)
    tris = []
    ex = TopExp_Explorer(s, TopAbs_FACE)
    while ex.More():
        face = TopoDS.Face_s(ex.Current())
        loc = TopLoc_Location()
        tri = BRep_Tool.Triangulation_s(face, loc)
        if tri is not None:
            trsf = loc.Transformation()
            nodes = [tri.Node(i).Transformed(trsf) for i in range(1, tri.NbNodes() + 1)]
            pts = np.array([[p.X(), p.Y(), p.Z()] for p in nodes])
            for i in range(1, tri.NbTriangles() + 1):
                a, b, c = tri.Triangle(i).Get()
                tris.append(pts[[a - 1, b - 1, c - 1]])
        ex.Next()
    return np.array(tris) if tris else np.zeros((0, 3, 3))


# ----------------------------------------------------------------------------------------------
# Source geometry
# ----------------------------------------------------------------------------------------------
def _matches(bb, size, tol=0.5):
    x0, y0, z0, x1, y1, z1 = bb
    return all(abs(a - b) < tol for a, b in zip((x1 - x0, y1 - y0, z1 - z0), size))


def load_sources():
    os.makedirs(CACHE, exist_ok=True)
    paths = {k: os.path.join(CACHE, f"{k}.brep") for k in ("bottom", "cover", "others")}
    if not all(os.path.exists(p) for p in paths.values()):
        print("Parsing upstream STEP (one-off, ~2 min)...")
        r = STEPControl_Reader()
        if r.ReadFile(STEP_PATH) != 1:
            raise SystemExit(f"cannot read {STEP_PATH}")
        r.TransferRoots()
        bottom = cover = None
        others = []
        for s in solids(r.OneShape()):
            bb = bbox(s)
            if bottom is None and _matches(bb, (170.0, 36.3, 145.7)):
                bottom = s
            elif cover is None and _matches(bb, (103.8, 33.3, 112.2)):
                cover = s
            else:
                others.append(s)
        if bottom is None or cover is None:
            raise SystemExit("could not identify bottom/cover solids in STEP")
        BRepTools.Write_s(bottom, paths["bottom"])
        BRepTools.Write_s(cover, paths["cover"])
        BRepTools.Write_s(compound(others), paths["others"])
    out = {}
    for k, p in paths.items():
        s = TopoDS_Shape()
        BRepTools.Read_s(s, p, BRep_Builder())
        out[k] = s
    return out["bottom"], out["cover"], list(solids(out["others"]))


# ----------------------------------------------------------------------------------------------
# Operations
# ----------------------------------------------------------------------------------------------
BIG = 1000.0


def stretch_z(shape, z0, dz):
    """Split at plane z=z0, move the upper part by dz, fill the gap with the extruded section."""
    lower = common(shape, box(-BIG, -BIG, -BIG, BIG, BIG, z0))
    upper = common(shape, box(-BIG, -BIG, z0, BIG, BIG, BIG))
    prisms = []
    ex = TopExp_Explorer(lower, TopAbs_FACE)
    while ex.More():
        f = TopoDS.Face_s(ex.Current())
        a = BRepAdaptor_Surface(f)
        if a.GetType() == GeomAbs_Plane:
            n = a.Plane().Axis().Direction()
            fb = bbox(f)
            if abs(abs(n.Z()) - 1) < 1e-6 and abs(fb[2] - z0) < 1e-4 and abs(fb[5] - z0) < 1e-4:
                prisms.append(BRepPrimAPI_MakePrism(f, gp_Vec(0, 0, dz)).Shape())
        ex.Next()
    if not prisms:
        raise RuntimeError("stretch: no section faces found at z0")
    return fuse_many([lower, translate(upper, dz=dz)] + prisms)


def board_to_xyz(u, v):
    return BOARD_X0 + v, BOARD_Z0 + u


def board_holes():
    return [board_to_xyz(u, v) for u in (HOLE_INSET, BOARD_L - HOLE_INSET)
            for v in (HOLE_INSET, BOARD_W - HOLE_INSET)]


def board_step_to_mural():
    """Rigid transform from the Makerbase board STEP frame into the Mural frame (see docstring)."""
    t = gp_Trsf()
    t.SetValues(0, -1, 0, BOARD_X0 + BOARD_W,
                0, 0, 1, BOSS_TOP_Y,
                -1, 0, 0, BOARD_Z0)
    return t


def load_board():
    """The DLC32 V2.1 STEP model as a compound of solids, already placed in the Mural frame."""
    os.makedirs(CACHE, exist_ok=True)
    step = os.path.join(CACHE, "dlc32_v2.1.step")
    brep = os.path.join(CACHE, "dlc32_v2.1.brep")
    if not os.path.exists(brep):
        if not os.path.exists(step):
            print("Downloading the DLC32 V2.1 STEP from makerbase-mks/MKS-DLC32...")
            urllib.request.urlretrieve(BOARD_STEP_URL, step)
        r = STEPControl_Reader()
        if r.ReadFile(step) != 1:
            raise SystemExit(f"cannot read {step}")
        r.TransferRoots()
        BRepTools.Write_s(r.OneShape(), brep)
    s = TopoDS_Shape()
    BRepTools.Read_s(s, brep, BRep_Builder())
    return BRepBuilderAPI_Transform(s, board_step_to_mural(), True).Shape()


def step_box(xs0, xs1, ys0, ys1, zs0, zs1):
    """A box given in the board STEP frame, placed in the Mural frame."""
    return BRepBuilderAPI_Transform(box(xs0, ys0, zs0, xs1, ys1, zs1), board_step_to_mural(), True).Shape()


def make_envelope():
    parts = {}
    pcb, components = None, []
    for s in solids(load_board()):
        x0, y0, z0, x1, y1, z1 = bbox(s)
        if abs((x1 - x0) - BOARD_W) < 0.1 and abs((z1 - z0) - BOARD_L) < 0.1 and abs((y1 - y0) - BOARD_T) < 0.1:
            pcb = s
        else:
            components.append(s)
    if pcb is None:
        raise SystemExit("could not identify the PCB in the board STEP")
    parts["PCB"] = pcb
    parts["board components (Makerbase STEP)"] = compound(components)
    # Through-hole pin ends that the STEP may not model: a blanket under the PCB, except the
    # component-free rings around the mounting holes, where the bosses are.
    under = box(BOARD_X0, PLATE_TOP_Y + 0.5, BOARD_Z0, BOARD_X0 + BOARD_W, BOSS_TOP_Y, BOARD_Z0 + BOARD_L)
    for x, z in board_holes():
        under = cut(under, ycyl(x, z, BOSS_D / 2 + CLEARANCE_MIN + 0.1, -BIG, BIG))
    parts["through-hole pins under PCB"] = under
    ys0, ys1 = DRIVER_SOCKET_YS
    for sock in USED_SOCKETS:
        xs0, xs1 = DRIVER_SOCKETS_XS[sock]
        top = DRIVER_SOCKET_TOP_ZS + STEPSTICK_PCB_T
        parts[f"{sock} TMC2209"] = step_box(xs0, xs1, ys0, ys1, DRIVER_SOCKET_TOP_ZS, top)
        xc, yc, hs = (xs0 + xs1) / 2, (ys0 + ys1) / 2, HEATSINK / 2
        parts[f"{sock} heatsink"] = step_box(xc - hs, xc + hs, yc - hs, yc + hs, top, top + HEATSINK_H)
    for name, b in KEEP_OUTS.items():
        parts[name] = step_box(*b)
    return parts


def modify_bottom(bottom):
    b = stretch_z(bottom, STRETCH_Z0, STRETCH_DZ)
    # 1) clear everything above the plate within the new board footprint (+margin): the original
    #    controller's standoffs and edge supports, and the inner end of the old left port block
    m = FOOTPRINT_MARGIN
    b = cut(b, box(BOARD_X0 - m, PLATE_TOP_Y, BOARD_Z0 - m, BOARD_X0 + BOARD_W + m, 25,
                   BOARD_Z0 + BOARD_L + m))
    # 2) fill the old standoffs' insert holes back up to the plate surface
    for x, z in OLD_STANDOFFS:
        zz = z + (STRETCH_DZ if z > STRETCH_Z0 else 0)
        b = fuse_many([b, ycyl(x, zz, OLD_INSERT_D / 2 + 0.3, OLD_INSERT_BOTTOM_Y - 0.5, PLATE_TOP_Y)])
    # 3) new bosses with tapered heat-set insert pockets
    for x, z in board_holes():
        b = fuse_many([b, ycyl(x, z, BOSS_D / 2, PLATE_TOP_Y - 0.5, BOSS_TOP_Y)])
        b = cut(b, insert_pocket(x, z, BOSS_TOP_Y, -1))
    # 4) more clearance for the pen holder in the pen guide
    g = PEN_GUIDE_GROW / 2
    x, z = PEN_AXIS_XZ
    y0, y1 = PEN_GUIDE_Y
    b = cut(b, ycyl(x, z, PEN_BORE_D / 2 + g, y0, y1))
    b = cut(b, box(x, y0, PEN_SLOT_Z[0] - g, PEN_SLOT_X_END, y1, PEN_SLOT_Z[1] + g))
    # 5) servo ear posts: fill the 1.0 mm pilot holes, cut 1.6 mm ones with a lead-in
    r = PILOT_D / 2
    for x, y, old_bottom, new_bottom in SERVO_POSTS:
        b = fuse_many([b, zcyl(x, y, OLD_HOLE_R + 0.05, old_bottom, EAR_FACE_Z)])
        b = cut(b, zcyl(x, y, r, new_bottom, EAR_FACE_Z + 0.1))
        b = cut(b, zchamfer(x, y, r, EAR_FACE_Z, PILOT_CHAMFER))
    return b


def make_gear(gear):
    """The upstream spur gear with its spline bore filled and cut again at GEAR_BORE_D, in the
    upstream STEP axes."""
    x, y = GEAR_AXIS_XY
    z0, z1 = GEAR_BORE_Z
    g = fuse_many([gear, zcyl(x, y, GEAR_BORE_R_UPSTREAM + 0.05, z0, z1)])
    g = cut(g, zcyl(x, y, GEAR_BORE_D / 2, z0, z1 + 0.1))
    return cut(g, zchamfer(x, y, GEAR_BORE_D / 2, z1, GEAR_BORE_CHAMFER))


def gear_in_plate_axes(g):
    """Move the gear into the axes of the upstream plate mesh ("white parts.3mf"): centred on the
    origin, axis along y, bore end at -y. That is the STEP gear turned +90 degrees about x."""
    x0, y0, z0, x1, y1, z1 = bbox(g)
    t = gp_Trsf()
    t.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0)), np.pi / 2)
    move = gp_Trsf()
    move.SetTranslation(gp_Vec(-(x0 + x1) / 2, -(y0 + y1) / 2, -(z0 + z1) / 2))
    t.Multiply(move)
    return BRepBuilderAPI_Transform(g, t, True).Shape()


TS24_BACK_Y = COVER_PLATE_Y[1] + TS24_SPACER


def ts24_xz(a, b):
    if TS24_LAYOUT == "rotated":
        return TS24_X0 + a, TS24_Z0 + TS24_H - b
    return TS24_X0 + TS24_W - a, TS24_Z0 + b


def ts24_rect(a0, a1, b0, b1):
    """Front-view rectangle -> (x0, x1, z0, z1) in the Mural frame, ordered."""
    xa, za = ts24_xz(a0, b0)
    xb, zb = ts24_xz(a1, b1)
    return min(xa, xb), max(xa, xb), min(za, zb), max(za, zb)


def ts24_parts():
    """The TS24 and its fixings, in the Mural frame. Checked like the board envelope."""
    parts = {}
    x0, x1, z0, z1 = ts24_rect(0, TS24_W, 0, TS24_H)
    parts["TS24 PCB + display"] = box(x0, TS24_BACK_Y, z0, x1, TS24_BACK_Y + TS24_PCB_T + TS24_FRONT_H, z1)
    hx0, hx1, hz0, hz1 = ts24_rect(*TS24_HEADERS_AB)
    parts["TS24 EXP headers + ribbon plugs"] = box(hx0, TS24_BACK_Y - TS24_HEADER_DEPTH, hz0, hx1, TS24_BACK_Y, hz1)
    ba, bb, bd, bh = TS24_BUZZER
    bx, bz = ts24_xz(ba, bb)
    parts["TS24 buzzer"] = ycyl(bx, bz, bd / 2, TS24_BACK_Y - bh, TS24_BACK_Y)
    y_out = COVER_PLATE_Y[1]
    for i, (a, b) in enumerate(TS24_HOLES_AB):
        x, z = ts24_xz(a, b)
        parts[f"TS24 standoff thread #{i}"] = ycyl(x, z, 1.5, y_out - TS24_STUD_L, y_out)
    return parts


def add_ts24_mount(c):
    """Fill the OLED window, then cut the TS24 opening, the deeper ribbon slot and buzzer hole
    under it, and the screw holes. All of them go straight through the plate, so the cover still prints with its outer face on the bed."""
    y_in, y_out = COVER_PLATE_Y
    fx0, fx1, fz0, fz1 = OLED_WINDOW_FILL
    c = fuse_many([c, box(fx0, y_in, fz0, fx1, y_out, fz1)])
    y0, y1 = 20.0, y_out + 1      # also clears the old OLED holder bosses under the plate
    a0, a1, b0, b1 = TS24_HEADERS_AB
    m = TS24_SLOT_MARGIN
    sx0, sx1, sz0, sz1 = ts24_rect(a0 - m, a1 + m, b0 - m, b1 + m)
    c = cut(c, box(sx0, y0, sz0, sx1, y1, sz1))
    ba, bb, bd, _ = TS24_BUZZER
    bx, bz = ts24_xz(ba, bb)
    c = cut(c, ycyl(bx, bz, bd / 2 + TS24_BUZZER_MARGIN, y0, y1))
    # the opening through the plate: the TS24 outline less the 4 corner pads
    p = TS24_CORNER_PAD
    for a0, a1, b0, b1 in [(p, TS24_W - p, 0, TS24_H), (0, TS24_W, p, TS24_H - p)]:
        ox0, ox1, oz0, oz1 = ts24_rect(a0, a1, b0, b1)
        c = cut(c, box(ox0, y_in - 0.01, oz0, ox1, y1, oz1))
    for a, b in TS24_HOLES_AB:
        x, z = ts24_xz(a, b)
        # boss on the inside of the plate, insert pocket from the outer face, screw hole beyond it
        depth = INSERT_L + INSERT_EXTRA
        c = fuse_many([c, ycyl(x, z, BOSS_D / 2, y_out - depth - 1.0, y_in + 1.0)])
        c = cut(c, insert_pocket(x, z, y_out, -1))
        c = cut(c, ycyl(x, z, TS24_SCREW_HOLE_D / 2, y0, y1))
    # The opening cuts the old OLED holder bosses off the plate. Drop those loose pieces.
    return max(solids(c), key=volume)


def modify_cover(cover):
    c = stretch_z(cover, STRETCH_Z0, STRETCH_DZ)
    # trim the inner face of the ledge above the old left port panel (beside the motor connectors)
    m = FOOTPRINT_MARGIN
    c = cut(c, box(BOARD_X0 - m, PLATE_TOP_Y, -64.5, BOARD_X0 + 2, 25, -29.5))
    # right-wall notch for the DC barrel plug + USB (open at the bottom edge: prints cleanly and
    # lets the cover drop over plugged cables)
    _, z0 = board_to_xyz(POWER_USB_OPENING_U[0], 0)
    _, z1 = board_to_xyz(POWER_USB_OPENING_U[1], 0)
    c = cut(c, box(RIGHT_WALL_X[0], PLATE_TOP_Y - 1, z0, RIGHT_WALL_X[1], POWER_USB_OPENING_TOP, z1))
    return add_ts24_mount(c)


def place_others(others):
    """Upstream components to clear, moved like the part they're mounted on."""
    keep = []
    for s in others:
        x0, y0, z0, x1, y1, z1 = bbox(s)
        if any(x0 >= X0 and y0 >= Y0 and z0 >= Z0 and x1 <= X1 and y1 <= Y1 and z1 <= Z1
               for X0, Y0, Z0, X1, Y1, Z1 in DROPPED_COMPONENT_BOXES.values()):
            continue  # replaced by the DLC32 or the TS24
        if x1 < -5 or x0 > 95 or y0 > 32 or z1 < -80 or z0 > 13:
            continue  # not near the board bay
        if z0 > STRETCH_Z0:
            s = translate(s, dz=STRETCH_DZ)
        keep.append(s)
    return keep


# ----------------------------------------------------------------------------------------------
# Checks + renders
# ----------------------------------------------------------------------------------------------
@dataclass
class Clash:
    env: str
    other: str
    overlap_mm3: float
    gap_mm: float
    where: str


# Intentional contacts (e.g. the PCB resting on its bosses): (envelope name, target name).
ALLOWED_CONTACT = {("PCB", "bottom (new)")} | {
    (f"TS24 standoff thread #{i}", "cover (new)") for i in range(len(TS24_HOLES_AB))}


def check(envelope, targets):
    clashes = []
    # Check each solid of a compound on its own: the distance query on a compound of many
    # solids reports false zero gaps.
    pieces = [(ename, piece) for ename, eshape in envelope.items() for piece in solids(eshape)]
    for ename, eshape in pieces:
        eb = bbox(eshape)
        for tname, tshape in targets.items():
            tb = bbox(tshape)
            if any(eb[i] > tb[i + 3] + CLEARANCE_MIN or tb[i] > eb[i + 3] + CLEARANCE_MIN for i in range(3)):
                continue
            inter = common(eshape, tshape)
            ov = volume(inter)
            d = BRepExtrema_DistShapeShape(eshape, tshape)
            gap = d.Value() if d.IsDone() else float("nan")
            if (ename, tname) in ALLOWED_CONTACT and ov < 1e-3:
                continue
            if ov <= 1e-3 and gap < CLEARANCE_MIN:
                # The distance query sometimes reports a false zero gap (seen on small SMD
                # solids in the board STEP). Confirm it: no target material inside the piece's
                # bounding box grown by the clearance means the clearance is met.
                m = CLEARANCE_MIN
                zone = box(eb[0] - m, eb[1] - m, eb[2] - m, eb[3] + m, eb[4] + m, eb[5] + m)
                if volume(common(zone, tshape)) <= 1e-6:
                    continue
            if ov > 1e-3 or gap < CLEARANCE_MIN:
                if ov > 1e-3:
                    ib = bbox(inter)
                    where = "overlap x[%.1f,%.1f] y[%.1f,%.1f] z[%.1f,%.1f]" % (
                        ib[0], ib[3], ib[1], ib[4], ib[2], ib[5])
                else:
                    p1, p2 = d.PointOnShape1(1), d.PointOnShape2(1)
                    where = "closest env(%.1f,%.1f,%.1f) part(%.1f,%.1f,%.1f)" % (
                        p1.X(), p1.Y(), p1.Z(), p2.X(), p2.Y(), p2.Z())
                clashes.append(Clash(ename, tname, ov, gap, where))
    return clashes


def render(shapes_colors, path, view, title):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.collections import PolyCollection

    views = {
        "top": (np.array([-1, 0, 0]), np.array([0, 0, 1]), np.array([0, 1, 0])),    # look down -y, +x on the left
        "iso": None,
        "right": (np.array([0, 0, -1]), np.array([0, 1, 0]), np.array([1, 0, 0])),  # from +x, right = up x towards-viewer
    }
    if view == "iso":
        d = np.array([0.55, 0.65, -0.52]); d /= np.linalg.norm(d)
        up0 = np.array([0, 0, 1.0])
        r = np.cross(up0, d); r /= np.linalg.norm(r); up = np.cross(d, r)
        ax_r, ax_u, ax_d = r, up, d
    else:
        ax_r, ax_u, ax_d = views[view]
    light = ax_d * 0.6 + ax_u * 0.5 + ax_r * 0.3
    light /= np.linalg.norm(light)
    polys, cols, depth = [], [], []
    for shape, rgb, alpha in shapes_colors:
        t = mesh_triangles(shape)
        if not len(t):
            continue
        n = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
        n /= np.linalg.norm(n, axis=1, keepdims=True) + 1e-12
        shade = 0.35 + 0.65 * np.abs(n @ light)
        polys.append(np.stack([t @ ax_r, t @ ax_u], axis=-1))
        c = np.clip(np.outer(shade, rgb), 0, 1)
        cols.append(np.c_[c, np.full(len(c), alpha)])
        depth.append((t @ ax_d).mean(1))
    P, C, D = np.concatenate(polys), np.concatenate(cols), np.concatenate(depth)
    o = np.argsort(D)
    fig, ax = plt.subplots(figsize=(11, 10), dpi=100)
    ax.add_collection(PolyCollection(P[o], facecolors=C[o], edgecolors="none"))
    ax.autoscale()
    ax.set_aspect("equal")
    ax.set_title(title)
    ax.axis("off")
    fig.savefig(path, bbox_inches="tight")
    plt.close(fig)


# ----------------------------------------------------------------------------------------------
def main():
    os.makedirs(OUT, exist_ok=True)
    os.makedirs(STL_OUT, exist_ok=True)
    bottom, cover, others = load_sources()
    print("Stretching + modifying bottom...")
    new_bottom = modify_bottom(bottom)
    print("Stretching + modifying cover...")
    new_cover = modify_cover(cover)
    print("Placing upstream components + building board envelope...")
    comps = place_others(others)
    env = make_envelope()

    targets = {"bottom (new)": new_bottom, "cover (new)": new_cover}
    for i, s in enumerate(comps):
        x0, y0, z0, x1, y1, z1 = bbox(s)
        targets[f"component#{i} x[{x0:.0f},{x1:.0f}] y[{y0:.0f},{y1:.0f}] z[{z0:.0f},{z1:.0f}]"] = s
    print(f"Checking {len(env)} envelope blocks against {len(targets)} parts...")
    clashes = check(env, targets)
    ts24 = ts24_parts()
    board_targets = {f"board: {name} #{i}": piece for name, shape in env.items()
                     for i, piece in enumerate(solids(shape))}
    print(f"Checking {len(ts24)} TS24 parts against the board and the enclosure...")
    clashes += check(ts24, {**targets, **board_targets})

    write_stl(new_bottom, os.path.join(STL_OUT, "bottom.stl"))
    write_stl(new_cover, os.path.join(STL_OUT, "cover.stl"))
    write_stl(gear_in_plate_axes(make_gear(others[0])), os.path.join(STL_OUT, "spur_gear.stl"))
    env_all = compound(list(env.values()))
    write_stl(env_all, os.path.join(OUT, "dlc32v21_envelope.stl"), 0.2)

    grey, blue, green, orange = (0.85, 0.85, 0.85), (0.45, 0.6, 0.95), (0.3, 0.75, 0.35), (0.95, 0.6, 0.25)
    comp_all = compound(comps)
    render([(new_bottom, grey, 1), (env_all, green, 1), (comp_all, orange, 1)],
           os.path.join(OUT, "preview_top_no_cover.png"), "top", "Bottom + DLC32 V2.1 envelope (green) + components (orange), top view")
    render([(new_bottom, grey, 1), (env_all, green, 1), (comp_all, orange, 1)],
           os.path.join(OUT, "preview_iso_no_cover.png"), "iso", "Bottom + DLC32 V2.1 envelope, iso")
    ts24_all = compound(list(ts24.values()))
    write_stl(ts24_all, os.path.join(OUT, "ts24_envelope.stl"), 0.2)
    render([(new_bottom, grey, 1), (new_cover, blue, 0.55), (env_all, green, 1), (ts24_all, orange, 1)],
           os.path.join(OUT, "preview_iso_with_cover.png"), "iso", "With cover (translucent) and TS24 (orange)")
    render([(new_cover, blue, 1)], os.path.join(OUT, "preview_cover_top.png"), "top",
           "Cover from outside: TS24 opening and screw holes")
    render([(new_cover, blue, 0.35), (env_all, green, 1), (ts24_all, orange, 1)],
           os.path.join(OUT, "preview_right_side_ts24.png"), "right", "Right side: TS24 (orange) above the board")
    render([(new_cover, blue, 1), (new_bottom, grey, 1)],
           os.path.join(OUT, "preview_right_side.png"), "right", "Right side: DC/USB opening")

    eb = bbox(new_bottom); cb = bbox(new_cover)
    lines = [
        "MKS DLC32 V2.1 enclosure report",
        f"stretch: +{STRETCH_DZ} mm at z={STRETCH_Z0}",
        f"bottom bbox size: {eb[3]-eb[0]:.1f} x {eb[4]-eb[1]:.1f} x {eb[5]-eb[2]:.1f} mm, volume {volume(new_bottom)/1000:.1f} cm3 (upstream {volume(bottom)/1000:.1f})",
        f"cover  bbox size: {cb[3]-cb[0]:.1f} x {cb[4]-cb[1]:.1f} x {cb[5]-cb[2]:.1f} mm, volume {volume(new_cover)/1000:.1f} cm3 (upstream {volume(cover)/1000:.1f})",
        f"board holes (x,z): {[(round(x,1), round(z,1)) for x, z in board_holes()]}",
        f"drivers in sockets: {', '.join(USED_SOCKETS)}",
        f"TS24 ({TS24_LAYOUT}): x[{TS24_X0:.1f},{TS24_X0 + TS24_W:.1f}] z[{TS24_Z0:.1f},{TS24_Z0 + TS24_H:.1f}], "
        f"PCB back {TS24_SPACER} mm above the cover (M3 male-female standoffs)",
        f"clearance required: {CLEARANCE_MIN} mm",
        "",
    ]
    if clashes:
        lines.append(f"FAIL: {len(clashes)} clash(es)")
        for c in clashes:
            lines.append(f"  {c.env:38s} vs {c.other:55s} overlap={c.overlap_mm3:8.2f} mm3 "
                         f"gap={c.gap_mm:.2f} mm  {c.where}")
    else:
        lines.append("PASS: no interference, all clearances >= %.1f mm" % CLEARANCE_MIN)
    report = "\n".join(lines)
    with open(os.path.join(OUT, "report.txt"), "w", encoding="utf-8") as f:
        f.write(report + "\n")
    print(report)
    return 1 if clashes else 0


if __name__ == "__main__":
    sys.exit(main())
