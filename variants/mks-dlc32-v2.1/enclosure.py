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
  * Has no cover: the board is open. The 4 corner pads that held the screws of a cover are cut
    off at the plate (CORNER_PADS).
  * Puts the OLED above the strip of plate below the board, between a printed screen holder and a
    printed bezel on 2 posts with M3 heat-set inserts (OLED_*). A JST plug on its pins, behind
    it, connects it to the board's I2C header J2.
  * Holds the barrel plug of the power cable in a printed clip on a post with 1 M3 heat-set
    insert (DC_*, CABLE_CLIP_*). The cable has a USB-C socket with a PD trigger at its other end.
  * Opens the pen guide bore and slot (PEN_GUIDE_GROW) and cuts 1.6 mm servo pilot holes
    (SERVO_POSTS). These sizes were tested in PETG HF with a servo rig for the upstream gear and
    rack (2026-11-22/23). That rig is no longer in the repository.
  * Adds the horn-lift pen mechanism from pen_lift.py: a new pen holder (output/stl/pen_holder.stl), and a
    cone seat and a switch mount in the bottom. The stock servo horn drives the holder, so the
    build has no spur gear and no spring.
  * Makes the base BASE_STRETCH longer between the board and the servo, so the servo and its cable
    have room below the motor connectors of the board. The bottom is split at one plane and the gap
    is filled with its cross-section. The board bay and everything in it move up by the same
    amount; the servo, the pen and the motors stay where they are.
  * Moves both motors MOTOR_DROP toward the wall, so the belts leave the bot 28 mm from the plate:
    the belt guides are under the carrier plates, and the bottom part has belt slots. The reason is
    the stiffness of the belt over its edge (README.md, "Motors closer to the wall").
  * Builds the board envelope from Makerbase's V2.1 STEP model, adds the stepstick drivers,
    heatsinks and plug keep-outs, and checks it for interference against the new parts, the OLED
    and every other upstream component near the board (servo, ...).
  * Exports STLs, 2 pictures of the pen mechanism and a text report into output/stl/ (parts to print), images/ (the pictures of the README) and check/ (the report).

Run:  uv run variants/mks-dlc32-v2.1/enclosure.py   (the first run downloads the board STEP and parses the 40 MB
                                 upstream STEP, about 2 min; both are cached in .cache)

Coordinates (upstream STEP frame): x = across the bot (pen centre at x=45), y = height away from
the wall (bottom plate top at y=-3), z = vertical on the wall (+z = down, away from the belt pins: the top rim is at z -134).

Board placement, as on the upstream mks-dlc32 bottom: the board lies flat, 90 mm side along x
(across the bot), 70 mm side along z, parts facing away from the wall. The DC/USB/SD edge faces
down on the wall (+z), the motor-connector edge faces the motors, and the ESP32/EXP end is at x = 90.
Drivers go in the X and Z sockets, as upstream. The DC plug, a USB plug and the SD card come out
over the strip of plate below the board, so the OLED posts, the OLED plug and the cable clip leave their paths
free (PLUG_PATHS).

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
# The groove on the centre line of the board, from 5 mm past its motor edge to 3.2 mm past its lower
# edge, so the wires of the OLED can go into it there: width, depth (it leaves a floor of 1 mm), and
# its z range after BASE_STRETCH.
CABLE_CHANNEL = (10.0, 2.0, -60.5, 17.7)

# The build has no cover. The 4 corner pads of the mks-dlc32 bottom (4 mm radius, up to y 0) held
# the screws of a cover. Each pad has a web to the nearest board standoff. The pad and its web are
# cut off at the plate, CORNER_PAD_CUT_R from the line between their centres, and the standoff stays.
# A cut of the pad alone left the web with 2 knife-edge tips. The upstream insert hole of the pad,
# which goes 2.4 mm into the plate, is filled. (x, z) before BASE_STRETCH.
CORNER_PADS = [(-4.4, -64.3), (94.4, -64.3), (-4.4, 4.1), (94.4, 4.1)]
CORNER_PAD_CUT_R = 4.2

