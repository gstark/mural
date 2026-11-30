# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = [
#   "cadquery-ocp==7.7.2",
#   "numpy<2",
#   "matplotlib",
# ]
# ///
"""Generate Mural enclosure parts for the Makerbase MKS DLC32 V2.1 controller.

Based on the DLC32 V2.1 generator by michalrobertgora (github.com/michalrobertgora/mural, branch
dlc32-max). It reads the printed parts straight from the upstream STEP (exact B-rep), then:
  * Starts the bottom from bottom_base.stl. That file is the bottom of upstream branch mks-dlc32
    (Nik Ivanov, e5c6674, from "STLs/white parts.3mf"), in the STEP frame. That bottom has a bay 18 mm wider than
    "Mural v2.step", is 1.8 mm shorter at the top, and has standoffs for the DLC32 turned 90 degrees.
    The mesh is sewn into a solid, so the same B-rep operations apply to it.
  * Builds a cover for that bottom from the STEP cover: 9 mm wider on each side (COVER_WIDEN_*),
    1.8 mm shorter at the top (COVER_SHORTEN_*), and its lower screw tubes moved to the bottom's new
    corner screws (CORNER_SCREWS). The upstream branch has no cover for this bottom.
  * Cuts a top-wall notch for the DC barrel plug and USB (POWER_USB_OPENING_*).
  * Moves the upstream OLED window and screen-holder bosses down (+z, OLED_SHIFT_Z) to just above
    the PD pocket; the OLED connects to the board's I2C header J2.
  * Makes the PD adapter: a frame that holds a PDC004-PD board in the cover's pocket for the old PD
    trigger, under the upstream PD clamp (PD_*).
  * Opens the pen guide bore and slot (PEN_GUIDE_GROW) and cuts 1.6 mm servo pilot holes
    (SERVO_POSTS). These sizes were tested in PETG HF with a servo rig for the upstream gear and
    rack (2026-11-22/23). That rig is no longer in the repository.
  * Adds the horn-lift pen mechanism from pen_lift.py: a new pen holder (output/stl/pen_holder.stl), and a
    cone seat and a switch mount in the bottom. The stock servo horn drives the holder, so the
    build has no spur gear and no spring.
  * Makes the base BASE_STRETCH longer between the board and the servo, so the servo and its cable
    have room below the motor connectors of the board. The bottom and the cover are split at one
    plane and the gap is filled with their cross-section. The board bay and everything in it move
    up by the same amount; the servo, the pen and the motors stay where they are.
  * Moves both motors MOTOR_DROP toward the wall, so the belts leave the bot 28 mm from the plate:
    the belt guides are under the carrier plates, and the bottom part has belt slots. The reason is
    the stiffness of the belt over its edge (README.md, "Motors closer to the wall").
  * Builds the board envelope from Makerbase's V2.1 STEP model, adds the stepstick drivers,
    heatsinks and plug keep-outs, and checks it for interference against the new parts and every
    other upstream component (servo, PD board, ...).
  * Exports STLs, 2 pictures of the pen mechanism and a text report into output/stl/ (parts to print), images/ (the pictures of the README) and check/ (the report).

Run:  uv run variants/mks-dlc32-v2.1/enclosure.py   (the first run downloads the board STEP and parses the 40 MB
                                 upstream STEP, about 2 min; both are cached in .cache)

Coordinates (upstream STEP frame): x = across the bot (pen centre at x=45), y = height away from
the wall (bottom plate top at y=-3), z = vertical on the wall (+z = down, away from the belt pins: the top rim is at z -134).

Board placement, as on the upstream mks-dlc32 bottom: the board lies flat, 90 mm side along x
(across the bot), 70 mm side along z, parts facing away from the wall. The DC/USB/SD edge faces the
top wall, the motor-connector edge faces the motors, and the ESP32/EXP end is at x = 90. This is the
only non-mirrored placement of the board on that bottom with the DC/USB edge at a wall. Drivers go in
the X and Z sockets, as upstream. The face of the DC jack is 1.6 mm from the top wall's inner face,
so the barrel plug sticks out through the notch, as it did through the side wall of the stretched
cover.

Board STEP frame (Makerbase "MKS DLC32 V2.1_001 3D.step"): PCB at xs -90..0, ys 0..70, zs 0..1.6.
ys=70 is the motor-connector edge, xs=0 is the ESP32/EXP end. Mapping into the Mural frame:
  x = BOARD_X0 + 90 + xs,  y = BOSS_TOP_Y + zs,  z = BOARD_Z0 + 70 - ys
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
from OCP.BRepBuilderAPI import (BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakePolygon, BRepBuilderAPI_MakeSolid,
                                BRepBuilderAPI_Sewing, BRepBuilderAPI_Transform)
from OCP.BRepCheck import BRepCheck_Analyzer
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
from OCP.StlAPI import StlAPI_Reader, StlAPI_Writer
from OCP.STEPControl import STEPControl_Reader
from OCP.TopAbs import TopAbs_FACE, TopAbs_SHELL, TopAbs_SOLID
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
STL_OUT = os.path.join(HERE, "output", "stl")   # parts to print
IMAGES = os.path.join(HERE, "images")    # the pictures that README.md shows
OUT = os.path.join(HERE, "check")        # the report and the envelope model. Not committed
BOARD_STEP_URL = ("https://raw.githubusercontent.com/makerbase-mks/MKS-DLC32/HEAD/MKS-DLC32-main/"
                  "hardware/MKS%20DLC32%20V2.1_001/MKS%20DLC32%20V2.1_001%203D.step")

# ----------------------------------------------------------------------------------------------
# Parameters (all mm). Change here, re-run.
# ----------------------------------------------------------------------------------------------
BOTTOM_BASE_STL = os.path.join(HERE, "bottom_base.stl")   # the mks-dlc32 bottom of upstream: our bottom starts from it

BOARD_L, BOARD_W, BOARD_T = 90.0, 70.0, 1.6    # MKS DLC32 V2.1: 90 x 70, holes 82 x 62
HOLE_INSET = 4.0
BOARD_X0 = 0.0         # ESP32 end at x 90; standoffs of the mks-dlc32 bottom at x 4 and 86
BOARD_Z0 = -65.5       # motor-connector edge; standoffs at z -61.5 and 0.5
PLATE_TOP_Y = -3.0     # bottom plate top surface
# The standoffs of the mks-dlc32 bottom end at y 0. That left 3 mm under the board, and the wires
# under it were pinched. A cylinder of BOSS_D on each standoff now goes from the plate up to
# BOSS_TOP_Y, and a groove in the plate (CABLE_CHANNEL) runs under the board.
BOSS_TOP_Y = 3.0       # top of the board standoffs; PCB underside sits here
BOSS_D = 8.0           # board standoff diameter (keeps the through-hole blanket clear of it)
# The groove on the centre line of the board, from 5 mm past its motor edge to the inner face of the
# top wall: width, depth (it leaves a floor of 1 mm), and its z range after BASE_STRETCH.
CABLE_CHANNEL = (10.0, 2.0, -60.5, 17.7)

# Cover for the mks-dlc32 bottom. Measured on that bottom (STEP frame): bay x -11..101 (the STEP
# bottom: -2..92), top end z 10.69 (12.49). The cover's section is constant from x 12 to 18, from
# x 72 to 78 and from z -27 to -23, so it is widened and shortened there.
COVER_WIDEN_X = (15.0, 75.0)        # planes; the part outside each moves out by COVER_WIDEN_D
COVER_WIDEN_D = 9.0
COVER_SHORTEN_Z0 = -25.0            # the slab z0..z0+DZ is removed, the part above moves down
COVER_SHORTEN_DZ = 1.8
# Corner screws of the mks-dlc32 bottom (heat-set inserts in 4 mm radius pads up to y 0). The
# cover's screw tubes stand on them: 5 mm outer radius, 6 mm bore for the head from y 7 up, a floor
# with a 3.6 mm hole from y 0.25. The lower pair moves 6.2 mm up from where the widening puts it.
CORNER_SCREWS = [(-4.4, -64.3), (94.4, -64.3), (-4.4, 4.1), (94.4, 4.1)]
COVER_TUBE_R, COVER_TUBE_Y = 5.0, (0.25, 27.3)   # tube below the cover plate (inner face y 27.3)
# The end of a tube is at y 0. A cut that started at y 0.15 left a skin 0.15 mm thick and thin walls
# where the lower tubes were, and the base stretch made them 10 mm longer.
COVER_TUBE_END_Y = 0.0
# The old tube is taken out with a cylinder 0.1 mm larger than the tube. Its axis is 0.018 mm from the
# screw position (see COVER_HEAD_HOLE_R), so a cut of 5.0 left a crescent of the tube wall up to
# 0.036 mm thick, a sheet from y 0 to the plate. The tube that moves is taken at 5.0: at 5.1 its new
# place goes 0.1 mm below BASE_STRETCH_Z, and the stretch makes that a sheet 10 mm long.
COVER_TUBE_CUT_R = COVER_TUBE_R + 0.1
# The hole for the screw head in the plate above a moved tube. The bore of the tube is 3.0, and its
# axis in the STEP is 0.018 mm from the screw position that the move uses. A hole of 3.0 left a
# crescent of face 0.004 mm wide between the 2 circles. That face got no triangles, so the STL had
# 24 open edges. With 3.1 the hole is clear of the bore.
COVER_HEAD_HOLE_R = 3.1
COVER_PLATE_Y = (27.3, 30.3)
PCB_CLEARANCE = 0.5                 # cover material is cleared around the PCB up to 0.5 above it
# The STEP cover has a window in its left wall (x -2..1, z -64..-30, up to y 10) for the old
# controller's ports; the STEP bottom filled it with a port block. The mks-dlc32 bottom has no block,
# so the wall's section just above the window is extruded down over it. Values before the widening.
COVER_WINDOW = (-2.5, 1.5, -64.5, -30.0, 10.0)   # x0, x1, z0, z1 (section plane), y top
# Above that window, the STEP cover has a wedge on the inner face of the left wall: x -8 to 0.8 after
# the widening, from y 9.94 up to y 18. It holds nothing here, so it is cut away: x0, x1, y0, y1, z0, z1.
COVER_LEDGE = (-8.0, 1.5, 9.0, 20.0, -63.7, -29.9)
# Notch in the top wall at the board's DC/USB edge. The PD trigger's barrel lead leaves the case
# through it and plugs into the DC jack from outside. The notch is open at the wall's lower edge.
TOP_WALL_Z = (7.2, 11.2)            # cut range through the top wall (inner face z 7.7, outer 10.7)
POWER_USB_OPENING_XS = (-77.0, -46.0)   # board STEP xs: DC jack (-75..-64.6) + USB (-60.5..-47.9) + margin
POWER_USB_OPENING_TOP = 20.0        # y of the notch top (connectors reach y 15.7; PD clamp from y 29.4)
# The taller heatsinks of the TMC2209 drivers did not fit under the cover plate. The cover is split
# at y COVER_RAISE_Y, and the part above it moves up by COVER_RAISE. The gap is filled with the cover's
# section, as for the base stretch. The plane is above the head seats of the screw tubes (y 8.2), so
# the cover screws keep their length, and the cover has no step between y 9.94 and 12.94. The plate,
# the PD trigger, its clamp and the OLED move up with it. The other cover values are before this raise.
COVER_RAISE_Y = 11.5
COVER_RAISE = 10.0
# Motor-wire exit notches at the motor-facing (-z) edge of the cover plate (z -77.75).
# Upstream has two 6.0 x 1.5 mm notches at x -5.8873..0.1127 and 89.8873..95.8873 (after COVER_WIDEN_D).
# Double both dimensions to 12.0 x 3.0 mm, growing inward from the outer notch edges so they stay
# clear of the side-wall fillets and centre over the left/right stepper connectors (x 0.25 / 89.75).
MOTOR_WIRE_NOTCH_XS = [(-5.8873, 6.1127), (83.8873, 95.8873)]
MOTOR_WIRE_NOTCH_Z = (-77.75, -74.75)

# Move the OLED window, its 4 corner studs and its 2 screen-holder screw bosses down (+z) so the
# display sits just above the PD pocket rim (z -24.06 before BASE_STRETCH). The patch (x0, x1, z0, z1)
# is plain plate around those features; the new r = 4.1 mm lower M3 insert boss ends at z -25.20
# (1.14 mm clear of the rim). Values before COVER_RAISE and BASE_STRETCH.
OLED_PATCH = (24.0, 68.5, -65.5, -38.0)
OLED_SHIFT_Z = 12.0

# M3 heat-set inserts in the cover: 2 on the PD clamp bosses and 2 on the OLED screen-holder bosses.
# Each boss face sits at COVER_INSERT_FACE_Y (3.0 mm below COVER_PLATE_Y[0] = 27.3), giving 6.0 mm
# to the cover outer face (30.3), the same as the bottom's corner pads: a CORNER_INSERT_DEPTH
# (4.8 mm) tapered pocket leaves 0.8 mm below the 4.0 mm insert and 1.2 mm (6 layers) of outer wall.
COVER_INSERT_FACE_Y = 24.3          # boss face (34.3 after COVER_RAISE; matches upstream PD clamp seat)
PD_CLAMP_SCREWS = [(31.3, 4.1873), (58.7, 4.1873)]   # upstream PD clamp M3 clearance holes
PD_CLAMP_BOSS_PAD = 1.0             # extra wall on the free outer (-x/+x) and -z sides of each PD boss
# Old upstream OLED bosses & blind holes (before OLED_SHIFT_Z) to remove/fill, and new symmetric M3
# insert boss centres (after OLED_SHIFT_Z = 12.0): r = 4.1 mm gives 1.7 mm walls (4 perimeters),
# 0.4 mm clear of the OLED PCB (z -45.9..-33.8 pre-stretch) and 1.14 mm clear of the PD pocket rim.
OLED_OLD_BOSS_X = (43.8, 51.5)
OLED_OLD_BOSS_ZS = [(-65.0, -58.3), (-45.4, -38.7)]
OLED_OLD_HOLE_XZ = [(47.65, -61.125), (47.65, -42.6642)]
OLED_SCREWS = [(47.65, -50.4), (47.65, -29.3)]       # after OLED_SHIFT_Z, before BASE_STRETCH
OLED_INSERT_BOSS_R = 4.1
SCREEN_HOLDER_X = (38.78, 56.52)    # same width as upstream screen holder
SCREEN_HOLDER_THICK = 3.0           # y 31.3..34.3 after COVER_RAISE; M3 x 6 engages 3 mm of the 4 mm insert
SCREEN_HOLDER_PCB_Y = 34.73         # back of the OLED PCB after COVER_RAISE (clamp pads rise 0.43 mm)
SCREEN_HOLDER_HOLE_R = 1.75         # 3.5 mm M3 clearance hole, as upstream

# Vents in the cover plate for the 2 driver heatsinks, which have no fan. On the wall +z is down, so
# air comes in at the lower slots (flanking the PD pocket symmetrically), goes up past the heatsinks
# and out at the upper slots (centred on each heatsink). Each group is VENT_SLOTS slots across x. The
# plate prints on the bed, so the slots need no supports. Values after BASE_STRETCH. The ranges are
# plain plate: no rib, tube or pocket touches them on either face (checked in add_cover_vents).
VENT_SLOT = (14.0, 2.0)             # length along x, width along z
VENT_PITCH = 4.0                    # along z
VENT_SLOTS = 3
VENT_INLET_X = (16.2, 73.8)         # symmetric across cover centre x 45, flanking the PD pocket (x 32.8..57.2)
VENT_INLET_Z = -6.0                 # centre of the lower groups beside the PD pocket (slots z -11..-1)
VENT_OUTLET_Z = -64.0               # centre of the upper groups above the heatsinks (heatsink centres z -36.9)

# The PD adapter: a frame that holds a PDC004-PD board (the smaller PD trigger that replaces the
# purple Usb-Pwr board) in the pocket that the cover has for the old 20 x 30.35 mm board. The new PCB
# is 1.61 mm thick, as the old one, and its socket also sits on top of the PCB. So the socket is at
# its old height, in the opening of the top wall, and the upstream PD clamp presses on it. The frame
# only fills the pocket around the PCB. The front edge of the PCB lies on the inner face of the top
# wall and takes the pull of a USB plug. The end of the slot takes the push. The wires lie in a
# channel behind the PCB, with 2 slots for a cable tie. Values before BASE_STRETCH.
PD_POCKET_X = (34.8, 55.2)
PD_POCKET_Z = (-20.26 - COVER_SHORTEN_DZ, 10.49 - COVER_SHORTEN_DZ)   # far end, inner face of the top wall
PD_PLATE_Y = 27.3                   # inner face of the cover plate: the back of the PCB lies on it
PD_CLAMP_Y = 22.5                   # face of the middle step of the PD clamp, on the socket
# The PCB: width, length, thickness. Width and thickness: caliper. Length: 20.0 mm overall with the socket (caliper),
# and the socket stands 1.1 mm past the PCB edge (from a photo, about 0.15 mm exact).
PD_PCB = (10.66, 18.9, 1.61)
PD_PCB_FIT = 0.15                   # room around the PCB, each side
PD_FRAME_FIT = 0.15                 # room between the frame and the pocket, each side
PD_FRAME_H = 4.5                    # 0.3 mm below the clamp, so the clamp keeps the frame in the pocket (the rim is 1.5 mm high)
PD_FOOT = 0.3                       # the first 0.3 mm of the outline is 0.3 mm smaller, for the first layer
PD_WIRE_CHANNEL = (8.0, 2.0)        # width, and the height of its floor above the cover plate (PCB and solder)
PD_TIE = (1.8, 3.2, 1.4, 1.2)       # cable tie slots: size across and along the wires, depth of the groove under the frame, wall to the channel

# M3 tapered heat-set inserts, measured: 5.0 mm at the wide end, 4.2 at the narrow end, 4.0 long.
# The pocket has the same taper, INSERT_GRIP smaller on the diameter, so the cold insert goes in
# about 2 mm and stands upright before the iron pushes it home. This is hole D4 of
# experiments/insert_pocket_test, the best of the 16 holes of that test print (2026-11-26).
# The upstream hole is 4.2 mm with a 0.6 mm chamfer: the insert goes in 0.5 mm, rests on a cone
# and can lean.
INSERT_D_TOP, INSERT_D_BOTTOM, INSERT_L = 5.0, 4.2, 4.0
INSERT_GRIP = 0.2                   # pocket diameter less than the insert diameter
INSERT_DEPTH = 5.4                  # as the upstream hole: 1.4 mm below the insert, for displaced plastic
CORNER_INSERT_DEPTH = 4.8           # corner pads sit at y 0 over the wall face (y -6): leaves 1.2 mm (6 layers) and 0.8 mm below the insert
INSERT_CHAMFER = 0.3                # 45 degree lead-in at the opening
# The insert holes of the upstream bottom, before the base stretch. insert_holes() fills each and cuts it again.
UPSTREAM_INSERT_R = 2.7             # the mouth of the upstream hole, with its chamfer
CARRIER_SCREWS = [(-24.607, -82.146), (28.107, -125.860), (28.400, -92.853), (45.000, -86.853),
                  (61.600, -92.853), (61.893, -125.860), (114.607, -82.146)]   # (x, z), measured on the mesh
CARRIER_SCREW_HOLE = (27.3, 6.0)    # y of the mouth (the underside of the carrier plate) and depth of the upstream hole
PLATE_INSERT_HOLE = (0.0, 5.4)      # the same for the cover corner screws and the board standoffs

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

# Servo mount: the upstream MG90S ears took two tiny horizontal 2 mm self-tapping screws into the
# ear posts along z (parallel to the print layers, cramped next to the pen tower). Instead, the old
# horizontal pilot holes are filled solid so both posts act as front ear stops at EAR_FACE_Z, the
# servo bed at y 3.4 is extended under the full servo body, and two vertical M3 heat-set insert
# bosses straddle the servo outside its mounting ears (so the servo still slides straight forward
# under the carrier-screw shelf). A removable top-down clamp (servo_clamp.stl) bolts straight down
# with 2 vertical M3 x 6, M3 x 8, or M3 x 9 screws, capturing both sides of the body and trapping
# the right mounting ear against its front stop.
EAR_FACE_Z = -90.1                  # front face of both posts: the servo ears rest here
OLD_HOLE_R = 0.5
# (x, y, old hole bottom z) to fill solid
SERVO_POSTS = [
    (53.4, 9.5, -96.1),             # left post, next to the pen guide bore
    (81.1, 9.5, -95.9),             # right post
]
SERVO_BED_Y = 3.4                   # matches the upstream raised servo platform (z -95.9..-80.9)
SERVO_BED_X = (55.0, 79.5)          # extended flat support under the full MG90S body
SERVO_BED_Z = (-81.5, -69.5)        # stops cleanly below BASE_STRETCH_Z (-69.3)
SERVO_CLAMP_SCREWS = [(46.5, -78.0), (88.0, -78.0)]   # symmetric about servo x 67.26, clear of the 32.5 mm ear span
SERVO_BOSS_R = 4.1                  # 8.2 mm OD -> 1.70 mm wall (4 perimeters) at the 4.8 mm insert mouth
SERVO_BOSS_TOP_Y = 15.0             # 0.60 mm below nominal MG90S top (15.60) so tightening always clamps down on the servo
SERVO_INSERT_DEPTH = 7.5            # 4.0 mm insert + 3.5 mm spare depth: accepts M3 x 6, M3 x 8, M3 x 9, or M3 x 10
SERVO_PLINTH_Z = (-81.5, -74.5)     # monolithically ties both insert boss bases to the y 3.4 servo bed
SERVO_CLAMP_Y0 = 15.62              # 0.02 mm nominal clearance to STEP servo top (15.60); pulls flat when tightened
SERVO_CLAMP_Y1 = 18.62              # 3.0 mm bridge; M3 socket head ends at y ~21.6 (5.7 mm below right carrier plate)
SERVO_CLAMP_BRIDGE_Z = (-82.0, -74.0)
SERVO_CLAMP_CHEEK_Y0 = 6.0          # locating cheeks reach 9.6 mm down the servo sides, 2.6 mm above the bed
SERVO_CLAMP_LEFT_X = (52.80, 55.65) # 0.24 mm clear of STEP servo body (x 55.89)
SERVO_CLAMP_RIGHT_X = (78.85, 81.70)   # 0.21 mm clear of STEP servo body (x 78.64)
SERVO_CLAMP_RIGHT_Z1 = -75.0        # stops 0.58 mm before the STEP wire grommet (-74.43) and clear of the real wire exit
SERVO_CLAMP_TAB_X = (78.85, 83.50)  # right ear-lock tab drops behind the right ear (x 79.0..83.5, z -90.1..-87.35)
SERVO_CLAMP_TAB_Z0 = -87.15         # 0.20 mm behind STEP ear (-87.35), 0.35 mm behind measured 2.6 mm ear (-87.5)
SERVO_CLAMP_HOLE_R = 1.75           # 3.5 mm M3 clearance holes

SERVO_AXIS_XY = (72.641, 9.5)       # the servo shaft, along z

# Motors closer to the wall. The belt is stiff edgewise and the wall hooks hold it at the wall, so a
# belt that leaves the bot far from the wall turns the bot: with the belt 41 mm from the wall, the
# bottom edge hangs 8 to 11 mm off the wall (measured 2026-11-23, reproduced in experiments/hang_sim).
# The simulation gives a flat bot with the belt 25 to 28 mm from the wall. So the motors, with
# their pulleys, come MOTOR_DROP toward the wall: the belt centre goes from y 35 to y 22, which is
# 28 mm from the wall face (y -6). One mm more would put the belt 0.5 mm above the pen switch.
#   * The carrier plate stays where it is, because the pen mechanism is under the right carrier.
#     The motor posts get shorter, and the pulley hangs through the opening that the plate has.
#   * The belt now runs under the carrier plate, so the upstream belt tunnel and exit wall on top of
#     the plate are removed, and the bottom part gets one slot for each belt strand: through the
#     top rim for the strand on the inner side of the pulley, and through the side wall for the
#     strand that leaves below the pulley. The slot height also cuts 0.5 mm off the top of the
#     switch mount wall, where the first strand passes over it.
#   * The homing bolt ears on both sides of the bottom part come down by the same amount, so the
#     belt loop meets its homing bolt at the same place as before.
# Values are for the right motor in STEP axes; the left side is the mirror about x = CARRIER_MIRROR_X.
CARRIER_MIRROR_X = 45.0
MOTOR_DROP = 13.0
BELT_CENTRE_Y0 = 35.0               # upstream belt centre: measured 41 mm from the wall face
MOTOR_XZ = (89.75, -104.0)          # right motor axis
CARRIER_PLATE_TOP_Y = 30.3
MOTOR_BOLTS = [(74.25, -88.5), (105.25, -88.5), (74.25, -119.5)]   # (x, z); the carrier has no hole for the fourth motor bolt
MOTOR_SEAT_Y = 49.3                 # upstream: the motor face rests on 3 posts here
# The motor lies with its face on the carrier plate. The plate is CARRIER_PLATE_EXTRA thicker than
# upstream on the motor side, and it has a pocket for the round boss around the motor shaft (22 mm
# wide and 2 mm high on the 17HE08-1004S). The pocket also centres the motor, so the distance from
# the pulley to the idler bearings does not depend on the play of the motor bolts.
# The first carriers held the motor on 3 loose rings of 6 mm. A motor that was fitted with no rings
# lay with its boss on the plate, and the 3 motor bolts bent the plate toward the motor face. The
# idler bearings stand on that plate (2026-11-27).
# The STEP has 3.0 mm between the boss and the pulley, set with the upstream pulley spacer. With a
# plate that is 3.0 mm thicker, the motor is 3.0 mm lower than in the STEP, and a pulley that is
# pushed fully down on the shaft, to the boss, is where the STEP has it (PULLEY_Y).
# A pulley that touches the boss rubs on the motor, so on the print it must stand just off the
# boss. The test run of 2026-11-27 that worked had 1.0 mm, and less than 1.3 mm is sufficient (the
# shoe is 1.2 mm from the hub of the pulley). The belt is 6 mm on 7 mm of
# teeth, and the model keeps the pulley on the boss. A plate of 9 mm for a pulley 3 mm from the boss
# was built on that day and not printed.
CARRIER_PLATE_EXTRA = 3.0
CARRIER_SCREW_SEAT_Y = 28.3         # the heads of the 3 carrier screws lie on seats at this level, in holes of 6 mm (STEP)
MOTOR_BOSS = (11.0, 2.0)            # radius and height
BOSS_POCKET = (11.15, 2.6)          # radius and depth: 0.15 mm around the boss and 0.6 mm below it (the drawing has no tolerance for the height)
MOTOR_BOLT_HEAD = (3.3, 1.0)        # recess for the head of a motor bolt, on the guide side: an M3 x 8 bolt then has 3.0 mm in the motor (thread depth 3.0 mm or more)
# The carrier prints with the top of its plate on the bed. So the floor of the boss pocket and the
# 3 screw head seats are ceilings in the print: the walls around each hole would start in the air.
# Each ceiling starts in steps of one layer instead, so every line is a straight bridge with both
# ends on plastic. For the boss pocket, the slot runs along z, then an extra step closes the thin
# side of the pocket wall, then a square, then an octagon, and the round pulley hole starts on the
# octagon. For each screw head seat, a slot and a square precede the round hole. Each half-width is
# slightly larger than the hole radius (7.5 and 1.7 mm), so no face is tangent to the hole.
PRINT_LAYER = 0.2
BOSS_BRIDGE_HALF = 7.7
CARRIER_SCREW_BRIDGE_HALF = 1.8
BELT_PITCH_R = 5.09                 # GT2 16 tooth pulley: 32 mm pitch circumference (the firmware has 10.15 mm diameter)
BELT_Y = (BELT_CENTRE_Y0 - MOTOR_DROP - 3.0, BELT_CENTRE_Y0 - MOTOR_DROP + 3.0)   # the 6 mm belt after the drop
BELT_T = 1.5
BELT_SLOT_W = 3.1                   # as the gap of the upstream belt tunnel
BELT_SLOT_Y = (BELT_Y[0] - 1.5, BELT_Y[1] + 1.5)
TOP_RIM_Z = (-134.0, -126.5)        # cut range through the top rim (wall z -133.25..-127.0 at the slot)
SIDE_WALL_X = (118.5, 122.5)        # cut range through the right side wall (x 119.0..122.0)
HOMING_EAR = (122.0, 131.0, -119.0, -99.0)   # x0, x1, z0, z1: the upstream homing bolt ear outside the right side wall
# The homing stop is an M3 thumb screw in a heat-set insert. The belt loop goes over the head of the
# screw (11.1 mm, measured). The upstream ear has an M3 hole 3.8 mm from the side wall, so the head
# does not fit there. New ears replace the upstream ears:
#   * The screw is 8.5 mm from the wall: the 15 mm ring of the belt loop, with 0.5 mm of play on the
#     head, has 0.5 mm to the wall. z is the z of the upstream hole.
#   * The pad is at the height of the belt, as the lowered upstream ear was: its top is MOTOR_DROP
#     below the upstream top (30.3). It is 5 mm thick at its outer end and stands on a 45 degree
#     rib, so the bottom part prints with no supports.
#   * The ear starts 1 mm inside the side wall. The wall is rounded at its top end: its face is up
#     to 0.26 mm inside x 122 there. An ear that starts at x 122 touches the wall only along a line
#     in that area, and the STL then has non-manifold edges (the lowered upstream ear had 10).
HOMING_STOP_XZ = (130.5, -108.87)   # axis of the thumb screw
HOMING_EAR_TOP_Y = 30.3 - MOTOR_DROP
HOMING_EAR_Z = (-113.1, -103.2)     # as the upstream ear
HOMING_EAR_X1 = 135.0               # outer end: 4.5 mm from the screw axis (the mouth of the pocket has r 2.67)
HOMING_EAR_T = 5.0
HOMING_EAR_ROOT = 1.0
HOMING_EAR_CORNER_R = 2.0
HOMING_EAR_CHAMFER = 1.0
HOMING_SCREW_HOLE_R = 1.7           # below the insert
TOP_RIM_FACE_Z = -133.25            # outer face of the top rim at the slot
SIDE_WALL_FACE_X = 122.0            # outer face of the right side wall at the slot
SLOT_MOUTH_R = 2.0                  # the belt bends over this radius where it leaves a slot

# Belt guides under the carrier plate. The upstream carrier has them on top of its plate, where the
# belt was: a wall on the inner side of the strand to the wall hook, a curved wall around the
# pulley, an idler bearing that presses the back of the belt on the pulley where the slack strand
# leaves, and a closed tunnel for the slack strand. The belt has only a quarter turn on the pulley
# and the slack strand has no tension, so these parts keep the belt on the teeth, and they lead
# the end of a new belt around the pulley. The shapes and positions are those of the upstream
# carrier (STEP, section at the belt). Added here: the strand to the hook runs in a closed channel
# too, with a thin outer wall beside the jog of the top rim, a fin from there to the pulley, and a
# floor.
GUIDE_Y0 = 17.5                     # lower end of the walls: 0.5 mm above the pen switch (pen_lift.SW_Y)
GUIDE_WALL_T = 2.0
# The guides go through the 3 mm plate. With 0.1 mm into the plate, the curved wall left a strip of
# face 0.1 mm high on the wall of the pulley hole, which has the same radius. That strip got no
# triangles, so the STL had open and non-manifold edges there.
GUIDE_INTO_PLATE = 3.0
PULLEY_WALL_R = 7.5                 # inner radius of the curved wall: the pulley hole of the plate (flange 6.5)
INNER_WALL_Z0 = -129.7              # the inner wall starts 0.5 mm from the top rim
HOOK_OUTER_FACE = 1.3               # pitch line of the strand to the outer wall. The tooth tips are at 1.0.
HOOK_OUTER_WALL = (0.85, -125.5)    # thickness (> 2 x 0.42 mm walls with detect_thin_wall 0, 0.52 mm to rim) and start
HOOK_FLOOR_T = 0.7                  # the lower flange of the pulley keeps the belt 0.1 mm above this floor
FIN_Z = (-116.0, -111.0)            # the fin: below the corner of the rim, up to the pulley
# The idler bearings (623ZZ, 10 x 4 mm) hold the back of the belt on the pulley. On a GT2 belt the
# back is 0.38 mm outside the pitch circle: the belt is 1.38 mm thick, its teeth are 0.75 mm high,
# and the pitch line is 0.25 mm above the tooth root. IDLER_BELT_GAP is the room between a bearing
# and the back of the belt. The upstream carrier has 0.38 mm. With that value the belt jumped teeth
# on the first wall drawing (2026-11-26, clicks in the video), and in a pull test it jumped at 2.6 N
# with the pulley held and the belt on the teeth. A belt must lift 0.75 mm to jump, so the true room
# was about twice the nominal one: the play of the motor on its bolts and of each bearing on its
# bolt adds to it. That carrier was also bent by its motor bolts (CARRIER_PLATE_EXTRA), which tilts
# the bearings away from the belt. Now the pocket for the boss centres the motor, so 0.2 mm here
# stays near 0.2 mm, a quarter of a tooth. A new belt feeds worse past a closer bearing (belt feed
# simulation: 4% of the cases jam at 0.38 mm, 20% at 0.1 mm), so the value is not smaller.
BELT_BACK = 0.38
IDLER_BELT_GAP = 0.2
IDLER_R = 5.0
IDLER_XZ = (MOTOR_XZ[0], MOTOR_XZ[1] + BELT_PITCH_R + BELT_BACK + IDLER_BELT_GAP + IDLER_R)
# A second bearing, where the strand to the hook meets the pulley. With one bearing, the belt was
# held in the teeth only at the slack end of its quarter turn: the walls leave the back of the belt
# 2 mm of room, and the teeth are 0.75 mm high. So a belt without tension came off the teeth at the
# hook end, and the pulley turned without it (left carrier, 2026-11-26). This bearing is at the same
# distance from the motor axis, IDLER2_TURN degrees into the quarter turn from the hook strand. At
# 0 degrees the head of its bolt is 0.4 mm inside the pen switch. At 10 degrees it is 1.5 mm away.
IDLER2_TURN = 10.0
IDLER_DIST = IDLER_XZ[1] - MOTOR_XZ[1]
IDLER2_XZ = (MOTOR_XZ[0] - IDLER_DIST * np.cos(np.radians(IDLER2_TURN)), MOTOR_XZ[1] + IDLER_DIST * np.sin(np.radians(IDLER2_TURN)))
IDLERS = (IDLER_XZ, IDLER2_XZ)
UPSTREAM_IDLER_HOLE = (MOTOR_XZ[0], MOTOR_XZ[1] + 10.85, 1.3)   # x, z, radius: the bolt of the upstream bearing
IDLER_Y = (sum(BELT_Y) / 2 - 2.0, sum(BELT_Y) / 2 + 2.0)   # centred on the belt
IDLER_BOSS_R = 3.5                  # as the boss of the insert test. Upstream: 3.0, and the M3 bolt cuts its own thread in a 2.6 mm hole.
IDLER_BOSS_CHAMFER = 0.3            # the flat face is 6.4 mm, so the boss cannot touch the shield or the outer ring of the bearing
PULLEY_FLANGE_R = 6.5               # flange and hub of the pulley (STEP)
BOSS_PULLEY_ROOM = 0.7              # a boss stays this far from the flange and the hub
IDLER_BOLT_R = 1.7                  # behind the insert. The hole ends 4 layers below the boss pocket (y 29.9). With a 0.5 mm washer the end of the M3 x 10 bolt is at y 29.5; without it, at y 30.0, 0.1 mm past the end
IDLER_GAP = 0.4                     # the walls stay this far from the bearing. With 0.8, the end of a new belt caught in the gap.
IDLER_BOLT_HEAD = (3.5, 3.5)        # radius and height of the bolt head with a washer, below the bearing
TUNNEL_X = (95.5, 118.4)            # from the pulley to 0.5 mm before the side wall
TUNNEL_FLOOR_X0 = 96.8              # floor starts outside the r 7.5 pulley cut so its mouth edge bridges straight across both walls
TUNNEL_FLOOR_Y = (16.5, 17.5)       # the floor closes the tunnel: 1.5 mm below the belt
# The shoe: a wall between the 2 bearings, and between the 2 flanges of the pulley, near the back of
# the belt. It turns the end of a new belt around the pulley, from one bearing to the other.
# The carrier of 2026-11-26 had only the curved wall there, at r 7.5: that is 2 mm from the back of
# the belt (r 5.47), and the bearings cut it down to a nub of 20 degrees. The end of a new belt left
# the first bearing on a straight line, met the nub at 42 degrees, and then stopped on the side of
# the second bearing (video of 2026-11-26). experiments/belt_feed_sim shows this, and it gave the
# radius. Closer to the belt, a belt end that rides on a bearing meets the edge of the shoe. Farther
# away, the belt end meets the next bearing too steeply. The flanges of the pulley have r 6.5, so
# the pulley goes in past the shoe.
SHOE_R = 6.6
# The pulley has its flange below y 18.3 and its hub above y 25.3, both with r 6.5: 0.1 mm inside the
# shoe. So a pulley that is not at its height on the shaft, or a print that is a little off, rubs on the
# shoe. With the shoe from 18.9 to 24.6 the pulley had 0.6 mm of room each way. Now it has 1.1 mm.
SHOE_Y = (19.4, 24.1)
# The tunnel mouth, on the teeth side of the slack strand. That wall ended at the curved wall radius
# (7.5), with a square corner 0.55 mm from the tooth tips of the strand and 6.6 mm from the place
# where the belt leaves the pulley. When the pulley fed a new belt from the top rim, the end missed
# the tunnel: it stopped on that corner, or it went on round the pulley into the gap behind the wall
# end (print of 2026-11-27). A straight belt end that points 5 degrees toward the pulley meets the corner.
#   * The lip: the shoe ring (SHOE_R) at the end of this wall too, between the flanges. It cannot
#     come nearer: the flange of the pulley (r 6.5) must pass it when the motor goes in. The back of
#     a belt on the teeth is at r 5.47, so the lip does not peel off a belt that stays on the teeth.
#   * The ramp: the wall face goes from the tip of the lip, TUNNEL_RAMP[0] from the motor axis, to
#     its normal place at TUNNEL_RAMP[1] degrees. A belt end that points up to 25 degrees that way meets
#     the ramp and slides into the tunnel. The wall is thicker there, away from the belt, so the tip
#     is TUNNEL_RAMP[2] thick. The floor of the tunnel stays under the ramp. With a ramp that went
#     straight up to the floor, the slicer put the first layer of the floor on lines of 20 mm in the
#     air along the tunnel (print path check). So the ramp leans back to the straight wall face at
#     45 degrees there: the lowest 1 mm of the belt has less ramp, at most 1 mm less at the tip.
TUNNEL_RAMP = (1.0, 15.0, 2.0, 13.0)   # z of the tip from the motor axis, angle, thickness at the tip, end of the thick wall (x from the axis)
# The post: the shoe and the piece of the curved wall behind it stand between the rooms of the 2
# bearings. That post is about 3 mm wide, 3 mm deep and 10 mm high, and it was brittle on the print
# (2026-11-27). So it has a rib behind it, on the line between the 2 bearings and away from the
# pulley: narrow between the bearings, as wide as POST_RIB allows behind them, and with a point
# before the head of the motor bolt, which is on the same line. A web near the plate that also
# joined the post to the 2 bosses made one solid of 3 guides, and the fuse with the plate of the
# left carrier then gave 2 solids. So there is no web.
POST_RIB = (8.0, 13.0, 17.5, 7.0)   # from the motor axis: start, end of the full width, point; and half the width
                                    # Above SHOE_Y[1] the shoe goes back to the curved wall at 45 degrees, so it prints without supports.
# The funnel: the tunnel wall at the back of the belt goes on toward the first bearing, with a wider
# mouth. Without it, a belt end that comes from the hook channel and curls away from the pulley
# went between the bearing and the end of that wall.
FUNNEL = (4.0, 1.0, 10.0)           # from the motor axis: the wall starts here, this much wider, and is at its normal place from here
# The pulley in the STEP, after the drop. On the printed Mural the pulley has this place when it is
# pushed fully down on the motor shaft, to the boss (CARRIER_PLATE_EXTRA). A level photo of
# 2026-11-27, with the motor near the plate, shows the 6 mm belt on the 7 mm of teeth.
PULLEY_Y = (17.3, 31.3)
# The guides hang under the plate, so the carrier prints with the top of its plate on the bed and
# needs no supports.

# Swappable channels (2026-11-29). The tunnel of the slack strand (IN: a new belt goes in there) and
# the channel of the strand to the hook (OUT) are 2 separate printed parts on each carrier. The
# carrier keeps its plate, the bosses of the 2 bearings, the shoe and its post. So a channel shape
# can change with a print of one small part. experiments/guide_test has more OUT shapes, with the
# design of the council of 2026-11-29: a tongue between the flanges of the pulley. Only a part that
# goes on after the pulley can reach inside the radius of the flanges.
#   * Each part lies with its flat face on the plate, on 2 round collars with a heat-set insert,
#     and has 2 M3 x 8 screws from the guide side. It has a round counterbore on its first collar
#     and a slot on the second, along the line between them, so it goes back to the same place.
#   * GUIDE_MOUNTS are (u, v) from the axis of the right motor: u along x and v along z. Each is
#     outside the pocket of the motor boss (r 11.15), so the plate is 6 mm thick there, and
#     GUIDE_PAD_R and the room of a bolt head (8.6 mm) or more from the motor bolts. In the bottom
#     part each pad is CLEARANCE_MIN or more from the blocks of the carrier screw posts and from
#     the walls. On the first test carrier the IN mount was at (23.9, 13.2), 0.5 mm inside a block.
#   * The second OUT mount is above the first one, between a post block and the rib behind the
#     post of the shoe. The rib cuts a corner off its pad, 0.6 mm from the counterbore. Below the
#     first one there is no place for it: at (-22.5, -20.8) the pad is 3.8 mm inside a post block,
#     and at (-24.0, -12.0), the mount of the parts printed on 2026-11-29, the pad is in the way
#     of the pen holder at pen up on the right side (5.8 mm3), with the motor bolt on its other side.
#   * A part adds only a roof of GUIDE_ROOF_T over its channel, where the plate was, and its pads.
#     The belt slots of the bottom part end at the height of the roof too (BELT_SLOT_Y).
CARRIER_PLATE_UNDER_Y = CARRIER_PLATE_TOP_Y - 3.0   # the face of the plate on the guide side
GUIDE_MOUNTS = {
    "in": [(23.4, 11.9), (14.0, -5.5)],             # one on each side of the tunnel
    "out": [(-14.5, -6.9), (-18.4, 7.0)],           # both on the back side of the hook channel: the plate ends on the teeth side
}
GUIDE_STRIPS = {                                    # pads from the mounts to the walls, as (u0, u1, v0, v1)
    "in": [(18.2, 28.6, 8.0, 11.9), (8.8, 19.2, -5.5, 2.0)],
    "out": [(-14.5, -8.5, -12.1, -1.7), (-21.0, -16.0, -6.9, 7.0)],
}
GUIDE_ROOFS = {                                     # (u0, u1, v0, v1)
    "in": (7.0, TUNNEL_X[1] - MOTOR_XZ[0], 3.44, 6.74),
    "out": (-7.6, -3.7, HOOK_OUTER_WALL[1] - MOTOR_XZ[1], -7.0),
}
GUIDE_COLLAR_R = IDLER_BOSS_R                       # 3.5, as the bosses of the bearings
GUIDE_COLLAR_H = 1.2
GUIDE_COLLAR_CHAMFER = 0.3
GUIDE_FIT = 0.1                                     # radial room between a collar and its counterbore
GUIDE_SLOT = 0.5                                    # the slot is this much longer each way
# The counterbore is this much deeper than the collar: 2 layers. Its ceiling is a bridge, and one of
# its lines can have a free end (print path check). A line that hangs down by one layer then does
# not touch the collar, so the part still lies flat on the plate.
GUIDE_BORE_ROOM = 0.4
GUIDE_BORE_CHAMFER = 0.3                            # at the bed face of the part, for the first layer
GUIDE_PAD_T = 4.0                                   # an M3 x 8 screw then ends 0.2 mm before the end of the insert pocket
# The wall around a counterbore. With 1.0 mm, the chamfer left 0.6 mm on the bed, and the slicer
# left parts of that ring out: the second layer was in the air there (print path check).
GUIDE_PAD_R = GUIDE_COLLAR_R + GUIDE_FIT + 1.6
GUIDE_SCREW_HOLE_R = 1.7
GUIDE_SCREW_HEAD = (2.9, 3.2)                       # radius and height of the head of an M3 socket screw, for the checks
GUIDE_ROOF_T = 0.8                                  # 4 layers
GUIDE_PAD_ROOM = 0.4                                # the pads stay this far from the bearings, the bosses and the bolt heads

# Longer base: the plane and the added length. The plane is just below the cover's lower screw tubes
# (centre z -64.3, radius 5) and at the top of the servo (z -69.3). Only the plate and the cover
# walls cross it. Before this, the servo was 4.8 mm below the plug of the Z motor connector.
BASE_STRETCH_Z = -69.3
BASE_STRETCH = 10.0

# Ball rollers: the bot rolls on 4 nylon balls, and the plate does not touch the wall or the fresh ink.
# The parts are nylon ball transfer units with a 1/3 inch ball (Amazon B0D1772H57). Sizes from the drawing
# in the listing, in inches: body 0.500, flange 0.580 x 0.045, 0.315 from the top of the flange to the
# end of the body, ball 0.100 above the flange. The drawing shows a steel unit, so the pocket has
# 3 crush ribs and spare depth.
# A roller goes in from the wall side, and the wall pushes it onto the seat of its flange. Its body
# needs a boss inside the case, and there are only 6 mm under the board. So 2 rollers are under the
# motors, and 2 are on a strip of plate below the cover, BASE_EXTENSION long. The hang simulation
# (experiments/hang_sim, cases/rollers.txt) needs rollers near the lower edge: with all of them in
# the upper half the bot rocks, and the pen distance changes by 0.6 mm.
WALL_FACE_Y = -6.0                  # the wall side of the bottom plate
ROLLER_BODY_D, ROLLER_FLANGE_D, ROLLER_FLANGE_T = 12.7, 14.73, 1.14
ROLLER_BODY_L = 8.0 - ROLLER_FLANGE_T   # the body behind the flange
ROLLER_BALL = 2.54                  # the ball above the flange
ROLLER_STANDOFF = 1.5               # the balls stand this far out of the wall face
ROLLER_FIT = 0.4                    # pocket diameter over the body diameter. The ribs take up the play.
ROLLER_RIB_H, ROLLER_RIB_W = 0.35, 0.8
ROLLER_DEEP = 0.6                   # spare depth behind the body
# The pocket prints with its opening on the bed and must need no supports. The first test piece had a
# flat seat ring and a flat end, and both printed as loose strings (2026-11-25). So the seat is a
# 45 degree cone that the edge of the flange rests on, and the end is a 45 degree cone up to the
# push-out hole.
ROLLER_BOSS_WALL, ROLLER_BOSS_ROOF = 2.0, 1.2
ROLLER_PUSH_HOLE_R = 1.5            # to push a roller out from inside
BASE_EXTENSION = 24.0
BASE_CORNER_R = 5.0
# (x, z) of the 2 rollers on the right, after the base stretch. The other 2 are mirrored about x 45.
# Lower pair sits at z 35.7 (boss nearest face at z 27.15), leaving ~6.45 mm clear of the cover outer wall (z 20.7).
ROLLER_XZ = [(107.5, -105.0), (90.0, 35.7)]

CLEARANCE_MIN = 0.5    # required gap between envelope and any part

# Driver sockets in the board STEP frame: xs span of the two header rows, ys span of the rows.
DRIVER_SOCKETS_XS = {"X": (-81.4, -66.2), "Y": (-65.3, -50.1), "Z": (-49.2, -34.0)}
DRIVER_SOCKET_YS = (41.2, 61.5)
DRIVER_SOCKET_TOP_ZS = 8.7
USED_SOCKETS = ("X", "Z")           # as upstream mks-dlc32
STEPSTICK_PCB_T, HEATSINK, HEATSINK_H = 1.6, 9.0, 10.0

# Plug and cable keep-outs in the board STEP frame: (xs0, xs1, ys0, ys1, zs0, zs1).
KEEP_OUTS = {
    "X motor plug + cable": (-81.8, -69.4, 62.0, 69.0, 8.7, 18.0),
    "Z motor plug + cable": (-40.9, -28.5, 62.0, 69.0, 8.7, 18.0),
    "servo signal plug (TTL J18)": (-18.7, -8.8, 62.0, 69.0, 8.7, 18.0),
    "servo 5V plug (Probe J12)": (-25.1, -19.3, 51.0, 62.0, 8.7, 18.0),
    # J2 (I2C, 1x4 2.54 mm): the only 1x4 header in the board STEP, left of the endstop/probe row.
    # The OLED connects with 4 dupont jumpers.
    "OLED dupont plugs on J2": (-30.5, -26.4, 50.5, 62.6, 8.7, 18.0),
    "PD power plug into DC jack": (-75.0, -64.6, -14.0, -3.8, 0.0, 11.4),
}

# Upstream assembly components to check against, keyed by bbox (x0, y0, z0, x1, y1, z1).
# Anything inside one of these volumes is dropped: the original controller board (replaced by
# the DLC32). The OLED and its holder stay, and are checked against the board.
DROPPED_COMPONENT_BOXES = {
    "original controller": (8.0, -2.0, -75.0, 81.0, 12.5, 2.0),
}
# The OLED's 4 header pins point at the board and end at y 15.8, above the endstop/probe headers
# J10-J12. Dupont plugs on them would reach y 8 and hit the servo plug in J12. So the jumper
# wires are soldered to the pins, and the pins are cut flush with their plastic spacer.
OLED_BOX = (26.0, 15.0, -65.0, 66.0, 28.0, -39.0)
OLED_PIN_CUT_Y = 22.2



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


def insert_pocket(x, z, y_face, direction, depth=INSERT_DEPTH):
    """Tapered heat-set insert pocket that opens at y_face and goes in `direction` (+1 or -1)."""
    def r(d):
        return (INSERT_D_TOP - INSERT_GRIP - (INSERT_D_TOP - INSERT_D_BOTTOM) * d / INSERT_L) / 2

    def cone(ra, rb, a, b):
        """Radius ra at depth a, rb at depth b."""
        ya, yb = y_face + direction * a, y_face + direction * b
        return ycone(x, z, ra, rb, ya, yb) if ya < yb else ycone(x, z, rb, ra, yb, ya)
    c, e = INSERT_CHAMFER, 0.01                                # e: the pieces go this far into each other, and past the face
    y0, y1 = sorted((y_face + direction * (INSERT_L - e), y_face + direction * depth))
    return fuse_many([
        cone(r(c) + c + e, r(c), -e, c),
        cone(r(c - e), r(INSERT_L), c - e, INSERT_L),
        ycyl(x, z, r(INSERT_L), y0, y1),
    ])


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
    if len(shapes) == 1:
        return shapes[0]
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


def stl_edge_defects(path):
    """(open, non-manifold): the number of edges of a binary STL that 1 triangle has, and that more
    than 2 triangles have. A closed mesh has 0 and 0. A slicer reports the others as errors."""
    t = np.frombuffer(open(path, "rb").read()[84:], dtype=np.dtype([("n", "<3f4"), ("v", "<9f4"), ("a", "<u2")]))["v"]
    _, ids = np.unique(np.round(t.reshape(-1, 3), 4), axis=0, return_inverse=True)
    ids = ids.reshape(-1, 3)
    edges = np.sort(np.concatenate([ids[:, [0, 1]], ids[:, [1, 2]], ids[:, [2, 0]]]), axis=1)
    _, counts = np.unique(edges, axis=0, return_counts=True)
    return int((counts == 1).sum()), int((counts > 2).sum())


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


def stretch(shape, axis, p0, d):
    """Split at the plane where coordinate `axis` is p0. d > 0 moves the part above the plane by
    +d, d < 0 moves the part below it by d. The gap is filled with the extruded cross-section."""
    lo, hi = [-BIG] * 3, [BIG] * 3
    hi[axis] = p0
    below = common(shape, box(lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]))
    lo, hi = [-BIG] * 3, [BIG] * 3
    lo[axis] = p0
    above = common(shape, box(lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]))
    fixed, moved = (below, above) if d > 0 else (above, below)
    v = [0.0, 0.0, 0.0]
    v[axis] = d
    prisms = []
    ex = TopExp_Explorer(fixed, TopAbs_FACE)
    while ex.More():
        f = TopoDS.Face_s(ex.Current())
        a = BRepAdaptor_Surface(f)
        if a.GetType() == GeomAbs_Plane:
            n = a.Plane().Axis().Direction()
            fb = bbox(f)
            if abs(abs((n.X(), n.Y(), n.Z())[axis]) - 1) < 1e-6 and abs(fb[axis] - p0) < 1e-4 and abs(fb[axis + 3] - p0) < 1e-4:
                prisms.append(BRepPrimAPI_MakePrism(f, gp_Vec(*v)).Shape())
        ex.Next()
    if not prisms:
        raise RuntimeError(f"stretch: no section faces found at {'xyz'[axis]}={p0}")
    return fuse_many([fixed, translate(moved, *v)] + prisms)


def raise_top(shape, y_split, y_section, new_top):
    """The part of the shape below y_split, with the section of the shape at y_section on top of it,
    extruded from y_split up to new_top. For a plate whose outline and holes go straight up from
    y_split to its top.

    y_split is the level of the screw head seats of the carrier plate, so each wall of a head hole
    is one face of the prism. With the split above the seats, each wall was 2 faces on one cylinder,
    and after they were merged the mesher lost one wall of the right carrier (open edges)."""
    lower = common(shape, box(-BIG, -BIG, -BIG, BIG, y_split, BIG))
    cut_at = common(shape, box(-BIG, -BIG, -BIG, BIG, y_section, BIG))
    prisms = []
    ex = TopExp_Explorer(cut_at, TopAbs_FACE)
    while ex.More():
        f = TopoDS.Face_s(ex.Current())
        ex.Next()
        a = BRepAdaptor_Surface(f)
        if a.GetType() != GeomAbs_Plane or abs(abs(a.Plane().Axis().Direction().Y()) - 1) > 1e-6:
            continue
        fb = bbox(f)
        if abs(fb[1] - y_section) < 1e-4 and abs(fb[4] - y_section) < 1e-4:
            face = TopoDS.Face_s(translate(f, dy=y_split - y_section))
            prisms.append(BRepPrimAPI_MakePrism(face, gp_Vec(0, new_top - y_split, 0)).Shape())
    if not prisms:
        raise RuntimeError(f"raise_top: no section faces found at y={y_section}")
    return fuse_many([lower] + prisms)


def shorten(shape, axis, p0, d):
    """Remove the slab p0..p0+d along `axis` and move the part above it down by d. The slab must
    be prismatic along `axis`, so the two cut faces match."""
    lo, hi = [-BIG] * 3, [BIG] * 3
    hi[axis] = p0
    below = common(shape, box(lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]))
    lo, hi = [-BIG] * 3, [BIG] * 3
    lo[axis] = p0 + d
    above = common(shape, box(lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]))
    v = [0.0, 0.0, 0.0]
    v[axis] = -d
    return fuse_many([below, translate(above, *v)])


def load_bottom_base():
    """The mks-dlc32 bottom (bottom_base.stl, STEP frame) sewn into a solid, cached."""
    brep = os.path.join(CACHE, "bottom_base.brep")
    if not os.path.exists(brep) or os.path.getmtime(brep) < os.path.getmtime(BOTTOM_BASE_STL):
        os.makedirs(CACHE, exist_ok=True)
        mesh = TopoDS_Shape()
        StlAPI_Reader().Read(mesh, BOTTOM_BASE_STL)
        sew = BRepBuilderAPI_Sewing(1e-3)
        sew.Add(mesh)
        sew.Perform()
        make = BRepBuilderAPI_MakeSolid()
        ex = TopExp_Explorer(sew.SewedShape(), TopAbs_SHELL)
        while ex.More():
            make.Add(TopoDS.Shell_s(ex.Current()))
            ex.Next()
        solid = unify(make.Solid())
        if not BRepCheck_Analyzer(solid).IsValid():
            raise SystemExit("the mks-dlc32 bottom mesh did not sew into a valid solid")
        BRepTools.Write_s(solid, brep)
    s = TopoDS_Shape()
    BRepTools.Read_s(s, brep, BRep_Builder())
    return s


def board_to_xyz(u, v):
    """A point u along the 90 mm side and v along the 70 mm side of the board, from its corner."""
    return BOARD_X0 + u, BOARD_Z0 + v


def board_holes():
    return [board_to_xyz(u, v) for u in (HOLE_INSET, BOARD_L - HOLE_INSET)
            for v in (HOLE_INSET, BOARD_W - HOLE_INSET)]


def board_step_to_mural():
    """Rigid transform from the Makerbase board STEP frame into the Mural frame (see docstring)."""
    t = gp_Trsf()
    t.SetValues(1, 0, 0, BOARD_X0 + BOARD_L,
                0, 0, 1, BOSS_TOP_Y,
                0, -1, 0, BOARD_Z0 + BOARD_W)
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
        if abs((x1 - x0) - BOARD_L) < 0.1 and abs((z1 - z0) - BOARD_W) < 0.1 and abs((y1 - y0) - BOARD_T) < 0.1:
            pcb = s
        else:
            components.append(s)
    if pcb is None:
        raise SystemExit("could not identify the PCB in the board STEP")
    parts["PCB"] = pcb
    parts["board components (Makerbase STEP)"] = compound(components)
    # Through-hole pin ends that the STEP may not model: a blanket under the PCB, except the
    # component-free rings around the mounting holes, where the bosses are.
    # The mks-dlc32 standoffs reach out to the board corners, so the whole corner square around
    # each hole stays free. The blanket starts 0.6 mm above the plate: a face of the bottom mesh
    # lies 0.5 mm above it.
    under = box(BOARD_X0, PLATE_TOP_Y + 0.6, BOARD_Z0, BOARD_X0 + BOARD_L, BOSS_TOP_Y, BOARD_Z0 + BOARD_W)
    k = HOLE_INSET + BOSS_D / 2 + CLEARANCE_MIN + 0.1
    for x0 in (BOARD_X0, BOARD_X0 + BOARD_L - k):
        for z0 in (BOARD_Z0, BOARD_Z0 + BOARD_W - k):
            under = cut(under, box(x0, -BIG, z0, x0 + k, BIG, z0 + k))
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


def modify_bottom(b):
    """The mks-dlc32 bottom with our tested changes. Its pen and servo end is identical to the STEP
    bottom (98.6% of the mesh vertices match), so the same cuts apply."""
    # 1) more clearance for the pen holder in the pen guide
    g = PEN_GUIDE_GROW / 2
    x, z = PEN_AXIS_XZ
    y0, y1 = PEN_GUIDE_Y
    b = cut(b, ycyl(x, z, PEN_BORE_D / 2 + g, y0, y1))
    b = cut(b, box(x, y0, PEN_SLOT_Z[0] - g, PEN_SLOT_X_END, y1, PEN_SLOT_Z[1] + g))
    # 2) servo cradle: fill the old horizontal 1.0 mm pilot holes solid (both posts become front ear
    # stops at EAR_FACE_Z), extend the y 3.4 servo bed under the full MG90S body, and add the two
    # vertical M3 heat-set insert bosses that anchor servo_clamp.stl.
    fills = [zcyl(x, y, OLD_HOLE_R + 0.05, old_bottom, EAR_FACE_Z) for x, y, old_bottom in SERVO_POSTS]
    sx0, sx1 = SERVO_CLAMP_SCREWS[0][0], SERVO_CLAMP_SCREWS[1][0]
    bed = box(SERVO_BED_X[0], PLATE_TOP_Y - 0.05, SERVO_BED_Z[0], SERVO_BED_X[1], SERVO_BED_Y, SERVO_BED_Z[1])
    plinth = box(sx0, PLATE_TOP_Y - 0.05, SERVO_PLINTH_Z[0], sx1, SERVO_BED_Y, SERVO_PLINTH_Z[1])
    bosses = [ycyl(x, z, SERVO_BOSS_R, PLATE_TOP_Y - 0.05, SERVO_BOSS_TOP_Y) for x, z in SERVO_CLAMP_SCREWS]
    return fuse_many([b] + fills + [bed, plinth] + bosses)


def insert_holes(b):
    """The finished bottom with tapered pockets for its 17 heat-set inserts: the 15 upstream holes
    are filled and cut again, plus the 2 vertical servo clamp bosses. This comes after the base
    extension, because the extension is under half of each upper corner hole: before, those 2 holes
    were only 3 mm deep on that side."""
    holes = [(x, z) + CARRIER_SCREW_HOLE + (INSERT_DEPTH,) for x, z in CARRIER_SCREWS]
    holes += [(x, z) + PLATE_INSERT_HOLE + (CORNER_INSERT_DEPTH,) for x, z in CORNER_SCREWS]
    holes += [(x, z, BOSS_TOP_Y, PLATE_INSERT_HOLE[1], INSERT_DEPTH) for x, z in board_holes()]
    holes += [(x, z, SERVO_BOSS_TOP_Y, 0.0, SERVO_INSERT_DEPTH) for x, z in SERVO_CLAMP_SCREWS]
    holes = [(x, z + BASE_STRETCH if z >= BASE_STRETCH_Z else z, y, fill, depth) for x, z, y, fill, depth in holes]
    fills = [ycyl(x, z, UPSTREAM_INSERT_R + 0.05, y - fill - 0.05, y) for x, z, y, fill, _ in holes if fill > 0]
    b = fuse_many([b] + fills)
    return cut(b, fuse_many([insert_pocket(x, z, y, -1, depth) for x, z, y, _, depth in holes]))


def _side(x0, x1, mirror):
    return (2 * CARRIER_MIRROR_X - x1, 2 * CARRIER_MIRROR_X - x0) if mirror else (x0, x1)


def mirror_x(s):
    """The shape mirrored about the plane x = CARRIER_MIRROR_X: right motor to left motor."""
    t = gp_Trsf()
    t.SetMirror(gp_Ax2(gp_Pnt(CARRIER_MIRROR_X, 0, 0), gp_Dir(1, 0, 0)))
    return BRepBuilderAPI_Transform(s, t, True).Shape()


def idlers(mirror):
    """The 2 idler bearings and the heads of their bolts, as one solid for the checks."""
    r, h = IDLER_BOLT_HEAD
    s = fuse_many([c for x, z in IDLERS
                   for c in (ycyl(x, z, IDLER_R, *IDLER_Y), ycyl(x, z, r, IDLER_Y[0] - h, IDLER_Y[0]))])
    return mirror_x(s) if mirror else s


def yprism(points, y0, y1):
    """A polygon of (x, z) points, extruded along y."""
    poly = BRepBuilderAPI_MakePolygon()
    for x, z in points:
        poly.Add(gp_Pnt(x, y0, z))
    poly.Close()
    return BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(poly.Wire()).Face(), gp_Vec(0, y1 - y0, 0)).Shape()


def xprism(points, x0, x1):
    """A polygon of (y, z) points, extruded along x."""
    poly = BRepBuilderAPI_MakePolygon()
    for y, z in points:
        poly.Add(gp_Pnt(x0, y, z))
    poly.Close()
    return BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(poly.Wire()).Face(), gp_Vec(x1 - x0, 0, 0)).Shape()


def belt_shoe(x0, z0, x1, z1):
    """A piece of the shoe ring of the right carrier, inside the (x, z) rectangle from the motor axis."""
    mx, mz = MOTOR_XZ
    ro = PULLEY_WALL_R + 0.3                               # 0.3 mm into the wall behind it
    h = ro - SHOE_R
    s = cut(ycyl(mx, mz, ro, SHOE_Y[0], SHOE_Y[1] + h), ycyl(mx, mz, SHOE_R, SHOE_Y[0] - 1, SHOE_Y[1] + h + 1))
    s = common(s, box(mx + x0, SHOE_Y[0] - 1, mz + z0, mx + x1, SHOE_Y[1] + h + 1, mz + z1))
    return cut(s, ycone(mx, mz, SHOE_R, ro + 0.1, SHOE_Y[1], SHOE_Y[1] + h + 0.1))


def post_rib(y0, y1, grow=0.0):
    """The outline of POST_RIB behind the post of the right carrier, from y0 to y1, before the rooms
    of the bearings are cut. With grow, the outline is that much larger on all sides."""
    mx, mz = MOTOR_XZ
    a = np.mean([np.arctan2(z - mz, x - mx) for x, z in IDLERS])       # the line between the 2 bearings
    (ux, uz), (vx, vz) = (np.cos(a), np.sin(a)), (-np.sin(a), np.cos(a))
    r0, r1, r2, w = POST_RIB
    k = np.hypot(r2 - r1, w)                                           # the length of a slanted edge
    r0, r1, r2, w = r0 - grow, r1 + grow * (k - (r2 - r1)) / w, r2 + grow * k / w, w + grow
    outline = [(r0, w), (r1, w), (r2, 0.0), (r1, -w), (r0, -w)]
    return yprism([(mx + r * ux + t * vx, mz + r * uz + t * vz) for r, t in outline], y0, y1)


def belt_guides():
    """The belt guides under the plate of the right motor carrier, as one shape with 5 solids: the
    2 bosses of the bearings, the hook channel, the shoe with its post, and the tunnel."""
    mx, mz = MOTOR_XZ
    xa, zb = mx - BELT_PITCH_R, mz + BELT_PITCH_R          # the 2 strands, as in belt_paths()
    w, t = BELT_SLOT_W, GUIDE_WALL_T
    y0, y1 = GUIDE_Y0, CARRIER_PLATE_TOP_Y - 3.0 + GUIDE_INTO_PLATE
    r0, r1 = PULLEY_WALL_R, PULLEY_WALL_R + t
    f0, f1 = TUNNEL_FLOOR_Y
    ring = cut(ycyl(mx, mz, r1, y0, y1), ycyl(mx, mz, r0, y0 - 1, y1 + 1))
    xo = xa + HOOK_OUTER_FACE
    ot, oz = HOOK_OUTER_WALL
    zt = BELT_PITCH_R - w / 2                                                       # the tunnel face at the teeth, from the motor axis
    rv, rdeg, rthick, rb = TUNNEL_RAMP
    rt = rv - rthick                                                                # the far face of the thick wall
    walls = fuse_many([
        box(mx - r1, y0, INNER_WALL_Z0, mx - r0, y1, mz),                          # inner side of the strand to the hook
        common(ring, box(mx - r1 - 1, y0 - 1, mz, mx, y1 + 1, mz + r1 + 1)),        # around the pulley, to the bearing
        box(xo, y0, oz, xo + ot, y1, FIN_Z[0]),                                     # outer side: thin wall beside the rim,
        box(xo, y0, FIN_Z[0], xa + w / 2 + t, y1, FIN_Z[1]),                        # then the fin
        # Hook channel floor: stops with the fin so both walls support every bridge. Its first print
        # layer (top in STEP y) is 1.3 mm cross-bars 0.9 mm apart, so all walls bridge straight across
        # the channel instead of running along the thin outer wall; the rest of the floor is solid.
        box(mx - r0, y0, oz, xo, y0 + HOOK_FLOOR_T - PRINT_LAYER, FIN_Z[1]),
        *[box(mx - r0, y0 + HOOK_FLOOR_T - PRINT_LAYER - 0.01, oz + i * 2.2, xo, y0 + HOOK_FLOOR_T, min(FIN_Z[1], oz + i * 2.2 + 1.3))
          for i in range(7)],
        box(TUNNEL_X[0], f0, zb - w / 2 - t, TUNNEL_X[1], y1, zb - w / 2),          # tunnel for the slack strand
        yprism([(TUNNEL_X[1], zb + w / 2), (mx + FUNNEL[2], zb + w / 2), (mx + FUNNEL[0], zb + w / 2 + FUNNEL[1]),
                (mx + FUNNEL[0], zb + w / 2 + t), (TUNNEL_X[1], zb + w / 2 + t)], f0, y1),   # with the funnel toward the bearing
        box(TUNNEL_FLOOR_X0, f0, zb - w / 2 - t, TUNNEL_X[1], f1, zb + w / 2 + t),
        post_rib(y0, y1),                                                           # behind the post; the rooms of the bearings cut it
        yprism([(mx + 4.0, mz + rt), (mx + rb, mz + rt), (mx + rb + zt - t - rt, mz + zt - t), (mx + 4.0, mz + zt - t)], y0, y1),   # thick wall behind the ramp
    ])
    walls = cut(walls, ycyl(mx, mz, r0, f0 - 1, y1 + 1))                            # room for the pulley
    ro = r0 + 0.3
    walls = fuse_many([walls, belt_shoe(-ro - 1, 0, 0, ro + 1),                     # the shoe, between the 2 bearings
                       belt_shoe(0, rt, ro + 1, zt)])                               # the tunnel lip
    slope, ru = np.tan(np.radians(rdeg)), np.sqrt(SHOE_R ** 2 - rv ** 2)            # the tip of the ramp is on the lip
    ramp = yprism([(mx + ru + (zt - rv) / slope, mz + zt), (mx + 4.0, mz + zt), (mx + 4.0, mz + rv - (ru - 4.0) * slope)], f1, y1 + 1)
    # At the floor of the tunnel the ramp leans back to the straight wall face, at 45 degrees. So the
    # first layer of the floor is a straight bridge of BELT_SLOT_W, as it is without the ramp.
    lean = xprism([(f1, mz + zt), (f1 + 5.0, mz + zt - 5.0), (y1 + 1, mz + zt - 5.0), (y1 + 1, mz + zt + 1), (f1, mz + zt + 1)], mx, mx + 30.0)
    walls = cut(walls, common(ramp, lean))
    walls = cut(walls, fuse_many([ycyl(ix, iz, IDLER_R + IDLER_GAP, f0 - 1, y1 + 1) for ix, iz in IDLERS]))   # room for the bearings
    c = IDLER_BOSS_CHAMFER                                                          # make_carrier() cuts the insert pockets
    bosses = [b for ix, iz in IDLERS for b in (ycone(ix, iz, IDLER_BOSS_R - c, IDLER_BOSS_R, IDLER_Y[1], IDLER_Y[1] + c),
                                               ycyl(ix, iz, IDLER_BOSS_R, IDLER_Y[1] + c - 0.01, y1))]
    # A boss of a bearing that is close to the pulley comes inside the pulley hole of the plate. The
    # flange and the hub of the pulley (r 6.5) must pass it and turn beside it.
    room = ycyl(mx, mz, PULLEY_FLANGE_R + BOSS_PULLEY_ROOM, y0 - 1, y1 + 1)
    return fuse_many([walls] + [cut(b, room) for b in bosses])


def guide_uv(u, v):
    """(x, z) of a point (u, v) from the axis of the right motor."""
    return MOTOR_XZ[0] + u, MOTOR_XZ[1] + v


def belt_guide_parts():
    """The solids of belt_guides(): {"in": the tunnel, "out": the hook channel, "core": [the shoe with
    its post, and the 2 bosses of the bearings]}. The core stays on the carrier."""
    mx, mz = MOTOR_XZ
    out = {"core": []}
    for s in solids(belt_guides()):
        x0, _, _, x1, _, z1 = bbox(s)
        key = "in" if x0 > mx + 3.0 else "out" if z1 < mz + 0.5 and x1 < mx else "core"
        if key == "core":
            out["core"].append(s)
        elif key in out:
            raise SystemExit(f"belt guides: 2 solids for the {key} channel")
        else:
            out[key] = s
    if "in" not in out or "out" not in out or len(out["core"]) != 3:
        raise SystemExit(f"belt guides: not 1 tunnel, 1 hook channel and 3 core solids ({sorted(out)}, {len(out['core'])} core)")
    # make_carrier() fuses the core solids one at a time, in this order. With a boss before the
    # post, the fuse gave no solid (2026-11-29). The post is the largest of the 3.
    out["core"].sort(key=volume, reverse=True)
    return out


def guide_mounts():
    return [m for kind in ("in", "out") for m in GUIDE_MOUNTS[kind]]


def guide_collar(u, v):
    """The collar of a mount on the plate of the right carrier. It goes 1 mm into the plate."""
    x, z = guide_uv(u, v)
    c, face = GUIDE_COLLAR_CHAMFER, CARRIER_PLATE_UNDER_Y - GUIDE_COLLAR_H
    return fuse_many([ycyl(x, z, GUIDE_COLLAR_R, face + c - 0.01, CARRIER_PLATE_UNDER_Y + 1.0),
                      ycone(x, z, GUIDE_COLLAR_R - c, GUIDE_COLLAR_R, face, face + c)])


def guide_keepout():
    """Where a pad or a roof of a channel part must not be: the hole for the pulley, the bearings,
    their bosses, the rib behind the post of the shoe and the heads of the motor bolts."""
    lo, hi = GUIDE_Y0 - 5.0, CARRIER_PLATE_UNDER_Y + 1.0
    parts = [ycyl(*MOTOR_XZ, PULLEY_WALL_R, lo, hi), post_rib(lo, hi, GUIDE_PAD_ROOM)]
    for x, z in IDLERS:
        parts.append(ycyl(x, z, IDLER_R + IDLER_GAP, lo, IDLER_Y[1] + GUIDE_PAD_ROOM))
        parts.append(ycyl(x, z, IDLER_BOSS_R + GUIDE_PAD_ROOM, lo, hi))
    parts += [ycyl(x, z, MOTOR_BOLT_HEAD[0] + 0.1, lo, hi) for x, z in MOTOR_BOLTS]
    return fuse_many(parts)


def guide_bore(u, v, ax, az, slot=0.0):
    """The counterbore for a collar and the hole for the screw, as one tool. (ax, az) is the unit
    vector along the line between the 2 mounts. With slot, the bore and the hole are longer by slot
    each way along that line.

    The part prints with this face on the bed, so the end of the counterbore is a ceiling with the
    screw hole in it. As for a carrier screw seat (CARRIER_SCREW_BRIDGE_HALF), the ceiling starts
    with a slot of one layer and then a rectangle of one layer, so every line is a straight bridge.
    The slot ends 0.4 mm inside the bore, as the slot of a carrier screw seat does: a slot through
    the whole bore gave a bridge line with a free end (print path check)."""
    under = CARRIER_PLATE_UNDER_Y
    r, c = GUIDE_COLLAR_R + GUIDE_FIT, GUIDE_BORE_CHAMFER
    y0, y_end = under - GUIDE_COLLAR_H - GUIDE_BORE_ROOM, under - GUIDE_PAD_T - 1.0
    px, pz = -az, ax                                                    # across the line
    ends = [guide_uv(u + s * slot * ax, v + s * slot * az) for s in ((-1, 1) if slot else (0,))]

    def rect(half_along, half_across, ya, yb):
        pts = [guide_uv(u + a * half_along * ax + b * half_across * px, v + a * half_along * az + b * half_across * pz)
               for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        return yprism(pts, ya, yb)

    def obround(radius, ya, yb):
        parts = [ycyl(x, z, radius, ya, yb) for x, z in ends]
        if slot:
            parts.append(rect(slot, radius, ya, yb))
        return fuse_many(parts)

    h = CARRIER_SCREW_BRIDGE_HALF
    steps = fuse_many([rect(r + slot - 0.4, h, y0 - PRINT_LAYER, y0 + 0.05),
                       rect(h + slot, h, y0 - 2 * PRINT_LAYER, y0 + 0.05)])
    mouth = fuse_many([ycone(x, z, r, r + c + 0.01, under - c, under + 0.01) for x, z in ends])
    return fuse_many([obround(r, y0, under + 0.01), mouth, obround(GUIDE_SCREW_HOLE_R, y_end, y0 + 0.05), steps])


def guide_module(kind, channel):
    """A channel part for the right carrier ("in" or "out"): the channel solid below the plate, a
    roof over the channel, the pads, and the bores for the 2 mounts. The first mount has the round
    bore. The channel is a solid of belt_guide_parts(), or another shape in the same axes."""
    under = CARRIER_PLATE_UNDER_Y
    (u0, v0), (u1, v1) = GUIDE_MOUNTS[kind]
    walls = common(channel, box(-BIG, -BIG, -BIG, BIG, under, BIG))
    pads = [ycyl(*guide_uv(u, v), GUIDE_PAD_R, under - GUIDE_PAD_T, under) for u, v in GUIDE_MOUNTS[kind]]
    for a0, a1, b0, b1 in GUIDE_STRIPS[kind]:
        (x0, z0), (x1, z1) = guide_uv(a0, b0), guide_uv(a1, b1)
        pads.append(box(x0, under - GUIDE_PAD_T, z0, x1, under, z1))
    a0, a1, b0, b1 = GUIDE_ROOFS[kind]
    (x0, z0), (x1, z1) = guide_uv(a0, b0), guide_uv(a1, b1)
    pads.append(box(x0, under - GUIDE_ROOF_T, z0, x1, under, z1))
    added = cut(fuse_many(pads), guide_keepout())
    n = np.hypot(u1 - u0, v1 - v0)
    ax, az = (u1 - u0) / n, (v1 - v0) / n
    holes = fuse_many([guide_bore(u0, v0, ax, az), guide_bore(u1, v1, ax, az, GUIDE_SLOT)])
    parts = [p for p in solids(cut(fuse_many([walls, added]), holes)) if volume(p) > 0.5]
    if len(parts) != 1:
        raise SystemExit(f"{kind} channel part: {len(parts)} solids")
    return parts[0]


def guide_screw_heads(kind):
    """The heads of the 2 screws of a channel part of the right carrier, for the checks."""
    r, h = GUIDE_SCREW_HEAD
    y1 = CARRIER_PLATE_UNDER_Y - GUIDE_PAD_T
    return compound([ycyl(*guide_uv(u, v), r, y1 - h, y1) for u, v in GUIDE_MOUNTS[kind]])


def guide_on_bed(s):
    """Turn a channel part so that its plate face lies on the bed (z = 0), with the walls up, and
    its bounding box starts at x 0 and y 0."""
    t = gp_Trsf()
    t.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0)), -np.pi / 2)     # (x, y, z) -> (x, z, -y)
    s = BRepBuilderAPI_Transform(s, t, True).Shape()
    b = bbox(s)
    return translate(s, -b[0], -b[1], CARRIER_PLATE_UNDER_Y)


def guide_room(mirror):
    """Room in the bottom part under the channel of the strand to the hook. The top of the pen
    switch wall is in the way: it becomes 0.6 mm lower there."""
    mx, mz = MOTOR_XZ
    m = CLEARANCE_MIN + 0.1
    x0, x1 = _side(mx - PULLEY_WALL_R - GUIDE_WALL_T - m, mx - BELT_PITCH_R + BELT_SLOT_W / 2, mirror)   # to the belt slot
    return box(x0, GUIDE_Y0 - m, INNER_WALL_Z0, x1, GUIDE_Y0 + 1.0, mz)


def rotate_y(s, x, z, degrees):
    t = gp_Trsf()
    t.SetRotation(gp_Ax1(gp_Pnt(x, 0, z), gp_Dir(0, 1, 0)), np.radians(degrees))
    return BRepBuilderAPI_Transform(s, t, True).Shape()


def roller_positions():
    return [(x, z) for x, z in ROLLER_XZ] + [(2 * CARRIER_MIRROR_X - x, z) for x, z in ROLLER_XZ]


def roller_seat_y():
    """Where the back face of the flange of a roller is: the ball then stands ROLLER_STANDOFF out of the
    wall face."""
    return WALL_FACE_Y - ROLLER_STANDOFF + ROLLER_BALL + ROLLER_FLANGE_T


def roller_pocket_end():
    """(end of the straight pocket, top of its cone)"""
    end = roller_seat_y() + ROLLER_BODY_L + ROLLER_DEEP
    return end, end + (ROLLER_BODY_D + ROLLER_FIT) / 2 - ROLLER_PUSH_HOLE_R


def roller_boss(x, z):
    r = (ROLLER_BODY_D + ROLLER_FIT) / 2 + ROLLER_BOSS_WALL
    return ycyl(x, z, r, WALL_FACE_Y + 0.5, roller_pocket_end()[1] + ROLLER_BOSS_ROOF)


def roller_pocket(x, z):
    """The hole for one roller: a recess for the flange with a cone seat, the pocket for the body with
    3 crush ribs, a cone at its end, and a hole to push the roller out."""
    seat, r = roller_seat_y(), (ROLLER_BODY_D + ROLLER_FIT) / 2
    rf = (ROLLER_FLANGE_D + 0.7) / 2
    end, top = roller_pocket_end()
    # the back edge of the flange (ROLLER_FLANGE_D) rests on the cone, at the height of the seat
    c0 = seat - (rf - ROLLER_FLANGE_D / 2)
    c1 = c0 + rf - r
    body = ycyl(x, z, r, c1 - 0.01, end)
    # the ribs start 1 mm behind the seat, as a lead-in
    ribs = [rotate_y(box(x + r - ROLLER_RIB_H, seat + 1.0, z - ROLLER_RIB_W / 2, x + r + 0.5, end + 0.1, z + ROLLER_RIB_W / 2), x, z, a)
            for a in (30, 150, 270)]
    return fuse_many([ycyl(x, z, rf, WALL_FACE_Y - 1, c0 + 0.01), ycone(x, z, rf, r, c0, c1),
                      cut(body, fuse_many(ribs)), ycone(x, z, r, ROLLER_PUSH_HOLE_R, end - 0.01, top),
                      ycyl(x, z, ROLLER_PUSH_HOLE_R, top - 0.1, top + ROLLER_BOSS_ROOF + 1)])


def roller_unit(x, z):
    """One roller in its pocket, for the pictures."""
    seat = roller_seat_y()
    ball_r = 8.47 / 2
    return fuse_many([ycyl(x, z, ROLLER_BODY_D / 2, seat, seat + ROLLER_BODY_L),
                      ycyl(x, z, ROLLER_FLANGE_D / 2, seat - ROLLER_FLANGE_T, seat),
                      ycyl(x, z, ball_r * 0.8, WALL_FACE_Y - ROLLER_STANDOFF, seat - ROLLER_FLANGE_T)])


def add_rollers(b):
    """The bottom part with the base extension below the cover and the 4 roller pockets."""
    x0, _, _, x1, _, z1 = bbox(common(b, box(-BIG, WALL_FACE_Y + 1.0, 0.0, BIG, PLATE_TOP_Y - 0.5, BIG)))   # the plate at the lower end
    r, e = BASE_CORNER_R, z1 + BASE_EXTENSION
    y0, y1 = WALL_FACE_Y, PLATE_TOP_Y
    strip = [box(x0, y0, z1 - r - 1.0, x1, y1, e - r), box(x0 + r, y0, z1, x1 - r, y1, e),
             ycyl(x0 + r, e - r, r, y0, y1), ycyl(x1 - r, e - r, r, y0, y1)]
    b = fuse_many([b] + strip + [roller_boss(x, z) for x, z in roller_positions()])
    return cut(b, fuse_many([roller_pocket(x, z) for x, z in roller_positions()]))


def pd_adapter():
    """The frame for the PDC004-PD board in the PD pocket of the cover."""
    x0, x1 = PD_POCKET_X[0] + PD_FRAME_FIT, PD_POCKET_X[1] - PD_FRAME_FIT
    z0, z1 = PD_POCKET_Z[0] + PD_FRAME_FIT, PD_POCKET_Z[1] - PD_FRAME_FIT
    ya, yb = PD_PLATE_Y - PD_FRAME_H, PD_PLATE_Y               # the frame lies with yb on the cover plate
    cx = sum(PD_POCKET_X) / 2
    w, l, _ = PD_PCB
    f = PD_FOOT
    body = fuse_many([box(x0, ya, z0, x1, yb - f, z1), box(x0 + f, yb - f - 0.01, z0 + f, x1 - f, yb, z1 - f)])
    ze = PD_POCKET_Z[1] - l - PD_PCB_FIT                        # the end of the slot, at the far edge of the PCB
    slot = box(cx - w / 2 - PD_PCB_FIT, ya - 1, ze, cx + w / 2 + PD_PCB_FIT, yb + 1, z1 + 1)
    cw, cf = PD_WIRE_CHANNEL
    channel = box(cx - cw / 2, ya - 1, z0 - 1, cx + cw / 2, yb - cf, ze + 0.01)
    tx, tz, groove, wall = PD_TIE
    zt = (z0 + ze) / 2
    xt = cw / 2 + wall                                         # inner edge of a tie slot
    tie = [box(cx + sx * xt, ya - 1, zt - tz / 2, cx + sx * (xt + tx), yb + 1, zt + tz / 2) for sx in (-1, 1)]
    tie.append(box(cx - xt - tx, yb - groove, zt - tz / 2, cx + xt + tx, yb + 1, zt + tz / 2))
    return translate(cut(body, fuse_many([slot, channel] + tie)), dy=COVER_RAISE)


def pd_adapter_on_bed():
    """The PD adapter with its cover plate face on the bed (the STL axes are the bed axes)."""
    turn = gp_Trsf()
    turn.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0)), -np.pi / 2)        # y down -> z up
    s = BRepBuilderAPI_Transform(pd_adapter(), turn, True).Shape()
    b = bbox(s)
    return translate(s, -b[0], -b[1], -b[2])


def screen_holder():
    """OLED clamp that screws into the cover's 2 M3 heat-set insert bosses (pre-BASE_STRETCH,
    post-COVER_RAISE). Rests on the boss faces at y 34.3 with an open centre over the OLED SMDs
    and 2 pads rising 0.43 mm to press on the flat bare rails of the OLED PCB (y 34.73)."""
    x0, x1 = SCREEN_HOLDER_X
    (cx, z0), (_, z1) = OLED_SCREWS
    r = OLED_INSERT_BOSS_R
    yt = COVER_INSERT_FACE_Y + COVER_RAISE
    yb = yt - SCREEN_HOLDER_THICK
    # Frame spanning the OLED PCB with rounded M3 screw tabs matching the r = 4.1 bosses.
    body = fuse_many([
        box(x0, yb, z0, x1, yt, z1),
        ycyl(cx, z0, r, yb, yt),
        ycyl(cx, z1, r, yb, yt),
    ])
    # Open centre over the OLED PCB's SMD resistors/capacitors (x 43.95..51.35, z -45.5..-34.1).
    body = cut(body, box(43.4, yb - 0.1, z0 + r, 51.9, yt + 0.1, z1 - r))
    # Two pads rising 0.43 mm to clamp the flat bare back of the OLED PCB (clear of SMDs and bosses).
    pad_z0, pad_z1 = z0 + r + 0.9, z1 - r - 0.9
    pads = [
        box(x0, yt - 0.01, pad_z0, 43.2, SCREEN_HOLDER_PCB_Y, pad_z1),
        box(52.1, yt - 0.01, pad_z0, x1, SCREEN_HOLDER_PCB_Y, pad_z1),
    ]
    body = fuse_many([body] + pads)
    holes = [ycyl(x, z, SCREEN_HOLDER_HOLE_R, yb - 0.1, yt + 0.1) for x, z in OLED_SCREWS]
    return cut(body, fuse_many(holes))


def screen_holder_on_bed():
    """The OLED screen holder with its flat back face on the bed (clamp pads print upward)."""
    turn = gp_Trsf()
    turn.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0)), np.pi / 2)         # y up -> z up
    s = BRepBuilderAPI_Transform(screen_holder(), turn, True).Shape()
    b = bbox(s)
    return translate(s, -b[0], -b[1], -b[2])


def servo_clamp():
    """Top-down MG90S servo clamp that bolts straight down into the two vertical M3 heat-set insert
    bosses on bottom.stl. Bridges across the top of the servo body (y 15.62..18.62), locates both
    sides with downward cheeks (clear of the servo wire exit), and drops a forward tab behind the
    right mounting ear (z -87.15) to lock the servo against the solid front ear stops (z -90.1)."""
    (x0, zc), (x1, _) = SERVO_CLAMP_SCREWS
    r = SERVO_BOSS_R
    y0, y1 = SERVO_CLAMP_Y0, SERVO_CLAMP_Y1
    bz0, bz1 = SERVO_CLAMP_BRIDGE_Z
    cy0 = SERVO_CLAMP_CHEEK_Y0
    lx0, lx1 = SERVO_CLAMP_LEFT_X
    rx0, rx1 = SERVO_CLAMP_RIGHT_X
    tx0, tx1 = SERVO_CLAMP_TAB_X
    parts = [
        box(x0, y0, bz0, x1, y1, bz1),                                      # top bridge across servo body
        ycyl(x0, zc, r, y0, y1),                                            # left screw ear
        ycyl(x1, zc, r, y0, y1),                                            # right screw ear
        box(lx0, cy0, bz0, lx1, y0 + 0.05, bz1),                            # left side locating cheek
        box(rx0, cy0, bz0, rx1, y0 + 0.05, SERVO_CLAMP_RIGHT_Z1),           # right cheek (clear of wire exit)
        box(tx0, cy0, SERVO_CLAMP_TAB_Z0, tx1, y1, bz0 + 0.1),              # right ear-lock tab (+z stop)
    ]
    body = fuse_many(parts)
    holes = [ycyl(x, z, SERVO_CLAMP_HOLE_R, y0 - 0.1, y1 + 0.1) for x, z in SERVO_CLAMP_SCREWS]
    return cut(body, fuse_many(holes))


def servo_clamp_on_bed():
    """The servo clamp upside-down with its flat top bridge (y 18.62) on the bed so the cheeks and
    ear-lock tab print straight upward with no supports."""
    turn = gp_Trsf()
    turn.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0)), -np.pi / 2)        # y down -> z up
    s = BRepBuilderAPI_Transform(servo_clamp(), turn, True).Shape()
    b = bbox(s)
    return translate(s, -b[0], -b[1], -b[2])


def make_carrier(carrier, core):
    """The upstream right motor carrier for the lower motor, in the upstream STEP axes: the plate,
    thicker by CARRIER_PLATE_EXTRA and with a pocket for the boss of the motor, nothing above it,
    and under it the core of the belt guides (belt_guide_parts) and the collars for the 2 channel
    parts. The left carrier is the mirror image (make_carriers)."""
    c = shorten(carrier, 1, CARRIER_PLATE_TOP_Y + 1.0, MOTOR_DROP)
    plate = cut(c, box(-BIG, CARRIER_PLATE_TOP_Y, -BIG, BIG, BIG, BIG))        # no posts: the motor lies on the plate
    top, under = CARRIER_PLATE_TOP_Y + CARRIER_PLATE_EXTRA, CARRIER_PLATE_UNDER_Y
    plate = raise_top(plate, CARRIER_SCREW_SEAT_Y, CARRIER_PLATE_TOP_Y - 0.5, top)   # holes and outline go up with it
    (pr, pd), (hr, hd) = BOSS_POCKET, MOTOR_BOLT_HEAD
    # The upstream hole for the bolt of the bearing goes through the plate, and half of it is outside
    # the boss pocket: it would be a notch in the pocket wall and a hole in the bridges of the pocket
    # ceiling. The new bearings have their own holes, so this one is filled.
    ox, oz, orad = UPSTREAM_IDLER_HOLE
    plate = fuse_many([plate, ycyl(ox, oz, orad + 0.5, under, top)])
    # The pocket with the bridge steps of its ceiling (PRINT_LAYER), as one tool. The slot runs along
    # z so its first bridges anchor on the thick parts of the plate. The thin wall side (z < mz - h)
    # closes in 2 steps of <= 1.8 mm (filled by straight bridge walls, no infill gap), then the
    # octagon and the round pulley hole follow.
    mx, mz, h, floor = MOTOR_XZ[0], MOTOR_XZ[1], BOSS_BRIDGE_HALF, top - pd
    pocket = ycyl(mx, mz, pr, floor - PRINT_LAYER, top + 1)
    for sx in (-1, 1):                                  # the last layer of the cylinder becomes the slot
        pocket = cut(pocket, box(mx + sx * h, floor - 1, -BIG, mx + sx * BIG, floor, BIG) if sx > 0 else
                             box(mx - BIG, floor - 1, -BIG, mx - h, floor, BIG))
    step1 = box(mx - h, floor - 2 * PRINT_LAYER, mz - 9.5, mx + h, floor, mz + h)
    square = box(mx - h, floor - 3 * PRINT_LAYER, mz - h, mx + h, floor, mz + h)
    turn = gp_Trsf()
    turn.SetRotation(gp_Ax1(gp_Pnt(mx, 0, mz), gp_Dir(0, 1, 0)), np.pi / 4)
    big_square = box(mx - h, floor - 4 * PRINT_LAYER, mz - h, mx + h, floor, mz + h)
    octagon = common(big_square, BRepBuilderAPI_Transform(big_square, turn, True).Shape())
    # Bridge steps for the 3 carrier screw head seats (a 6 mm counterbore narrowing to a 3.4 mm
    # hole at CARRIER_SCREW_SEAT_Y): a 1-layer slot, then a 1-layer square, then the round hole.
    sh, seat = CARRIER_SCREW_BRIDGE_HALF, CARRIER_SCREW_SEAT_Y
    screw_steps = []
    for x, z in CARRIER_SCREWS:
        if x > CARRIER_MIRROR_X:
            screw_steps.append(box(x - sh, seat - PRINT_LAYER, z - 2.6, x + sh, seat + 0.05, z + 2.6))
            screw_steps.append(box(x - sh, seat - 2 * PRINT_LAYER, z - sh, x + sh, seat + 0.05, z + sh))
    pocket = fuse_many([fuse_many([pocket, step1, square, octagon])] +
                       [ycyl(x, z, hr, under - 1, under + hd) for x, z in MOTOR_BOLTS] +
                       screw_steps)
    # One fuse for each guide solid. As one compound, the fuse can lose the plate. As one fuse with
    # all the solids, the left carrier did not end when the bearings are less than 10.67 mm from the
    # motor axis (more than 20 minutes; one at a time takes 0.1 s).
    c = plate
    for guide in core:
        c = fuse_many([c, guide])
    # The pocket is cut after the guides are on. The guides go GUIDE_INTO_PLATE into the plate, and
    # fused after this cut they filled the bridge steps again with slivers 0.2 mm wide.
    c = cut(c, pocket)
    # A heat-set insert for the bolt of each bearing, set from the bearing side, and a hole behind it
    # for the end of the bolt. The hole ends 4 layers below the pocket of the motor boss, so 3 layers
    # stay between it and the bridge slot. A hole into that pocket gave a mesh with open edges.
    for x, z in IDLERS:
        c = cut(c, fuse_many([insert_pocket(x, z, IDLER_Y[1], 1),
                              ycyl(x, z, IDLER_BOLT_R, IDLER_Y[1] + INSERT_DEPTH - 0.01, top - BOSS_POCKET[1] - 4 * PRINT_LAYER)]))
    parts = [p for p in solids(c) if volume(p) > 1.0]
    if len(parts) != 1:
        raise SystemExit(f"motor carrier: {len(parts)} solids after the motor drop")
    # A fuse can give one solid and still lose the plate: the guides alone are much smaller.
    if volume(parts[0]) < 0.9 * volume(plate):
        raise SystemExit(f"motor carrier: {volume(parts[0]):.0f} mm3, less than its plate ({volume(plate):.0f} mm3)")
    # The collars of the channel parts go on after the cut of the pocket, one at a time. As more
    # solids of the guides, before the cut, the fuse left them as separate solids (2026-11-29).
    c = parts[0]
    for u, v in guide_mounts():
        fused = [p for p in solids(fuse_many([c, guide_collar(u, v)])) if volume(p) > 1.0]
        if len(fused) != 1:
            raise SystemExit(f"motor carrier: {len(fused)} solids with the collar at ({u}, {v})")
        c = fused[0]
    # The insert pockets of the mounts end INSERT_DEPTH from the face of the collar: 1.8 mm below the motor.
    c = cut(c, fuse_many([insert_pocket(*guide_uv(u, v), under - GUIDE_COLLAR_H, +1) for u, v in guide_mounts()]))
    parts = [p for p in solids(c) if volume(p) > 1.0]
    if len(parts) != 1:
        raise SystemExit(f"motor carrier: {len(parts)} solids with the inserts of the channel parts")
    return parts[0]


def _mass(s):
    """(volume, centre of mass) of a shape."""
    p = GProp_GProps()
    BRepGProp.VolumeProperties_s(s, p)
    c = p.CentreOfMass()
    return p.Mass(), np.array([c.X(), c.Y(), c.Z()])


def make_carriers(left_carrier, right_carrier, core):
    """{"left_motor_carrier", "right_motor_carrier"}. The left carrier is the mirror image of the
    right one about CARRIER_MIRROR_X: make_carrier() on the upstream left carrier, with the mirror
    image of the core, failed in the cut of the boss pocket (2026-11-29). So this stops if the
    upstream left carrier is not the mirror image of the upstream right carrier."""
    (lv, lc), (rv, rc) = _mass(left_carrier), _mass(mirror_x(right_carrier))
    if abs(lv - rv) > 0.5 or np.abs(lc - rc).max() > 0.005:
        raise SystemExit(f"the upstream left carrier is not the mirror image of the right one: {lv:.1f} and {rv:.1f} mm3, centres {lc} and {rc}")
    right = make_carrier(right_carrier, core)
    return {"left_motor_carrier": mirror_x(right), "right_motor_carrier": right}


def carrier_assemblies(others):
    """[left, right]: each motor carrier with its 2 channel parts, as one compound, for checks and
    pictures of the parts around the carriers."""
    parts = belt_guide_parts()
    carriers = make_carriers(*find_carriers(others), parts["core"])
    modules = [guide_module(kind, parts[kind]) for kind in ("in", "out")]
    return [compound([carriers["left_motor_carrier"]] + [mirror_x(m) for m in modules]),
            compound([carriers["right_motor_carrier"]] + modules)]


def is_pulley_spacer(s):
    """The upstream pulley spacer: a fork of 3 mm that the STEP shows between the left motor and the
    place of its pulley. It sets the pulley 3 mm from the motor in the main build. This variant does
    not use it: the pulley goes down on the shaft, to 1.0 mm from the boss (CARRIER_PLATE_EXTRA)."""
    return _matches(bbox(s), (29.8, 3.0, 21.9), 0.2)


def is_motor_part(s):
    """True for the upstream solids of a motor unit (motor, shaft, pulley, screws), which move with MOTOR_DROP."""
    if is_pulley_spacer(s):
        return False
    x0, y0, z0, x1, y1, z1 = bbox(s)
    if y0 < 23.5 or abs(y0 - 27.3) < 0.2:      # below the motor shaft, or a carrier (the STEP has 3 of them)
        return False
    xc, zc = (x0 + x1) / 2, (z0 + z1) / 2
    mx, mz = MOTOR_XZ
    return abs(zc - mz) < 28 and (abs(xc - mx) < 22 or abs(xc - (2 * CARRIER_MIRROR_X - mx)) < 22)


def lower_motors(others):
    """(solids, mask): the upstream solids with both motor units moved toward the wall, in the same
    order, and which of them moved. The pulley moves by MOTOR_DROP. The motor moves farther, until
    its face lies on the carrier plate: the pulley is then on the boss of the motor."""
    mask = [is_motor_part(s) for s in others]
    sink = MOTOR_SEAT_Y - MOTOR_DROP - (CARRIER_PLATE_TOP_Y + CARRIER_PLATE_EXTRA)
    def drop(s):
        b = bbox(s)
        pulley = abs(b[1] - MOTOR_DROP - PULLEY_Y[0]) < 0.05 and abs(b[4] - MOTOR_DROP - PULLEY_Y[1]) < 0.05
        return MOTOR_DROP if pulley else MOTOR_DROP + sink
    return [translate(s, dy=-drop(s)) if m else s for s, m in zip(others, mask)], mask


def zprism(points, z0, z1):
    """A polygon of (x, y) points, extruded along z."""
    poly = BRepBuilderAPI_MakePolygon()
    for x, y in points:
        poly.Add(gp_Pnt(x, y, z0))
    poly.Close()
    return BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(poly.Wire()).Face(), gp_Vec(0, 0, z1 - z0)).Shape()


def homing_ear():
    """The right homing ear: a pad with a heat-set insert for the thumb screw, on a 45 degree rib."""
    sx, sz = HOMING_STOP_XZ
    z0, z1 = HOMING_EAR_Z
    top, t, xe, r, c = HOMING_EAR_TOP_Y, HOMING_EAR_T, HOMING_EAR_X1, HOMING_EAR_CORNER_R, HOMING_EAR_CHAMFER
    xr = SIDE_WALL_FACE_X - HOMING_EAR_ROOT
    ear = zprism([(xr, top), (xe - c, top), (xe, top - c), (xe, top - t), (xr, top - t - (xe - xr))], z0, z1)
    ya, yb = top - t - (xe - xr) - 1.0, top + 1.0
    plan = fuse_many([box(xr - 1.0, ya, z0, xe - r, yb, z1), box(xr - 1.0, ya, z0 + r, xe, yb, z1 - r),
                      ycyl(xe - r, z0 + r, r, ya, yb), ycyl(xe - r, z1 - r, r, ya, yb)])   # round outer corners
    ear = common(ear, plan)
    # the end of a long thumb screw goes through the hole below the insert and out of the rib
    hole = ycyl(sx, sz, HOMING_SCREW_HOLE_R, top - t - (xe - sx) - 3.0, top - INSERT_DEPTH + 0.01)
    return cut(ear, fuse_many([insert_pocket(sx, sz, top, -1), hole]))


def homing_ears(b):
    """The bottom part with new homing ears in place of the upstream ears."""
    x0, x1, z0, z1 = HOMING_EAR
    for mirror in (False, True):
        a, c = _side(x0, x1, mirror)
        zone = box(a, -BIG, z0, c, BIG, z1)
        if volume(common(b, zone)) < 100.0:
            raise SystemExit("homing ear not found")
        ear = homing_ear()
        b = fuse_many([cut(b, zone), mirror_x(ear) if mirror else ear])
    return b


def belt_paths(mirror, slot):
    """The two belt strands at one motor, as boxes: the strand on the inner side of the pulley, up to
    the top edge, and the strand below the pulley, out to the side. slot=True gives the slots to
    cut through the top rim and the side wall of the bottom part."""
    mx, mz = MOTOR_XZ
    w = BELT_SLOT_W if slot else BELT_T
    y0, y1 = BELT_SLOT_Y if slot else BELT_Y
    xa, zb = mx - BELT_PITCH_R, mz + BELT_PITCH_R
    if slot:
        up = (xa - w / 2, xa + w / 2, TOP_RIM_Z[0], mz)       # the rim, and all that is in the way inside
        side = (mx, SIDE_WALL_X[1], zb - w / 2, zb + w / 2)
    else:
        up = (xa - w / 2, xa + w / 2, TOP_RIM_Z[0], mz)
        side = (mx, SIDE_WALL_X[1], zb - w / 2, zb + w / 2)
    out = []
    for x0, x1, z0, z1 in (up, side):
        x0, x1 = _side(x0, x1, mirror)
        out.append(box(x0, y0, z0, x1, y1, z1))
    if slot:
        # round mouths on the outer faces: a box over the mouth, less one cylinder on each side
        r = SLOT_MOUTH_R
        fx = lambda x: 2 * CARRIER_MIRROR_X - x if mirror else x
        zf, xf = TOP_RIM_FACE_Z, SIDE_WALL_FACE_X
        a0, a1 = _side(xa - w / 2 - r, xa + w / 2 + r, mirror)
        mouth = box(a0, y0, zf - 1.0, a1, y1, zf + r)
        for x in (xa - w / 2 - r, xa + w / 2 + r):
            mouth = cut(mouth, ycyl(fx(x), zf + r, r, y0 - 1, y1 + 1))
        out.append(mouth)
        b0, b1 = _side(xf - r, xf + 1.0, mirror)
        mouth = box(b0, y0, zb - w / 2 - r, b1, y1, zb + w / 2 + r)
        for z in (zb - w / 2 - r, zb + w / 2 + r):
            mouth = cut(mouth, ycyl(fx(xf - r), z, r, y0 - 1, y1 + 1))
        out.append(mouth)
    return out


def find_carriers(others):
    """(left, right) motor carriers among the upstream solids, by their 64.2 x 22.0 x 52.3 mm box."""
    found = sorted((s for s in others if _matches(bbox(s), (64.2, 22.0, 52.3))), key=lambda s: bbox(s)[0])
    if len(found) != 2:
        raise SystemExit(f"expected 2 motor carriers in the STEP, found {len(found)}")
    return found


def carrier_in_plate_axes(c):
    """Move a carrier so that its bounding box is centred on the origin, as the upstream plate mesh
    ("black parts.3mf") has it. The carrier is turned over first, so the
    upstream bed rotation puts the top of its plate on the bed."""
    t = gp_Trsf()
    t.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), np.pi)
    c = BRepBuilderAPI_Transform(c, t, True).Shape()
    x0, y0, z0, x1, y1, z1 = bbox(c)
    return translate(c, -(x0 + x1) / 2, -(y0 + y1) / 2, -(z0 + z1) / 2)


def modify_cover(cover):
    """The STEP cover, made to fit the mks-dlc32 bottom."""
    c = stretch(cover, 0, COVER_WIDEN_X[0], -COVER_WIDEN_D)
    c = stretch(c, 0, COVER_WIDEN_X[1], COVER_WIDEN_D)
    c = shorten(c, 2, COVER_SHORTEN_Z0, COVER_SHORTEN_DZ)
    # Close the old port window in the left wall with the wall's own section.
    wx0, wx1, wz0, wz1, wy1 = COVER_WINDOW
    wx0, wx1 = wx0 - COVER_WIDEN_D, wx1 - COVER_WIDEN_D
    wall = common(c, box(wx0, PLATE_TOP_Y - 1, wz1, wx1, wy1, wz1 + 1.0))
    faces = []
    ex = TopExp_Explorer(wall, TopAbs_FACE)
    while ex.More():
        f = TopoDS.Face_s(ex.Current())
        fb = bbox(f)
        if abs(fb[2] - wz1) < 1e-4 and abs(fb[5] - wz1) < 1e-4:
            faces.append(BRepPrimAPI_MakePrism(f, gp_Vec(0, 0, wz0 - wz1)).Shape())
        ex.Next()
    if not faces:
        raise SystemExit("cover: no wall section found above the old port window")
    c = fuse_many([c] + faces)
    c = cut(c, box(*(COVER_LEDGE[i] for i in (0, 2, 4, 1, 3, 5))))
    # The lower screw tubes: the widening put them at the new x, 6.2 mm below the new screws.
    r = COVER_TUBE_R
    ty0, ty1 = COVER_TUBE_Y
    py0, py1 = COVER_PLATE_Y
    for x, z in CORNER_SCREWS[:2]:
        z_old = z - 6.2
        tube = common(c, ycyl(x, z_old, r, COVER_TUBE_END_Y, ty1))
        c = cut(c, ycyl(x, z_old, COVER_TUBE_CUT_R, COVER_TUBE_END_Y, ty1))
        c = fuse_many([c, ycyl(x, z_old, r - 1.5, py0 - 0.01, py1)])   # fill the old hole in the plate
        c = fuse_many([c, translate(tube, dz=z - z_old)])
        c = cut(c, ycyl(x, z, COVER_HEAD_HOLE_R, py0 - 0.5, py1 + 0.1))  # the new hole for the head
    # Move the OLED window, its 4 corner studs and its 2 screen-holder screw bosses down (+z) to
    # just above the PD pocket rim. Both old and new patches sit in plain plate above BASE_STRETCH_Z.
    ox0, ox1, oz0, oz1 = OLED_PATCH
    oled_patch = common(c, box(ox0, 20.0, oz0, ox1, py1 + 1.0, oz1))
    c = cut(c, box(ox0, 20.0, oz0, ox1, py1 + 1.0, oz1 + OLED_SHIFT_Z))
    c = fuse_many([c, box(ox0, py0, oz0, ox1, py1, oz0 + OLED_SHIFT_Z), translate(oled_patch, dz=OLED_SHIFT_Z)])
    # Replace the 2 small upstream OLED bosses (2 mm tall, 3.2 mm holes) with 3 mm tall r = 4.1 mm
    # M3 heat-set insert bosses, and beef up the free sides of the 2 PD clamp bosses for M3 inserts.
    bx0, bx1 = OLED_OLD_BOSS_X
    c = cut(c, fuse_many([box(bx0, 20.0, bz0 + OLED_SHIFT_Z, bx1, py0, bz1 + OLED_SHIFT_Z) for bz0, bz1 in OLED_OLD_BOSS_ZS]))
    old_oled_fills = [ycyl(x, z + OLED_SHIFT_Z, 1.45, py0 - 0.05, py0 + 2.05) for x, z in OLED_OLD_HOLE_XZ]
    new_oled_bosses = [ycyl(x, z, OLED_INSERT_BOSS_R, COVER_INSERT_FACE_Y, py0 + 0.05) for x, z in OLED_SCREWS]
    p = PD_CLAMP_BOSS_PAD
    pd_boss_pads = [
        box(27.8 - p, COVER_INSERT_FACE_Y, 0.6873 - p, 34.8, py0 + 0.05, 7.6873),
        box(55.2, COVER_INSERT_FACE_Y, 0.6873 - p, 62.2 + p, py0 + 0.05, 7.6873),
    ]
    old_pd_fills = [ycyl(x, z, 1.75, COVER_INSERT_FACE_Y, py0 + 0.05) for x, z in PD_CLAMP_SCREWS]
    c = fuse_many([c] + old_oled_fills + new_oled_bosses + pd_boss_pads + old_pd_fills)
    c = cut(c, fuse_many([insert_pocket(x, z, COVER_INSERT_FACE_Y, +1, CORNER_INSERT_DEPTH)
                          for x, z in PD_CLAMP_SCREWS + OLED_SCREWS]))
    c = stretch(c, 1, COVER_RAISE_Y, COVER_RAISE)
    # Top-wall notch for the DC barrel plug + USB (open at the wall's lower edge: prints cleanly and
    # lets the cover drop over plugged cables).
    x0, x1 = (BOARD_X0 + BOARD_L + xs for xs in POWER_USB_OPENING_XS)
    c = cut(c, box(x0, PLATE_TOP_Y - 1, TOP_WALL_Z[0], x1, POWER_USB_OPENING_TOP, TOP_WALL_Z[1]))
    # Enlarge the two motor-wire exit notches at the motor-facing edge of the cover plate.
    ny0, ny1 = py0 + COVER_RAISE - 0.1, py1 + COVER_RAISE + 0.5
    nz0, nz1 = MOTOR_WIRE_NOTCH_Z
    c = cut(c, fuse_many([box(nx0, ny0, nz0 - 0.5, nx1, ny1, nz1) for nx0, nx1 in MOTOR_WIRE_NOTCH_XS]))
    # Clear the PCB: the corner screws are 4.4 mm outside the board edge, inside the tube radius.
    m = PCB_CLEARANCE
    c = cut(c, box(BOARD_X0 - m, PLATE_TOP_Y, BOARD_Z0 - m, BOARD_X0 + BOARD_L + m, BOSS_TOP_Y + BOARD_T + m,
                   BOARD_Z0 + BOARD_W + m))
    parts = sorted(solids(c), key=volume, reverse=True)
    if len(parts) != 1:
        raise SystemExit(f"cover: {len(parts)} solids, the largest {volume(parts[0]):.0f} mm3, the next {volume(parts[1]):.1f} mm3")
    return parts[0]


def heatsink_centres_x():
    """x of each used driver heatsink in the Mural frame (the board STEP x + BOARD_L)."""
    return [BOARD_X0 + BOARD_L + sum(DRIVER_SOCKETS_XS[s]) / 2 for s in USED_SOCKETS]


def add_cover_vents(cover):
    """Convection slots through the cover plate: lower inlets flanking the PD pocket, and upper
    outlets above each driver heatsink. Call it after BASE_STRETCH. Each slot must cut only the
    plate: a slot that also cut a rib or a tube would remove more than its plate volume."""
    py0, py1 = (y + COVER_RAISE for y in COVER_PLATE_Y)
    length, width = VENT_SLOT
    groups = [(xc, VENT_INLET_Z) for xc in VENT_INLET_X] + [(xc, VENT_OUTLET_Z) for xc in heatsink_centres_x()]
    slots = []
    for xc, zc in groups:
        for i in range(VENT_SLOTS):
            z = zc + (i - (VENT_SLOTS - 1) / 2) * VENT_PITCH
            slots.append(box(xc - length / 2, py0 - 0.01, z - width / 2, xc + length / 2, py1 + 0.01, z + width / 2))
    plate_only = length * width * (py1 - py0)
    for slot in slots:
        removed = volume(common(cover, slot))
        if abs(removed - plate_only) > 0.05:
            raise SystemExit(f"cover vent at {bbox(slot)}: cuts {removed:.2f} mm3, the plate alone is {plate_only:.2f} mm3")
    return cut(cover, fuse_many(slots))


def place_others(others):
    """Upstream components to clear, moved like the part they're mounted on."""
    keep = []
    for s in others:
        x0, y0, z0, x1, y1, z1 = bbox(s)
        if any(x0 >= X0 and y0 >= Y0 and z0 >= Z0 and x1 <= X1 and y1 <= Y1 and z1 <= Z1
               for X0, Y0, Z0, X1, Y1, Z1 in DROPPED_COMPONENT_BOXES.values()):
            continue  # replaced by the DLC32
        if _matches((x0, y0, z0, x1, y1, z1), (17.74, 3.51, 24.0), 0.2):
            continue  # replaced by screen_holder() for the M3 heat-set insert bosses
        if x1 < -5 or x0 > 95 or y0 > 32 or z1 < -80 or z0 > 13:
            continue  # not near the board bay
        if z0 > COVER_SHORTEN_Z0:
            s = translate(s, dz=-COVER_SHORTEN_DZ)   # mounted in the top of the cover (PD trigger and clamp)
        X0, Y0, Z0, X1, Y1, Z1 = OLED_BOX
        in_oled = x0 >= X0 and y0 >= Y0 and z0 >= Z0 and x1 <= X1 and y1 <= Y1 and z1 <= Z1
        if y0 >= COVER_RAISE_Y:
            s = translate(s, dy=COVER_RAISE)         # mounted on the cover plate (PD trigger, clamp and OLED)
        if in_oled:
            if y0 < OLED_PIN_CUT_Y < y1 and x1 - x0 < 1.0:
                s = common(s, box(X0, OLED_PIN_CUT_Y + COVER_RAISE, Z0, X1, Y1 + COVER_RAISE, Z1))   # an OLED pin, cut flush
            s = translate(s, dz=OLED_SHIFT_Z)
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
ALLOWED_CONTACT = {("PCB", "bottom (new)")}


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
            # Only target material within the clearance of the piece's box can clash. Cropping the
            # target to that zone first keeps the queries small: the mks-dlc32 bottom is a sewn
            # mesh with about 11,000 faces. No material in the zone means the clearance is met.
            # This also rules out the false zero gaps that the distance query reports on some
            # small SMD solids of the board STEP.
            m = CLEARANCE_MIN
            zone = box(eb[0] - m, eb[1] - m, eb[2] - m, eb[3] + m, eb[4] + m, eb[5] + m)
            local = common(zone, tshape)
            if volume(local) <= 1e-6:
                continue
            inter = common(eshape, local)
            ov = volume(inter)
            d = BRepExtrema_DistShapeShape(eshape, local)
            gap = d.Value() if d.IsDone() else float("nan")
            if (ename, tname) in ALLOWED_CONTACT and ov < 1e-3:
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
        "end": (np.array([1, 0, 0]), np.array([0, 1, 0]), np.array([0, 0, 1])),     # from +z: the top wall, plate at the bottom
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
    os.makedirs(IMAGES, exist_ok=True)
    os.makedirs(STL_OUT, exist_ok=True)
    bottom, cover, others = load_sources()
    others, motor_mask = lower_motors(others)
    import pen_lift   # imports this module, so it cannot be imported at the top

    print("Loading the mks-dlc32 bottom + modifying it...")
    new_bottom = modify_bottom(load_bottom_base())
    print("Adding the horn-lift pen mechanism...")
    new_bottom = pen_lift.modify_bottom(new_bottom)
    print("Cutting the belt slots...")
    new_bottom = cut(new_bottom, fuse_many(belt_paths(False, True) + belt_paths(True, True) + [guide_room(False), guide_room(True)]))
    new_bottom = homing_ears(new_bottom)
    if len([p for p in solids(new_bottom) if volume(p) > 1.0]) != 1:
        raise SystemExit("the bottom part is not one solid after the motor drop")
    holder = pen_lift.make_holder(others[pen_lift.PEN_HOLDER])
    print("Widening + shortening the cover...")
    new_cover = modify_cover(cover)
    print("Placing upstream components + building board envelope...")
    comps = place_others(others)
    env = make_envelope()
    print("Making the PD adapter, OLED screen holder, and servo clamp...")
    adapter = pd_adapter()
    pd_clamp = [s for s in comps if _matches(bbox(s), (34.4, 4.85, 7.0), 0.1)]
    if len(pd_clamp) != 1:
        raise SystemExit(f"PD adapter: {len(pd_clamp)} solids look like the PD clamp")
    for name, part in (("cover", new_cover), ("PD clamp", pd_clamp[0])):
        if volume(common(adapter, part)) > 0.01:
            raise SystemExit(f"the PD adapter overlaps the {name}")
    if len(list(solids(adapter))) != 1:
        raise SystemExit("the PD adapter is not one solid")
    sh = screen_holder()
    if len(list(solids(sh))) != 1:
        raise SystemExit("the screen holder is not one solid")
    if volume(common(sh, new_cover)) > 0.01:
        raise SystemExit("the screen holder overlaps the cover")
    for s in comps:
        if volume(common(sh, s)) > 0.01:
            raise SystemExit(f"the screen holder overlaps an OLED component at {bbox(s)}")
    sc = servo_clamp()
    if len(list(solids(sc))) != 1:
        raise SystemExit("the servo clamp is not one solid")
    servo_all = compound([others[i] for i in pen_lift.SERVO])
    for name, part in (("bottom", new_bottom), ("cover", new_cover), ("MG90S servo", servo_all)):
        if volume(common(sc, part)) > 0.01:
            raise SystemExit(f"the servo clamp overlaps the {name}")

    print("Making the base longer...")
    new_bottom = stretch(new_bottom, 2, BASE_STRETCH_Z, BASE_STRETCH)
    new_cover = stretch(new_cover, 2, BASE_STRETCH_Z, BASE_STRETCH)
    new_cover = add_cover_vents(new_cover)
    for s in comps:
        if bbox(s)[2] < BASE_STRETCH_Z - 0.01 < BASE_STRETCH_Z + 0.01 < bbox(s)[5]:
            raise SystemExit(f"a component crosses the stretch plane: z {bbox(s)[2]:.1f}..{bbox(s)[5]:.1f}")
    comps = [translate(s, dz=BASE_STRETCH) if bbox(s)[2] >= BASE_STRETCH_Z - 0.01 else s for s in comps]
    env = {k: translate(v, dz=BASE_STRETCH) for k, v in env.items()}

    print("Adding the base extension and the roller pockets...")
    new_bottom = add_rollers(new_bottom)
    print("Raising the board standoffs and cutting the cable channel...")
    # The standoffs also fill the old insert holes, from their end. The extension strip of
    # add_rollers covers the end of the channel, so the channel comes after it.
    old_hole_end = PLATE_INSERT_HOLE[0] - PLATE_INSERT_HOLE[1] - 0.05
    stretched_holes = [(x, z + BASE_STRETCH) if z >= BASE_STRETCH_Z else (x, z) for x, z in board_holes()]
    new_bottom = fuse_many([new_bottom] + [ycyl(x, z, BOSS_D / 2, old_hole_end, BOSS_TOP_Y) for x, z in stretched_holes])
    cw, cd, cz0, cz1 = CABLE_CHANNEL
    cx = BOARD_X0 + BOARD_L / 2
    new_bottom = cut(new_bottom, box(cx - cw / 2, PLATE_TOP_Y - cd, cz0, cx + cw / 2, PLATE_TOP_Y + 0.1, cz1))
    print("Cutting the heat-set insert pockets...")
    new_bottom = insert_holes(new_bottom)
    if len([p for p in solids(new_bottom) if volume(p) > 1.0]) != 1:
        raise SystemExit("the bottom part is not one solid with the rollers")

    targets = {
        "bottom (new)": new_bottom,
        "cover (new)": new_cover,
        "PD adapter (new)": translate(adapter, dz=BASE_STRETCH),
        "screen holder (new)": translate(sh, dz=BASE_STRETCH),
        "servo clamp (new)": sc,
    }
    for i, s in enumerate(comps):
        x0, y0, z0, x1, y1, z1 = bbox(s)
        targets[f"component#{i} x[{x0:.0f},{x1:.0f}] y[{y0:.0f},{y1:.0f}] z[{z0:.0f},{z1:.0f}]"] = s
    print(f"Checking {len(env)} envelope blocks against {len(targets)} parts...")
    clashes = check(env, targets)

    left_carrier, right_carrier = find_carriers(others)
    guide_parts = belt_guide_parts()
    new_carriers = make_carriers(left_carrier, right_carrier, guide_parts["core"])
    # The channel parts of both carriers and the heads of their screws, in the upstream STEP axes.
    channel_parts, channel_screws = {}, {}
    for kind in ("in", "out"):
        part, heads = guide_module(kind, guide_parts[kind]), guide_screw_heads(kind)
        for side, place in (("left", mirror_x), ("right", lambda s: s)):
            channel_parts[f"{side}_belt_guide_{kind}"] = place(part)
            channel_screws[f"{side} screws of the belt guide {kind}"] = place(heads)
    screw_end = CARRIER_PLATE_UNDER_Y - GUIDE_PAD_T + 8.0
    if screw_end > CARRIER_PLATE_UNDER_Y - GUIDE_COLLAR_H + INSERT_DEPTH:
        raise SystemExit("an M3 x 8 screw of a belt guide is longer than its insert pocket")
    motor_parts = [x for x, m in zip(others, motor_mask) if m]
    # The shoe uses PULLEY_Y. Stop if the pulley of the model is not there. The STEP has a pulley
    # only on the right motor.
    pulleys = [x for x in motor_parts if abs(bbox(x)[1] - PULLEY_Y[0]) < 0.05 and abs(bbox(x)[4] - PULLEY_Y[1]) < 0.05]
    if len(pulleys) != 1:
        raise SystemExit(f"{len(pulleys)} motor parts are at PULLEY_Y {PULLEY_Y}, not the 1 pulley of the STEP")
    boss_face = CARRIER_PLATE_TOP_Y + CARRIER_PLATE_EXTRA - MOTOR_BOSS[1]
    if abs(boss_face - PULLEY_Y[1]) > 0.05:
        raise SystemExit(f"the boss of the motor is at y {boss_face:.2f}, but the pulley ends at y {PULLEY_Y[1]:.2f}")
    moving = {"left belt strands": compound(belt_paths(True, False)), "right belt strands": compound(belt_paths(False, False)),
              "motors, shafts and pulleys": compound(motor_parts)}
    motor_targets = {"bottom (new)": new_bottom, "cover (new)": new_cover, "servo clamp (new)": sc}
    for i, x in enumerate(others):
        if motor_mask[i] or x is left_carrier or x is right_carrier or i == pen_lift.PEN_HOLDER:
            continue
        y0, y1 = bbox(x)[1], bbox(x)[4]
        if abs(y0 - 27.3) < 0.2 and abs(y1 - 49.3) < 0.2:
            continue  # the STEP has a second version of the left motor carrier in the same place
        if i in pen_lift.NOT_OBSTACLES or is_pulley_spacer(x):
            continue  # upstream parts that this variant does not use
        motor_targets[f"upstream solid #{i}"] = x
    print("Checking the lower motors and the belt strands against the enclosure and the upstream parts...")
    clashes += check(moving, motor_targets)
    for name, c in new_carriers.items():
        # the motors lie on the plates, and the upstream model has screw markers inside them
        ov = volume(common(moving["motors, shafts and pulleys"], c))
        if ov > 1.0:
            clashes.append(Clash("motors, shafts and pulleys", name, ov, 0.0, "overlap with the carrier"))
        # the full carrier, with its plate: it lies on its seats in the bottom, so only an overlap counts
        cb = bbox(c)
        zone = box(cb[0] - 1, cb[1] - 1, cb[2] - 1, cb[3] + 1, cb[4] + 1, cb[5] + 1)
        for tname in ("bottom (new)", "cover (new)", "servo clamp (new)"):
            inter = common(c, common(zone, motor_targets[tname]))
            if volume(inter) > 1e-3:
                ib = bbox(inter)
                where = f"overlap x[{ib[0]:.1f},{ib[3]:.1f}] y[{ib[1]:.1f},{ib[4]:.1f}] z[{ib[2]:.1f},{ib[5]:.1f}]"
                clashes.append(Clash(name, tname, volume(inter), 0.0, where))
    print("Checking the belt guides and the idler bearings...")
    under = box(-BIG, -BIG, -BIG, BIG, CARRIER_PLATE_UNDER_Y - 0.05, BIG)
    guides = {"left belt guides": common(new_carriers["left_motor_carrier"], under),
              "right belt guides": common(new_carriers["right_motor_carrier"], under)}
    guides.update({name.replace("_", " "): part for name, part in channel_parts.items()})
    bearings = {"left idler bearings": idlers(True), "right idler bearings": idlers(False)}
    hanging = dict(guides, **channel_screws, **bearings)
    clashes += check(hanging, dict(motor_targets, **{"pen switch": pen_lift.switch_parts()[0]}))
    clashes += check(guides, moving)
    clashes += check(channel_screws, moving)
    # A channel part lies on its carrier and is 0.4 mm from the bearings (IDLER_GAP), so only an
    # overlap counts here: with its carrier, with the bearings, and with the other part of its side.
    for side in ("left", "right"):
        mine = {name.replace("_", " "): part for name, part in channel_parts.items() if name.startswith(side)}
        others_here = {f"{side} motor carrier": new_carriers[f"{side}_motor_carrier"], f"{side} idler bearings": bearings[f"{side} idler bearings"]}
        names = list(mine)
        for i, name in enumerate(names):
            for tname, t in list(others_here.items()) + [(n, mine[n]) for n in names[i + 1:]]:
                ov = volume(common(mine[name], t))
                if ov > 1e-3:
                    clashes.append(Clash(name, tname, ov, 0.0, "overlap"))
    for name, c in new_carriers.items():
        write_stl(carrier_in_plate_axes(c), os.path.join(STL_OUT, f"{name}.stl"))
    for name, part in channel_parts.items():
        write_stl(guide_on_bed(part), os.path.join(STL_OUT, f"{name}.stl"))

    write_stl(new_bottom, os.path.join(STL_OUT, "bottom.stl"))
    write_stl(new_cover, os.path.join(STL_OUT, "cover.stl"))
    write_stl(pen_lift.upright(holder), os.path.join(STL_OUT, "pen_holder.stl"))
    write_stl(pd_adapter_on_bed(), os.path.join(STL_OUT, "pd_adapter.stl"))
    write_stl(screen_holder_on_bed(), os.path.join(STL_OUT, "screen_holder.stl"))
    write_stl(servo_clamp_on_bed(), os.path.join(STL_OUT, "servo_clamp.stl"))
    print("Checking the pen mechanism...")
    scene = pen_lift.Scene(new_bottom, holder, others)
    pen_lines, pen_worst = pen_lift.check(scene)
    pen_lift.pictures(scene, IMAGES, "pen_lift_", full=False)
    env_all = compound(list(env.values()))
    write_stl(env_all, os.path.join(OUT, "dlc32v21_envelope.stl"), 0.2)

    eb = bbox(new_bottom); cb = bbox(new_cover)
    lines = [
        "MKS DLC32 V2.1 enclosure report",
        f"bottom: upstream mks-dlc32; cover widened {COVER_WIDEN_D} mm each side, {COVER_SHORTEN_DZ} mm shorter",
        f"base: {BASE_STRETCH} mm longer at z {BASE_STRETCH_Z}; the board bay is {BASE_STRETCH} mm higher than the values below",
        f"cover: {COVER_RAISE} mm taller at y {COVER_RAISE_Y}; board standoffs up to y {BOSS_TOP_Y}; cable channel {CABLE_CHANNEL[0]} x {CABLE_CHANNEL[1]} mm",
        f"motors: {MOTOR_DROP} mm closer to the wall; belt centre at y {sum(BELT_Y) / 2:.1f}, {sum(BELT_Y) / 2 + 6.0:.1f} mm from the wall face",
        f"bottom bbox size: {eb[3]-eb[0]:.1f} x {eb[4]-eb[1]:.1f} x {eb[5]-eb[2]:.1f} mm, volume {volume(new_bottom)/1000:.1f} cm3 (STEP bottom {volume(bottom)/1000:.1f})",
        f"cover  bbox size: {cb[3]-cb[0]:.1f} x {cb[4]-cb[1]:.1f} x {cb[5]-cb[2]:.1f} mm, volume {volume(new_cover)/1000:.1f} cm3 (STEP cover {volume(cover)/1000:.1f})",
        f"board holes (x,z): {[(round(x,1), round(z,1)) for x, z in board_holes()]}",
        f"drivers in sockets: {', '.join(USED_SOCKETS)}",
        "idler bearings: %.2f mm from the motor axis, %.2f mm to the back of the belt" % (abs(IDLER_DIST), IDLER_BELT_GAP),
        "belt guides: the tunnel (in) and the hook channel (out) are separate parts, each on 2 collars with M3 inserts and M3 x 8 screws; mounts from the right motor axis: in %s, out %s" % (
            GUIDE_MOUNTS["in"], GUIDE_MOUNTS["out"]),
        "motor: face on the carrier plate (%.1f mm thick), boss in a pocket of %.1f x %.1f mm; M3 x 8 motor bolts" % (
            3.0 + CARRIER_PLATE_EXTRA, 2 * BOSS_POCKET[0], BOSS_POCKET[1]),
        "pulley: on the boss of the motor in the model, 1.0 mm from it on the print (necessary, less than 1.3 mm); shoe y %.1f to %.1f, %.1f mm from the flange and %.1f mm from the hub" % (
            SHOE_Y[0], SHOE_Y[1], SHOE_Y[0] - (PULLEY_Y[0] + 1.0), PULLEY_Y[0] + 8.0 - SHOE_Y[1]),
        "PD adapter: frame %.2f x %.2f x %.1f mm for a PCB of %.2f x %.2f x %.2f mm" % (
            (PD_POCKET_X[1] - PD_POCKET_X[0] - 2 * PD_FRAME_FIT, PD_POCKET_Z[1] - PD_POCKET_Z[0] - 2 * PD_FRAME_FIT, PD_FRAME_H) + PD_PCB),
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
    lines += ["", "STL meshes (open edges, non-manifold edges; a closed mesh has 0 and 0):"]
    for name in sorted(os.listdir(STL_OUT)):
        if name.endswith(".stl"):
            lines.append("  %-26s %3d %3d" % ((name,) + stl_edge_defects(os.path.join(STL_OUT, name))))
    lines += ["", ""] + pen_lines
    report = "\n".join(lines)
    with open(os.path.join(OUT, "report.txt"), "w", encoding="utf-8") as f:
        f.write(report + "\n")
    print(report)
    return 1 if clashes or pen_worst > 0.05 else 0


if __name__ == "__main__":
    sys.exit(main())