# The OLED (0.91 inch, 128 x 32) stands above the strip of plate below the board (BASE_EXTENSION),
# with its glass toward the viewer and its 4 pins at the left (-x) end, as it was in the upstream
# cover. So the text is upright with no change of the display rotation in the firmware.
# A 4-pin JST plug goes on the header behind the PCB, and its wires bend toward the board. The plug
# with its bent wires reaches OLED_PLUG_DEPTH behind the face of the glass (caliper, 2026-11-29),
# and the glass is OLED_PLUG_ROOM above the plate.
# The OLED lies between 2 printed parts on 2 posts of the bottom, each with an M3 heat-set insert:
# the screen holder behind it, with a pad under each bare rail of the PCB, and the bezel in front
# of it, with a rim around the PCB. An M3 x 12 screw goes through both parts at each post. The bezel
# stands on the holder and the holder on the posts, so the screws cannot press on the glass.
# The posts are at the right of the SD card path, and the pins are between the paths of the USB plug
# and of the SD card (PLUG_PATHS), so the plug hangs clear of both. The SD card goes under the OLED.
# Values after BASE_STRETCH. The module sizes are those of the upstream STEP, not measured.
OLED_PCB = (38.3, 12.1)             # length along x and width along z
OLED_T = 2.57                       # from the back of the PCB to the face of the glass
OLED_XZ = (65.95, 29.85)            # centre of the PCB. Its left end is at x 46.8: the room for the plug (OLED_PLUG) is 2.9 mm from each path.
OLED_PLUG_ROOM = 20.0               # from the plate to the face of the glass
OLED_PLUG_DEPTH = 15.0              # the plug with its bent wires, from the face of the glass (caliper)
# The room for the plug, across and along the row of pins, centred on the row. The header is taken as
# a JST XH (2.5 mm pitch, the JST that fits the 2.54 mm holes): 5.75 x 12.4 mm, with its pins 2.35 mm
# from one long side and 3.4 mm from the other. Which side is not known, so the room has 3.4 mm each
# way. NOT MEASURED on the user's OLED. The room goes 1.8 mm past the pin end of the PCB and 0.15 mm
# past its long edges, behind the rim of the bezel.
OLED_PLUG = (6.8, 12.4)
OLED_FIT = 0.25                     # room around the PCB in the rim of the bezel, each side
OLED_GLASS_ROOM = 0.2               # between the glass and the bezel
OLED_POSTS = [(75.0, 19.3), (75.0, 40.4)]   # 0.7 mm below the board and 1.5 mm at the right of the SD card path; the PCB is between them
OLED_POST_R = 4.1                   # 1.7 mm wall (4 perimeters) at the mouth of the insert pocket
OLED_FIN_T = 2.4                    # a fin between the 2 posts, up to their tops
OLED_HOLDER_T = 3.0
OLED_HOLDER_PAD = 0.43              # the pads stand this far above the holder, as upstream: the holder is clear of the back of the PCB
OLED_HOLDER_BAR = 2.5               # width of the 2 bars of the holder outside the long edges of the PCB
OLED_RAILS = [(11.73, 16.15), (25.05, 29.47)]   # the 2 bare strips on the back of the PCB, from its left end (the pads of the upstream screen holder)
OLED_BEZEL_T = 2.0                  # with the spacer (3.2) and the holder: M3 x 12 screws have 3.8 mm in the insert
OLED_RIM = (1.6, 2.2)               # wall (4 lines of 0.4 mm) and height of the rim around the PCB. It ends 0.57 mm before the back of the OLED of the STEP (0.51 mm before the back face of its PCB: the other 0.06 mm are solder pads), so it is clear of a plug body that goes past the edge of the PCB, and it holds 0.6 mm of the edge. With 2.0 it held 0.4 mm.
OLED_PINS = (0.33, 2.87, 10.16)     # the row of 4 pins (STEP): from the left end of the PCB to its start and end, and its length along z, centred on the PCB
OLED_PIN_RELIEF = (0.5, 1.0)        # a recess in the inner face of the bezel over the pins, this much around the row and this deep: the pins come through the PCB, and their solder joints end at the height of the glass
OLED_SCREW_HOLE_R = 1.75
OLED_WINDOW = (6.05, 29.85, 9.3)    # the window of the upstream cover: from the left end of the PCB to its start and end, and its height, centred on the PCB

# Power: a cable with a USB-C socket and a PD trigger at one end, and a 5.5 x 2.1 mm barrel plug at
# the other (Amazon "USB-C Type C Female PD to DC 5.5x2.1mm"). The plug goes into the DC jack and
# the cable hangs down from the bot. A clip holds the handle of the plug, so the pull of the cable
# goes into the bottom part and not into the jack. The clip is a ring with a slit and 2 tabs. It
# lies on a post with 1 M3 heat-set insert at the left of the plug: at the right is the path of the
# USB plug. The screw closes the slit, and the ring grips the handle.
# The handle is NOT MEASURED: the cable arrives on 2026-12-01, and DC_PLUG_HANDLE_D is from the photo
# of the listing. Only the clip depends on the diameter, so only the clip must be printed again.
DC_JACK = (20.22, 9.65, 18.3)       # the bore of the jack in the board STEP: axis x and y, and the face of the jack, after BASE_STRETCH
DC_PLUG_HANDLE_D = 10.5             # diameter of the handle of the plug: an estimate
CABLE_CLIP_FIT = 0.3                # the bore of the open clip is this much larger than the handle
CABLE_CLIP_WALL = 2.0               # of the ring
# The slit between the 2 tabs. The screw is 5.6 mm outside the ring, so the tabs bend, and the slit
# closes less at the ring than at the screw: about 0.58 of it. With the tabs together the bore is
# then 0.46 mm smaller, and the ring grips handles from 10.35 to 10.7 mm. With a slit of 1.0 the ring
# did not reach a handle of 10.5 mm.
CABLE_CLIP_SLIT = 2.5
CABLE_CLIP_TAB = 2.0                # thickness of each tab
CABLE_CLIP_Z = (21.0, 29.0)         # the clip starts 2.7 mm from the face of the jack
# The post does not move with DC_PLUG_HANDLE_D: the tabs of the clip span the distance. With a handle
# of 10.5 mm the ring is 0.5 mm from the ear on the post. A ring for 11.5 mm joins the ear, and is
# 0.6 mm from the post below it. The post is 0.8 mm from the boss of the left lower roller.
CABLE_CLIP_POST_XZ = (8.2, 25.0)
CABLE_CLIP_POST_R = 4.1
CABLE_CLIP_EAR_CHAMFER = 2.5        # on the 2 outer corners of the ear: no overhang above 45 degrees on the bed, and 0.85 mm to the boss of the left lower roller
CABLE_CLIP_INSERT_DEPTH = 7.5       # an M3 x 10 screw has 3.5 mm in the insert with the slit open, and 6 mm with the tabs together
CABLE_CLIP_HOLE_R = 1.75

# M3 tapered heat-set inserts, measured: 5.0 mm at the wide end, 4.2 at the narrow end, 4.0 long.
# The pocket has the same taper, INSERT_GRIP smaller on the diameter, so the cold insert goes in
# about 2 mm and stands upright before the iron pushes it home. This is hole D4 of
# experiments/insert_pocket_test, the best of the 16 holes of that test print (2026-11-26).
# The upstream hole is 4.2 mm with a 0.6 mm chamfer: the insert goes in 0.5 mm, rests on a cone
# and can lean.
INSERT_D_TOP, INSERT_D_BOTTOM, INSERT_L = 5.0, 4.2, 4.0
INSERT_GRIP = 0.2                   # pocket diameter less than the insert diameter
INSERT_DEPTH = 5.4                  # as the upstream hole: 1.4 mm below the insert, for displaced plastic
INSERT_CHAMFER = 0.3                # 45 degree lead-in at the opening
# The insert holes of the upstream bottom, before the base stretch. insert_holes() fills each and cuts it again.
UPSTREAM_INSERT_R = 2.7             # the mouth of the upstream hole, with its chamfer
CARRIER_SCREWS = [(-24.607, -82.146), (28.107, -125.860), (28.400, -92.853), (45.000, -86.853),
                  (61.600, -92.853), (61.893, -125.860), (114.607, -82.146)]   # (x, z), measured on the mesh
CARRIER_SCREW_HOLE = (27.3, 6.0)    # y of the mouth (the underside of the carrier plate) and depth of the upstream hole
PLATE_INSERT_HOLE = (0.0, 5.4)      # the same for the corner pads and the board standoffs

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
# Fan exit (2026-11-30). The strand to the hook leaves the pulley in a straight line toward its
# hook, so its teeth touch no plastic. Before, a channel held it straight up to the top rim, and it
# bent toward its hook over the corner of the rim with its teeth on the plastic: friction and a knock
# for each tooth. Over the drawing area (hooks 1219 mm apart, firmware kinematics) the strand leaves
# the right pulley at 28 to 95 degrees above horizontal in the frame of the bot. The bottom part has
# a window where the strand sweeps over FAN_ANGLES, FAN_PAD wider on each side of the belt. Above 94
# degrees (only the far lower-left corner of a deep drawing, at low load) the back of the belt
# touches the inner wall of the OUT guide. The strand now wraps more of the pulley: 90 degrees
# straight up, about 150 degrees at the top edge.
FAN_ANGLES = (26.0, 94.0)
FAN_PAD = 1.5
FAN_Y = (BELT_Y[0] - 2.0, BELT_Y[1] + 2.0)
FAN_LEN = 60.0                      # from the tangent point: well outside the bottom part
FAN_CHECK_ANGLES = (28.0, 45.0, 60.0, 75.0, 90.0)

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

# Longer base: the plane and the added length. The plane is at the top of the servo (z -69.3),
# 1 mm below the upper corner pads. Only the plate crosses it. Before this, the servo was 4.8 mm
# below the plug of the Z motor connector.
BASE_STRETCH_Z = -69.3
BASE_STRETCH = 10.0

# Ball rollers: the bot rolls on 4 nylon balls, and the plate does not touch the wall or the fresh ink.
# The parts are nylon ball transfer units with a 1/3 inch ball (Amazon B0D1772H57). Sizes from the drawing
# in the listing, in inches: body 0.500, flange 0.580 x 0.045, 0.315 from the top of the flange to the
# end of the body, ball 0.100 above the flange. The drawing shows a steel unit, so the pocket has
# 3 crush ribs and spare depth.
# A roller goes in from the wall side, and the wall pushes it onto the seat of its flange. Its body
# needs a boss inside the case, and there are only 6 mm under the board. So 2 rollers are under the
# motors, and 2 are on a strip of plate below the board, BASE_EXTENSION long. The hang simulation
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
# The lower pair is at z 35.7 (its bosses start at z 27.15). The OLED posts and the cable clip are between them.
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
    # The 4 wires of the OLED end here. The box is 4.1 mm wide, for single 2.54 mm plugs: a 4-pin JST XH
    # housing is 5.75 mm wide.
    "OLED plugs on J2": (-30.5, -26.4, 50.5, 62.6, 8.7, 18.0),
}
# The paths of the plugs and of the SD card over the strip below the board, after BASE_STRETCH:
# (x0, y0, z0, x1, y1, z1). Each starts at the face of its connector in the board STEP. The USB path
# is the section of the USB-B socket (x 29.9..41.7, y 4.65..15.35), 0.4 mm larger each way for the
# body of a plug. The SD path is the section of the card slot, 15.8 mm long for a card of 15 mm.
# The DC plug is not a box: plug_paths() makes it from DC_JACK and DC_PLUG_HANDLE_D.
PLUG_PATHS = {
    "USB plug and cable": (29.5, 4.25, 16.8, 42.1, 15.75, 60.0),
    "SD card": (54.7, 4.05, 16.2, 69.4, 6.35, 32.0),
}
DC_PLUG_NAME = "DC plug and cable"
OLED_PLUG_NAME = "OLED plug and wires"
PLUG_PATH_END_Z = 60.0              # 15 mm past the lower edge of the plate

# Upstream assembly components to check against, keyed by bbox (x0, y0, z0, x1, y1, z1), in the
# frame of the upstream STEP. Anything inside one of these volumes is dropped: the original
# controller board (replaced by the DLC32), and the PD trigger with its clamp, which were in the
# cover (replaced by the power cable).
DROPPED_COMPONENT_BOXES = {
    "original controller": (8.0, -2.0, -75.0, 81.0, 12.5, 2.0),
    "PD trigger and its clamp": (27.0, 19.0, -23.0, 63.0, 30.0, 13.0),
}
# The OLED of the upstream STEP, with its pin header and its screen holder: oled_module() takes the
# OLED from this volume and puts it above its posts.
OLED_BOX = (26.0, 15.0, -65.0, 66.0, 28.0, -39.0)
UPSTREAM_SCREEN_HOLDER = (17.74, 3.51, 24.0)   # size of the upstream part, which the build leaves out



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
    paths = {k: os.path.join(CACHE, f"{k}.brep") for k in ("bottom", "others")}
    if not all(os.path.exists(p) for p in paths.values()):
        print("Parsing upstream STEP (one-off, ~2 min)...")
        r = STEPControl_Reader()
        if r.ReadFile(STEP_PATH) != 1:
            raise SystemExit(f"cannot read {STEP_PATH}")
        r.TransferRoots()
        bottom, cover = None, False     # this build has no cover: the cover of the STEP is left out
        others = []
        for s in solids(r.OneShape()):
            bb = bbox(s)
            if bottom is None and _matches(bb, (170.0, 36.3, 145.7)):
                bottom = s
            elif not cover and _matches(bb, (103.8, 33.3, 112.2)):
                cover = True
            else:
                others.append(s)
        if bottom is None or not cover:
            raise SystemExit("could not identify bottom/cover solids in STEP")
        BRepTools.Write_s(bottom, paths["bottom"])
        BRepTools.Write_s(compound(others), paths["others"])
    out = {}
    for k, p in paths.items():
        s = TopoDS_Shape()
        BRepTools.Read_s(s, p, BRep_Builder())
        out[k] = s
    return out["bottom"], list(solids(out["others"]))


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
    """The finished bottom with tapered pockets for 16 of its heat-set inserts: 11 upstream holes
    are filled and cut again (7 for the carriers, 4 in the board standoffs), plus the 2 servo clamp
    bosses, the 2 OLED posts and the post of the cable clip. The 2 homing ears have their own."""
    holes = [(x, z) + CARRIER_SCREW_HOLE + (INSERT_DEPTH,) for x, z in CARRIER_SCREWS]
    holes += [(x, z, BOSS_TOP_Y, PLATE_INSERT_HOLE[1], INSERT_DEPTH) for x, z in board_holes()]
    holes += [(x, z, SERVO_BOSS_TOP_Y, 0.0, SERVO_INSERT_DEPTH) for x, z in SERVO_CLAMP_SCREWS]
    holes = [(x, z + BASE_STRETCH if z >= BASE_STRETCH_Z else z, y, fill, depth) for x, z, y, fill, depth in holes]
    holes += [(x, z, oled_post_top(), 0.0, INSERT_DEPTH) for x, z in OLED_POSTS]         # these 3 are after BASE_STRETCH
    holes += [CABLE_CLIP_POST_XZ + (cable_clip_post_top(), 0.0, CABLE_CLIP_INSERT_DEPTH)]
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
        # The strand to the hook has no outer wall, no fin and no floor: it leaves the pulley through
        # the fan exit (FAN_ANGLES). Only the inner wall stays, on the back of the belt.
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
    """The bottom part with the base extension below the board and the 4 roller pockets."""
    x0, _, _, x1, _, z1 = bbox(common(b, box(-BIG, WALL_FACE_Y + 1.0, 0.0, BIG, PLATE_TOP_Y - 0.5, BIG)))   # the plate at the lower end
    r, e = BASE_CORNER_R, z1 + BASE_EXTENSION
    y0, y1 = WALL_FACE_Y, PLATE_TOP_Y
    strip = [box(x0, y0, z1 - r - 1.0, x1, y1, e - r), box(x0 + r, y0, z1, x1 - r, y1, e),
             ycyl(x0 + r, e - r, r, y0, y1), ycyl(x1 - r, e - r, r, y0, y1)]
    b = fuse_many([b] + strip + [roller_boss(x, z) for x, z in roller_positions()])
    return cut(b, fuse_many([roller_pocket(x, z) for x, z in roller_positions()]))


def remove_corner_pads(b):
    """The bottom without the 4 corner pads for the screws of a cover: each upstream insert hole is
    filled, and the pad is cut off at the plate with its web to the board standoff. Call it after
    the standoffs are raised: they are cylinders of BOSS_D then, and the cut goes around them."""
    stretched = lambda pts: [(x, z + BASE_STRETCH if z >= BASE_STRETCH_Z else z) for x, z in pts]
    pads, standoffs = stretched(CORNER_PADS), stretched(board_holes())
    top, depth = PLATE_INSERT_HOLE
    b = fuse_many([b] + [ycyl(x, z, UPSTREAM_INSERT_R + 0.05, top - depth - 0.05, top) for x, z in pads])
    r, y0, y1 = CORNER_PAD_CUT_R, PLATE_TOP_Y, top + 1.0
    cuts = []
    for px, pz in pads:
        sx, sz = min(standoffs, key=lambda s: (s[0] - px) ** 2 + (s[1] - pz) ** 2)
        d = ((sx - px) ** 2 + (sz - pz) ** 2) ** 0.5
        nx, nz = -(sz - pz) / d * r, (sx - px) / d * r                             # across the web
        web = yprism([(px + nx, pz + nz), (sx + nx, sz + nz), (sx - nx, sz - nz), (px - nx, pz - nz)], y0, y1)
        cuts.append(cut(fuse_many([ycyl(px, pz, r, y0, y1), web]), ycyl(sx, sz, BOSS_D / 2, y0 - 1.0, y1 + 1.0)))
    return cut(b, fuse_many(cuts))


def oled_left():
    """x of the left end of the OLED PCB, where its pins are."""
    return OLED_XZ[0] - OLED_PCB[0] / 2


def oled_pocket():
    """(x0, x1, z0, z1) of the room for the OLED PCB in the rim of the bezel."""
    (cx, cz), (length, width), f = OLED_XZ, OLED_PCB, OLED_FIT
    return cx - length / 2 - f, cx + length / 2 + f, cz - width / 2 - f, cz + width / 2 + f


def oled_glass_y():
    return PLATE_TOP_Y + OLED_PLUG_ROOM


def oled_post_top():
    """The screen holder lies here: its pads then touch the back of the PCB."""
    return oled_glass_y() - OLED_T - OLED_HOLDER_PAD - OLED_HOLDER_T


def oled_bezel_y():
    """The inner face of the plate of the bezel."""
    return oled_glass_y() + OLED_GLASS_ROOM


def oled_posts(edge_z):
    """The 2 posts for the OLED on the bottom, with a fin between them. The lower post goes on to
    the lower edge of the plate, at edge_z: the 0.2 mm of plate between them would print as a sliver."""
    (x, z0), (_, z1) = OLED_POSTS
    r, y0, top = OLED_POST_R, PLATE_TOP_Y - 0.05, oled_post_top()
    if not z1 < edge_z < z1 + r + 1.0:
        raise SystemExit(f"the lower OLED post at z {z1} is not at the lower edge of the plate (z {edge_z:.2f})")
    return fuse_many([ycyl(px, pz, r, y0, top) for px, pz in OLED_POSTS] +
                     [box(x - OLED_FIN_T / 2, y0, z0, x + OLED_FIN_T / 2, top, z1), box(x - r, y0, z1, x + r, top, edge_z)])


def screen_holder():
    """The plate behind the OLED. It lies on the 2 posts and the fin. A pad under each bare rail of
    the PCB carries the OLED. Between the rails the plate is open over the full width of the PCB,
    for the parts on the back of the PCB, so its 2 bars are outside the long edges of the PCB."""
    (sx, z0), (_, z1) = OLED_POSTS
    left, r = oled_left(), OLED_POST_R
    _, _, pz0, pz1 = oled_pocket()
    yb = oled_post_top()
    yt = yb + OLED_HOLDER_T
    (a0, a1), (b0, _) = OLED_RAILS
    body = fuse_many([box(left + a0, yb, pz0 - OLED_HOLDER_BAR, sx + r, yt, pz1 + OLED_HOLDER_BAR),
                      box(sx - r, yb, z0, sx + r, yt, z1)] +                                    # from post to post
                     [ycyl(sx, z, r, yb, yt) for z in (z0, z1)])
    body = cut(body, box(left + a1 + 0.2, yb - 0.1, pz0, left + b0 - 0.2, yt + 0.1, pz1))
    pads = [box(left + a, yt - 0.01, pz0 + 0.75, left + b, yt + OLED_HOLDER_PAD, pz1 - 0.75) for a, b in OLED_RAILS]
    holes = [ycyl(sx, z, OLED_SCREW_HOLE_R, yb - 0.1, yt + 0.1) for z in (z0, z1)]
    return cut(fuse_many([body] + pads), fuse_many(holes))


def screen_holder_on_bed():
    """The screen holder with its back face on the bed, so the pads print upward (the STL axes are
    the bed axes)."""
    turn = gp_Trsf()
    turn.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0)), np.pi / 2)         # y up -> z up
    s = BRepBuilderAPI_Transform(screen_holder(), turn, True).Shape()
    b = bbox(s)
    return translate(s, -b[0], -b[1], -b[2])


def oled_bezel():
    """The frame in front of the OLED, with the window of the upstream cover and a rim around the
    PCB. At each post a spacer stands on the screen holder, so the plate stays OLED_GLASS_ROOM in
    front of the glass."""
    px0, px1, pz0, pz1 = oled_pocket()
    (w, h), r = OLED_RIM, OLED_POST_R
    y0 = oled_bezel_y()
    y1 = y0 + OLED_BEZEL_T
    seat = oled_post_top() + OLED_HOLDER_T
    x0, x1, z0, z1 = px0 - w, px1 + w, pz0 - w, pz1 + w
    rim = cut(box(x0, y0 - h, z0, x1, y0 + 0.01, z1), box(px0, y0 - h - 0.1, pz0, px1, y0 + 0.1, pz1))
    parts = [box(x0, y0, z0, x1, y1, z1), rim]
    for (x, z), zw in zip(OLED_POSTS, (z0, z1)):
        parts += [ycyl(x, z, r, seat, y1), box(x - r, y0, min(z, zw), x + r, y1, max(z, zw))]   # the spacer with its ear, and the ear to the plate
    a, e, wh = OLED_WINDOW
    left, cz = oled_left(), OLED_XZ[1]
    window = box(left + a, y0 - 0.1, cz - wh / 2, left + e, y1 + 0.1, cz + wh / 2)
    (p0, p1, plen), (m, depth) = OLED_PINS, OLED_PIN_RELIEF
    relief = box(left + p0 - m, y0 - 0.1, cz - plen / 2 - m, left + p1 + m, y0 + depth, cz + plen / 2 + m)
    holes = [ycyl(x, z, OLED_SCREW_HOLE_R, seat - 0.1, y1 + 0.1) for x, z in OLED_POSTS]
    return cut(fuse_many(parts), fuse_many([window, relief] + holes))


def oled_bezel_on_bed():
    """The bezel with its front face on the bed (the STL axes are the bed axes)."""
    turn = gp_Trsf()
    turn.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0)), -np.pi / 2)        # y down -> z up
    s = BRepBuilderAPI_Transform(oled_bezel(), turn, True).Shape()
    b = bbox(s)
    return translate(s, -b[0], -b[1], -b[2])


def oled_module(others):
    """The OLED of the upstream STEP between its holder and its bezel, without its upstream holder:
    (solids of the module, room for its plug). The module has the 4 pins only from the back of the
    PCB to their ends in front of it. Behind the PCB, the header is in the room for the JST plug
    with its bent wires: OLED_PLUG around the row of pins, from the back of the PCB to
    OLED_PLUG_DEPTH behind the face of the glass."""
    X0, Y0, Z0, X1, Y1, Z1 = OLED_BOX
    parts = []
    for s in others:
        x0, y0, z0, x1, y1, z1 = bb = bbox(s)
        inside = x0 >= X0 and y0 >= Y0 and z0 >= Z0 and x1 <= X1 and y1 <= Y1 and z1 <= Z1
        if inside and not _matches(bb, UPSTREAM_SCREEN_HOLDER, 0.2):
            parts.append((s, bb))
    px0, py0, pz0, px1, py1, pz1 = max(parts, key=lambda p: volume(p[0]))[1]        # the PCB with its glass
    if not _matches((px0, py0, pz0, px1, py1, pz1), (OLED_PCB[0], OLED_T, OLED_PCB[1]), 0.05):
        raise SystemExit(f"the OLED of the STEP is {px1 - px0:.2f} x {py1 - py0:.2f} x {pz1 - pz0:.2f} mm, not OLED_PCB and OLED_T")
    behind = py0 - 2.0                                                               # the spacers start 2.54 mm behind the PCB; the highest part on its back is 1.12 mm
    header = [bb for _, bb in parts if bb[1] < behind]                              # 4 spacers and 4 pins
    if len(header) != 8:
        raise SystemExit(f"the OLED of the STEP has {len(header)} header solids, not 4 spacers and 4 pins")
    move = (OLED_XZ[0] - (px0 + px1) / 2, oled_glass_y() - py1, OLED_XZ[1] - (pz0 + pz1) / 2)
    hx0, hz0 = min(bb[0] for bb in header), min(bb[2] for bb in header)
    hx1, hz1 = max(bb[3] for bb in header), max(bb[5] for bb in header)
    if max(abs(hx0 - px0 - OLED_PINS[0]), abs(hx1 - px0 - OLED_PINS[1]), abs(hz1 - hz0 - OLED_PINS[2])) > 0.05:
        raise SystemExit(f"the header of the STEP OLED is at {hx0 - px0:.2f}..{hx1 - px0:.2f}, {hz1 - hz0:.2f} long, not OLED_PINS")
    cx, cz, (across, along) = (hx0 + hx1) / 2, (hz0 + hz1) / 2, OLED_PLUG
    plug = translate(box(cx - across / 2, py1 - OLED_PLUG_DEPTH, cz - along / 2, cx + across / 2, py0, cz + along / 2), *move)
    module = [s for s, bb in parts if bb[1] >= behind]
    module += [common(s, box(X0, py0, Z0, X1, Y1, Z1)) for s, bb in parts if bb[1] < behind and bb[4] > py0 + 0.01]   # the 4 pins, from the back of the PCB
    return [translate(s, *move) for s in module], plug


def cable_clip_bore_r():
    return (DC_PLUG_HANDLE_D + CABLE_CLIP_FIT) / 2


def cable_clip_post_top():
    """The lower tab of the clip lies here: the slit is at the height of the axis of the plug."""
    return DC_JACK[1] - CABLE_CLIP_SLIT / 2 - CABLE_CLIP_TAB


def cable_clip_post():
    x, z = CABLE_CLIP_POST_XZ
    return ycyl(x, z, CABLE_CLIP_POST_R, PLATE_TOP_Y - 0.05, cable_clip_post_top())


def cable_clip():
    """The clip for the handle of the DC plug: a ring with a slit toward the post, and a tab on each
    side of the slit. An M3 x 10 screw through the 2 tabs goes into the insert of the post."""
    jx, jy, _ = DC_JACK
    px, pz = CABLE_CLIP_POST_XZ
    z0, z1 = CABLE_CLIP_Z
    ri = cable_clip_bore_r()
    half = CABLE_CLIP_SLIT / 2 + CABLE_CLIP_TAB
    # The ear on the post has 2 chamfered corners and not a round end: the clip prints with z up, and
    # a round end starts on the bed 1.8 mm wide and goes out at 77 degrees.
    ex, c = px - CABLE_CLIP_POST_R, CABLE_CLIP_EAR_CHAMFER
    ear = yprism([(px, z0), (ex + c, z0), (ex, z0 + c), (ex, z1 - c), (ex + c, z1), (px, z1)], jy - half, jy + half)
    body = fuse_many([zcyl(jx, jy, ri + CABLE_CLIP_WALL, z0, z1), box(px, jy - half, z0, jx, jy + half, z1), ear])
    cuts = [zcyl(jx, jy, ri, z0 - 0.1, z1 + 0.1),
            box(px - CABLE_CLIP_POST_R - 0.1, jy - CABLE_CLIP_SLIT / 2, z0 - 0.1, jx, jy + CABLE_CLIP_SLIT / 2, z1 + 0.1),
            ycyl(px, pz, CABLE_CLIP_HOLE_R, jy - half - 0.1, jy + half + 0.1)]
    return cut(body, fuse_many(cuts))


def cable_clip_on_bed():
    """The clip with one end of its ring on the bed (the STL axes are the bed axes): the layers go
    around the ring."""
    b = bbox(cable_clip())
    return translate(cable_clip(), -b[0], -b[1], -b[2])


def plug_paths():
    """The paths that must stay free below the board, after BASE_STRETCH: the handle of the DC plug
    with its cable, a USB plug, and the SD card."""
    jx, jy, face = DC_JACK
    paths = {DC_PLUG_NAME: zcyl(jx, jy, DC_PLUG_HANDLE_D / 2, face, PLUG_PATH_END_Z)}
    paths.update({name: box(*b) for name, b in PLUG_PATHS.items()})
    return paths


def screw_heads():
    """The heads of the 2 bezel screws and of the clip screw, for the checks."""
    r, h = GUIDE_SCREW_HEAD
    top = oled_bezel_y() + OLED_BEZEL_T
    px, pz = CABLE_CLIP_POST_XZ
    clip_top = DC_JACK[1] + CABLE_CLIP_SLIT / 2 + CABLE_CLIP_TAB
    return compound([ycyl(x, z, r, top, top + h) for x, z in OLED_POSTS] + [ycyl(px, pz, r, clip_top, clip_top + h)])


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


def fan_line(beta_deg):
    """Tangent point on the pitch circle of the right pulley, unit direction and left normal of the
    strand to the hook at beta_deg above horizontal in the frame of the bot, in (x, z)."""
    b = np.radians(beta_deg)
    mx, mz = MOTOR_XZ
    p = np.array([mx - BELT_PITCH_R * np.sin(b), mz - BELT_PITCH_R * np.cos(b)])
    d = np.array([np.cos(b), -np.sin(b)])
    return p, d, np.array([d[1], -d[0]])


def fan_exit(mirror):
    """The window in the bottom part for the strand to the hook (FAN_ANGLES)."""
    lo, hi = FAN_ANGLES
    h = BELT_T / 2 + FAN_PAD
    p1, d1, n1 = fan_line(hi)
    p0, d0, n0 = fan_line(lo)
    pts = [tuple(MOTOR_XZ), tuple(p1 + h * n1), tuple(p1 + FAN_LEN * d1 + h * n1)]
    for b in np.linspace(hi, lo, 15):
        p, d, _ = fan_line(b)
        pts.append(tuple(p + FAN_LEN * d))
    pts += [tuple(p0 + FAN_LEN * d0 - h * n0), tuple(p0 - h * n0)]
    s = yprism(pts, *FAN_Y)
    return mirror_x(s) if mirror else s


def fan_strands(mirror):
    """The strand to the hook at FAN_CHECK_ANGLES, as flat bars of the belt, for the checks."""
    bars = []
    for b in FAN_CHECK_ANGLES:
        p, d, n = fan_line(b)
        h = BELT_T / 2
        bars.append(yprism([tuple(p + h * n), tuple(p + FAN_LEN * d + h * n), tuple(p + FAN_LEN * d - h * n), tuple(p - h * n)], *BELT_Y))
    s = fuse_many(bars)
    return mirror_x(s) if mirror else s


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


def place_others(others):
    """Upstream components near the board bay, to check against. The OLED is not one of them:
    oled_module() puts it above its posts."""
    keep = []
    for s in others:
        x0, y0, z0, x1, y1, z1 = bbox(s)
        if any(x0 >= X0 and y0 >= Y0 and z0 >= Z0 and x1 <= X1 and y1 <= Y1 and z1 <= Z1
               for X0, Y0, Z0, X1, Y1, Z1 in list(DROPPED_COMPONENT_BOXES.values()) + [OLED_BOX]):
            continue  # replaced by the DLC32 and the power cable, or placed by oled_module()
        if x1 < -5 or x0 > 95 or y0 > 32 or z1 < -80 or z0 > 13:
            continue  # not near the board bay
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
ALLOWED_CONTACT = {("PCB", "bottom (new)"), (DC_PLUG_NAME, "cable clip (new)"), (OLED_PLUG_NAME, "OLED module")}


def check(envelope, targets):
    clashes = []
    # Check each solid of a compound on its own: the distance query on a compound of many
    # solids reports false zero gaps. The same for the targets: where 2 solids of a compound
    # overlap each other (the parts on the back of the OLED and their terminals), common() with the
    # compound gives nothing, and an overlap there was not found.
    pieces = [(ename, piece) for ename, eshape in envelope.items() for piece in solids(eshape)]
    target_pieces = [(tname, piece) for tname, tshape in targets.items() for piece in solids(tshape)]
    for ename, eshape in pieces:
        eb = bbox(eshape)
        for tname, tshape in target_pieces:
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
        "end": (np.array([1, 0, 0]), np.array([0, 1, 0]), np.array([0, 0, 1])),     # from +z: the lower end, plate at the bottom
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
    bottom, others = load_sources()
    others, motor_mask = lower_motors(others)
    import pen_lift   # imports this module, so it cannot be imported at the top

    print("Loading the mks-dlc32 bottom + modifying it...")
    new_bottom = modify_bottom(load_bottom_base())
    print("Adding the horn-lift pen mechanism...")
    new_bottom = pen_lift.modify_bottom(new_bottom)
    print("Cutting the belt slots...")
    new_bottom = cut(new_bottom, fuse_many(belt_paths(False, True) + belt_paths(True, True) + [guide_room(False), guide_room(True)]))
    new_bottom = cut(new_bottom, fuse_many([fan_exit(False), fan_exit(True)]))
    new_bottom = homing_ears(new_bottom)
    if len([p for p in solids(new_bottom) if volume(p) > 1.0]) != 1:
        raise SystemExit("the bottom part is not one solid after the motor drop")
    holder = pen_lift.make_holder(others[pen_lift.PEN_HOLDER])
    print("Placing upstream components + building board envelope...")
    comps = place_others(others)
    env = make_envelope()
    print("Making the servo clamp...")
    sc = servo_clamp()
    if len(list(solids(sc))) != 1:
        raise SystemExit("the servo clamp is not one solid")
    servo_all = compound([others[i] for i in pen_lift.SERVO])
    for name, part in (("bottom", new_bottom), ("MG90S servo", servo_all)):
        if volume(common(sc, part)) > 0.01:
            raise SystemExit(f"the servo clamp overlaps the {name}")

    print("Making the base longer...")
    new_bottom = stretch(new_bottom, 2, BASE_STRETCH_Z, BASE_STRETCH)
    for s in comps:
        if bbox(s)[2] < BASE_STRETCH_Z - 0.01 < BASE_STRETCH_Z + 0.01 < bbox(s)[5]:
            raise SystemExit(f"a component crosses the stretch plane: z {bbox(s)[2]:.1f}..{bbox(s)[5]:.1f}")
    comps = [translate(s, dz=BASE_STRETCH) if bbox(s)[2] >= BASE_STRETCH_Z - 0.01 else s for s in comps]
    env = {k: translate(v, dz=BASE_STRETCH) for k, v in env.items()}
    env.update(plug_paths())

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
    print("Removing the corner pads, adding the OLED posts and the post of the cable clip...")
    new_bottom = remove_corner_pads(new_bottom)
    new_bottom = fuse_many([new_bottom, oled_posts(bbox(new_bottom)[5]), cable_clip_post()])
    print("Cutting the heat-set insert pockets...")
    new_bottom = insert_holes(new_bottom)
    if len([p for p in solids(new_bottom) if volume(p) > 1.0]) != 1:
        raise SystemExit("the bottom part is not one solid with the rollers and the posts")
    print("Making the screen holder, the OLED bezel and the cable clip...")
    oled, oled_plug = oled_module(others)
    screen, bezel, clip = screen_holder(), oled_bezel(), cable_clip()     # `holder` is the pen holder
    for name, part in (("screen holder", screen), ("OLED bezel", bezel), ("cable clip", clip)):
        if len(list(solids(part))) != 1:
            raise SystemExit(f"the {name} is not one solid")
    # These parts lie on each other, so only an overlap counts. The OLED is tested solid by solid:
    # some of its solids overlap each other, and common() with their compound gives nothing there.
    heads = list(solids(screw_heads()))
    for parts, b, na, nb in ((oled, screen, "OLED", "screen holder"), (oled, bezel, "OLED", "bezel"), (oled, new_bottom, "OLED", "bottom"),
                             ([screen], new_bottom, "screen holder", "bottom"), ([bezel], screen, "OLED bezel", "screen holder"),
                             ([bezel], new_bottom, "OLED bezel", "bottom"), ([clip], new_bottom, "cable clip", "bottom"),
                             (heads, new_bottom, "screw heads", "bottom"), (heads, bezel, "screw heads", "bezel"), (heads, clip, "screw heads", "cable clip")):
        ov = sum(volume(common(a, b)) for a in parts)
        if ov > 0.01:
            raise SystemExit(f"the {na} overlaps the {nb} by {ov:.2f} mm3")
    env[OLED_PLUG_NAME] = oled_plug

    targets = {
        "bottom (new)": new_bottom,
        "screen holder (new)": screen,
        "OLED bezel (new)": bezel,
        "cable clip (new)": clip,
        "servo clamp (new)": sc,
        "OLED module": compound(oled),
        "screws of the bezel and the clip": screw_heads(),
    }
    for i, s in enumerate(comps):
        x0, y0, z0, x1, y1, z1 = bbox(s)
        targets[f"component#{i} x[{x0:.0f},{x1:.0f}] y[{y0:.0f},{y1:.0f}] z[{z0:.0f},{z1:.0f}]"] = s
    print(f"Checking {len(env)} envelope blocks against {len(targets)} parts...")
    clashes = check(env, targets)
    clashes += check({OLED_PLUG_NAME: oled_plug}, plug_paths())     # the plug of the OLED hangs between the plug paths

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
    moving = {"left belt strands": compound(belt_paths(True, False)[1:] + [fan_strands(True)]),
              "right belt strands": compound(belt_paths(False, False)[1:] + [fan_strands(False)]),
              "motors, shafts and pulleys": compound(motor_parts)}
    motor_targets = {"bottom (new)": new_bottom, "servo clamp (new)": sc}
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
        for tname in ("bottom (new)", "servo clamp (new)"):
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
    write_stl(pen_lift.upright(holder), os.path.join(STL_OUT, "pen_holder.stl"))
    write_stl(pen_lift.printed_horn_set(), os.path.join(STL_OUT, "servo_horns.stl"))
    write_stl(screen_holder_on_bed(), os.path.join(STL_OUT, "screen_holder.stl"))
    write_stl(oled_bezel_on_bed(), os.path.join(STL_OUT, "oled_bezel.stl"))
    write_stl(cable_clip_on_bed(), os.path.join(STL_OUT, "cable_clip.stl"))
    write_stl(servo_clamp_on_bed(), os.path.join(STL_OUT, "servo_clamp.stl"))
    print("Checking the pen mechanism...")
    scene = pen_lift.Scene(new_bottom, holder, others)
    pen_lines, pen_worst = pen_lift.check(scene)
    pen_lift.pictures(scene, IMAGES, "pen_lift_", full=False)
    env_all = compound(list(env.values()))
    write_stl(env_all, os.path.join(OUT, "dlc32v21_envelope.stl"), 0.2)

    eb = bbox(new_bottom)
    px0, px1, pz0, pz1 = oled_pocket()
    lines = [
        "MKS DLC32 V2.1 enclosure report",
        "bottom: upstream mks-dlc32; no cover, the 4 corner pads are cut off",
        f"base: {BASE_STRETCH} mm longer at z {BASE_STRETCH_Z}; the board bay is {BASE_STRETCH} mm higher than the values below",
        f"board standoffs up to y {BOSS_TOP_Y}; cable channel {CABLE_CHANNEL[0]} x {CABLE_CHANNEL[1]} mm",
        f"motors: {MOTOR_DROP} mm closer to the wall; belt centre at y {sum(BELT_Y) / 2:.1f}, {sum(BELT_Y) / 2 + 6.0:.1f} mm from the wall face",
        f"bottom bbox size: {eb[3]-eb[0]:.1f} x {eb[4]-eb[1]:.1f} x {eb[5]-eb[2]:.1f} mm, volume {volume(new_bottom)/1000:.1f} cm3 (STEP bottom {volume(bottom)/1000:.1f})",
        f"board holes (x,z): {[(round(x,1), round(z,1)) for x, z in board_holes()]}",
        f"drivers in sockets: {', '.join(USED_SOCKETS)}",
        "idler bearings: %.2f mm from the motor axis, %.2f mm to the back of the belt" % (abs(IDLER_DIST), IDLER_BELT_GAP),
        "belt guides: the tunnel (in) and the hook channel (out) are separate parts, each on 2 collars with M3 inserts and M3 x 8 screws; mounts from the right motor axis: in %s, out %s" % (
            GUIDE_MOUNTS["in"], GUIDE_MOUNTS["out"]),
        "motor: face on the carrier plate (%.1f mm thick), boss in a pocket of %.1f x %.1f mm; M3 x 8 motor bolts" % (
            3.0 + CARRIER_PLATE_EXTRA, 2 * BOSS_POCKET[0], BOSS_POCKET[1]),
        "pulley: on the boss of the motor in the model, 1.0 mm from it on the print (necessary, less than 1.3 mm); shoe y %.1f to %.1f, %.1f mm from the flange and %.1f mm from the hub" % (
            SHOE_Y[0], SHOE_Y[1], SHOE_Y[0] - (PULLEY_Y[0] + 1.0), PULLEY_Y[0] + 8.0 - SHOE_Y[1]),
        "OLED: room x %.2f..%.2f, z %.2f..%.2f for a PCB of %.1f x %.1f mm (STEP, not measured); glass at y %.2f, %.1f mm above the plate (the plug needs %.1f); posts up to y %.2f, bezel y %.2f..%.2f; M3 x 12 screws at %s" % (
            px0, px1, pz0, pz1, OLED_PCB[0], OLED_PCB[1], oled_glass_y(), OLED_PLUG_ROOM, OLED_PLUG_DEPTH, oled_post_top(), oled_bezel_y(), oled_bezel_y() + OLED_BEZEL_T, OLED_POSTS),
        "cable clip: bore %.1f mm for a plug handle of %.1f mm (estimate, not measured); post at x %.2f, z %.1f, top y %.2f; M3 x 10 screw" % (
            (2 * cable_clip_bore_r(), DC_PLUG_HANDLE_D) + CABLE_CLIP_POST_XZ + (cable_clip_post_top(),)),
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
