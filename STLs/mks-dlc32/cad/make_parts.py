# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = [
#   "cadquery-ocp==7.7.2",
#   "numpy<2",
# ]
# ///
"""Make the printed parts of the MKS DLC32 build that differ from upstream.

Run:    uv run make_parts.py            builds the parts, checks them, and writes stl/*.stl
        uv run make_parts.py --3mf      also puts the new meshes into "Mural v2 DLC32.3mf"
        uv run make_parts.py --rig      also writes stl/desk_rig.stl, a piece of the bottom to test the pusher on the desk,
                                        and stl/crank_bore_set.stl, cranks with different bores for the shaft of the servo

The bottom starts from upstream_bottom.stl, the bottom of upstream commit 74ad1d5. The script then:
  1. makes the bottom longer between the pen and the board (STRETCH), for the servo of the pusher;
  2. removes the guide and the servo seat of the moving pen of upstream, and adds the tube that
     holds the pen, the holes for the 2 toes, the seat of the servo, and 2 posts for the carriers;
  3. adds a strip of plate below the board (BASE_EXTENSION);
  4. cuts off the wall at the lower edge of the board, which had the openings for the power plug,
     the USB plug and the SD card (PORT_WALL);
  5. adds 2 posts for the OLED and 1 post for the cable clip, each with a pocket for an M3
     heat-set insert;
  6. replaces the left and right homing ears with wider M3 heat-set insert ears on 45 degree ribs
     (more wall clearance for thumb screws and belt loops);
  7. adds the RP-SMA bulkhead pad and teardrop clearance hole on the top rim for a WiFi antenna;
  8. removes the 4 corner pads and their webs that held the screws of the dropped cover, filling
     their holes in the plate;
  9. replaces the upstream straight heat-set insert holes (4 board standoffs, 6 motor carrier posts)
     with tapered pockets so a cold insert sits upright before pressing.
It also makes the collar, the crank and the servo clamp of the pusher, the screen holder, the OLED
bezel and the cable clip. The build has no cover.

The pusher: the pen does not move. The servo pushes 2 toes through the plate, and they lift the
bot off the wall for travel. See "The pusher" in the parameters.

The helpers and the parts on the posts come from the generator of the gstark/mural fork
(variants/mks-dlc32-v2.1/enclosure.py). This build has the board on the upstream standoffs, so the
board is 3 mm lower than in the fork.

Board frame, all in mm: x across the bot, y out of the wall, z down the wall. The wall face of the
plate is at y -6 and its top at y -3. The board is at x 0..90 and z -65.5..4.5, with the underside
of its PCB at y 0. The pen axis is at x 45, z -104 - STRETCH: in this frame the stretch moves the
pen, the pulleys and the top of the bottom up the wall, and the board keeps its place.

The checks use 2 things that the script does not make: the servo, as boxes, and the 2 motor
carriers, from "Mural v2 DLC32.step".

The 3mf: Bambu Studio keeps each mesh in its own frame. The bottom mesh is the board frame less
BOTTOM_MESH_OFFSET. Each other part is centred on its box and lies on the bed. --3mf changes only
the meshes of the parts in PROJECT_PARTS, adds those that the 3mf does not have, and removes the
parts in PROJECT_REMOVED. It keeps the places of the parts on the plate, the other parts and the
settings. It refuses to write when the 3mf differs from the last commit and from the last file
that this script wrote, because that means someone saved changes in Bambu Studio. --force writes
anyway.
"""
from __future__ import annotations

import hashlib
import os
import re
import shutil
import struct
import subprocess
import sys
import zipfile
from pathlib import Path

import numpy as np
from OCP.Bnd import Bnd_Box
from OCP.BRep import BRep_Builder
from OCP.BRepAlgoAPI import BRepAlgoAPI_Common, BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepBuilderAPI import (
    BRepBuilderAPI_MakeFace,
    BRepBuilderAPI_MakePolygon,
    BRepBuilderAPI_MakeSolid,
    BRepBuilderAPI_Sewing,
    BRepBuilderAPI_Transform,
)
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepExtrema import BRepExtrema_DistShapeShape
from OCP.BRepGProp import BRepGProp
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.BRepPrimAPI import (
    BRepPrimAPI_MakeBox,
    BRepPrimAPI_MakeCone,
    BRepPrimAPI_MakeCylinder,
    BRepPrimAPI_MakePrism,
    BRepPrimAPI_MakeSphere,
)
from OCP.BRepTools import BRepTools
from OCP.gp import gp_Ax1, gp_Ax2, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec
from OCP.GProp import GProp_GProps
from OCP.ShapeUpgrade import ShapeUpgrade_UnifySameDomain
from OCP.STEPControl import STEPControl_Reader
from OCP.StlAPI import StlAPI_Reader, StlAPI_Writer
from OCP.TopAbs import TopAbs_SHELL, TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopoDS import TopoDS, TopoDS_Compound, TopoDS_Shape
from OCP.TopTools import TopTools_ListOfShape

HERE = os.path.dirname(os.path.abspath(__file__))
UPSTREAM_BOTTOM_STL = os.path.join(HERE, "upstream_bottom.stl")
UPSTREAM_STEP = os.path.join(os.path.dirname(HERE), "Mural v2 DLC32.step")
STL_OUT = os.path.join(HERE, "stl")
CACHE = os.path.join(HERE, ".cache")
PROJECT_3MF = os.path.join(os.path.dirname(HERE), "Mural v2 DLC32.3mf")
BOTTOM_MESH_OFFSET = (45.0, 12.15, -61.282)     # board frame less this is the frame of the bottom mesh in the 3mf

# ----------------------------------------------------------------------------------------------
# Parameters (all mm). Change here, run again.
# ----------------------------------------------------------------------------------------------
BIG = 1000.0
WALL_FACE_Y = -6.0                  # the wall side of the bottom plate
PLATE_TOP_Y = -3.0                  # the top of the bottom plate
CLEARANCE_MIN = 0.5                 # between a plug path and a part

# A strip of plate below the board. The OLED posts and the post of the cable clip are on it, and
# the plugs and the SD card come out over it.
BASE_EXTENSION = 24.0
BASE_CORNER_R = 5.0

# The wall at the lower edge of the board, from the plate top up: (x0, y0, z0, x1, y1, z1).
PORT_WALL = (9.0, PLATE_TOP_Y, 4.5, 75.5, 16.0, 11.0)

# The OLED (0.91 inch, 128 x 32) stands above the strip, with its glass toward the viewer and its
# 4 pins at the left (-x) end. It lies between 2 printed parts on 2 posts of the bottom: the screen
# holder behind it, with a pad under each bare rail of the PCB, and the bezel in front of it, with
# a rim around the PCB. An M3 x 12 screw goes through both parts at each post. The bezel stands on
# the holder and the holder on the posts, so the screws cannot press on the glass.
OLED_PCB = (38.3, 12.1)             # length along x and width along z
OLED_T = 2.57                       # from the back of the PCB to the face of the glass
OLED_XZ = (65.95, 19.85)            # centre of the PCB
OLED_PLUG_ROOM = 20.0               # from the plate to the face of the glass: the plug with its bent wires needs 15
OLED_FIT = 0.25                     # room around the PCB in the rim of the bezel, each side
OLED_GLASS_ROOM = 0.2               # between the glass and the bezel
OLED_POSTS = [(75.0, 9.3), (75.0, 30.4)]    # the PCB is between them
OLED_POST_R = 4.1                   # 1.7 mm wall at the mouth of the insert pocket
OLED_FIN_T = 2.4                    # a fin between the 2 posts, up to their tops
OLED_HOLDER_T = 3.0
OLED_HOLDER_PAD = 0.43              # the pads stand this far above the holder
OLED_HOLDER_BAR = 2.5               # width of the 2 bars of the holder outside the long edges of the PCB
OLED_RAILS = [(11.73, 16.15), (25.05, 29.47)]   # the 2 bare strips on the back of the PCB, from its left end
OLED_BEZEL_T = 2.0
OLED_RIM = (1.6, 2.2)               # wall and height of the rim around the PCB
OLED_PINS = (0.33, 2.87, 10.16)     # the row of 4 pins: from the left end of the PCB to its start and end, and its length along z
OLED_PIN_RELIEF = (0.5, 1.0)        # a recess in the bezel over the pins: this much around the row, and this deep
OLED_SCREW_HOLE_R = 1.75
OLED_WINDOW = (6.05, 29.85, 9.3)    # from the left end of the PCB to its start and end, and its height

# Power: a cable with a USB-C socket and a PD trigger at one end, and a 5.5 x 2.1 mm barrel plug at
# the other. A clip holds the handle of the plug, so the pull of the cable goes into the bottom and
# not into the jack. The clip is a ring with a slit and 2 tabs. It lies on a post with an M3
# heat-set insert at the left of the plug. An M3 x 10 screw closes the slit.
DC_JACK = (20.22, 6.65, 8.3)        # the bore of the jack: axis x and y, and the face of the jack along z
DC_PLUG_HANDLE_D = 9.0              # measured with calipers
CABLE_CLIP_FIT = 0.3                # the bore of the open clip is this much larger than the handle
CABLE_CLIP_WALL = 2.0
CABLE_CLIP_SLIT = 2.5
CABLE_CLIP_TAB = 2.0
CABLE_CLIP_Z = (11.0, 19.0)         # the clip starts 2.7 mm from the face of the jack
CABLE_CLIP_POST_XZ = (8.2, 15.0)
CABLE_CLIP_POST_R = 4.1
CABLE_CLIP_EAR_CHAMFER = 2.5        # on the 2 outer corners of the ear: no overhang above 45 degrees on the bed
CABLE_CLIP_INSERT_DEPTH = 7.5       # the pocket goes 1.1 mm into the plate, and 1.9 mm of plate stay under it
CABLE_CLIP_HOLE_R = 1.75

# The pusher. The pen does not move: a tube that is part of the bottom holds it, and a thumb screw
# locks it. A collar slides on the tube. Its 2 toes go through the plate and push the bot off the
# wall. A servo turns a crank, and the pin of the crank runs in a slot across the collar. A half
# turn moves the toes by 2 x CRANK_PIN_OFFSET, and the pin is at dead centre at both ends: there
# the servo carries no load, and an error of its angle moves the toes very little.
#   draw    the toes are level with the wall face, and the bot stands on the pen
#   insert  the toes are PEN_OUT out: push the pen in until it touches the wall, then lock it
#   travel  the toes are 2 x CRANK_PIN_OFFSET out, and the pen is off the wall
# The servo is on the centre line of the pen, between the pen and the board, with its shaft toward
# the pen. The board is in its way, so the bottom is STRETCH longer between them.
STRETCH = 13.0                      # the part of the bottom above STRETCH_Z moves this far up the wall
STRETCH_Z = -69.5                   # only the plate is at this z, and its section is constant for STRETCH_SLAB
STRETCH_SLAB = 1.3
PEN_X, UPSTREAM_PEN_Z = 45.0, -104.0
PEN_Z = UPSTREAM_PEN_Z - STRETCH
PEN_OUT = 8.0                       # the pen tip is this far from the wall face of the plate
PEN_BORE_R = 8.4                    # as the upstream pen holder
PEN_TUBE_R = 10.3                   # the upstream carriers have a 10.5 mm arc around the pen
PEN_TUBE_TOP_Y = 45.0
PEN_GROOVE = (0.8, 60.0)            # a V groove along the bore, on the side away from the screw: depth, and half of its angle
PEN_SCREW_Y = 37.5                  # the thumb screw: above the carriers, on the side toward the top of the bot
PEN_BOSS = (4.5, 14.0)              # radius of the boss for the insert of the screw, and its end face from the pen axis
PEN_RIB_Y = 25.5                    # the tube has a rib to the top wall of the bottom, above the collar

COLLAR_FIT = 0.2                    # between the tube and the bore of the collar, on the radius
COLLAR_WALL = 2.5
COLLAR_L = 15.0
COLLAR_GAP = 0.3                    # the collar is open over the rib and the boss: this much room each side
COLLAR_ROOM_R = 13.7                # the bottom keeps this radius free around the pen axis, below the rib
COLLAR_REST = 0.5                   # between the collar and the plate at travel
TOE_OFFSET = 14.5                   # each toe from the pen axis, along x
TOE_R = 3.0                         # also the radius of its dome
TOE_HOLE_R = 3.4
TOE_EAR_R = 3.5                     # the ear of the collar over each toe

CRANK_PIN_OFFSET = 6.0
CRANK_PIN_R = 2.0
CRANK_PIN_IN = 3.1                  # length of the pin in the slot
CRANK_HUB_R = 4.5
CRANK_ARM_RIM = 1.2                 # plastic around the pin, at the end of the arm
CRANK_T = 5.0
CRANK_GAP = 0.5                     # between the crank and the collar, and between the pin and the end of the slot
# The bore for the spline of the servo, radius and depth. A printed 4.8 mm bore (PETG) went on the
# shaft with a push by hand on 2026-12-05. A 4.7 mm bore stopped about 1 mm before the end, and the
# crank then jammed between the servo and the collar.
CRANK_SPLINE = (2.4, 2.4)
CRANK_SCREW = (1.15, 2.4, 1.6)      # the screw into the shaft: hole radius, and radius and depth of the recess for its head
SLOT_FIT = 0.15                     # between the pin and each side of the slot
SLOT_END = 0.3                      # between the pin and each end of the slot
SLOT_WALL = (1.2, 2.0)              # least plastic between the slot and the bore, and above and below the slot

# The servo (an MG90S or SG90 size, from the model in the upstream STEP). Along its shaft, from
# the top of its case: the shaft stands 3.0 out, the case is 28.8 long, and the 2 ears are 8.0 to
# 10.75 from the top. Across: the case is 22.75 x 12.2, the shaft is 6.04 from one end, and the
# holes of the ears are 27.7 apart. The cable comes out of the end near the shaft, at the back.
#
# The servo has no screws through its ears. As in the gstark/mural fork, it lies on a pad with
# each ear against a stop, and a clamp holds it: 2 M3 screws go straight down through the clamp
# into heat-set inserts in 2 bosses of the bottom, outside the ears. The bridge of the clamp
# presses the case on the pad, a cheek on each side keeps it in place across, and a tab behind the
# ear near the shaft keeps both ears on their stops.
SERVO_Y = 8.0                       # the shaft: the middle of the travel of the slot
SERVO_SHAFT = (2.3, 3.0)            # radius of the core of the spline, and its length out of the case
SERVO_CASE = (-16.71, 6.04, 6.1, 28.8)      # along x from the shaft: start and end; half of the thickness; length
SERVO_GEARBOX = (-8.8, 5.9, 5.9, 6.2)       # the narrow top of the case: start and end along x, half of the thickness, length
SERVO_EARS = (-21.58, 10.92, 8.0, 10.75)    # start and end along x; from the top of the case to their front and back
SERVO_EAR_HOLES = (-19.2, 8.5)
SERVO_CASE_GAP = 0.6                # between the crank and the top of the case
SERVO_STOP = (3.0, 6.0)             # the stop in front of each ear: half of its width, and its length along the shaft
SERVO_CLAMP_SCREW = (20.75, 20.1)   # the 2 clamp screws: from the middle of the case across, and from the top of the case
SERVO_BOSS_R = 4.1                  # 1.7 mm wall at the mouth of the insert pocket
SERVO_BOSS_DROP = 0.6               # the bosses end this far below the top of the case, so the screws press on the servo
SERVO_INSERT_DEPTH = 7.5            # takes an M3 x 6 to M3 x 10 screw
SERVO_PLINTH = (16.6, 23.6)         # a strip between the 2 bosses, as high as the pad: from the top of the case
SERVO_CLAMP_BRIDGE = (16.1, 24.1)   # the bridge of the clamp: from the top of the case
SERVO_CLAMP_T = 3.0
SERVO_CLAMP_LIFT = 0.02             # between the case and the bridge before the screws are tight
SERVO_CLAMP_CHEEK = (9.6, 0.22, 2.85)       # the cheeks: how far down the sides, their room to the case, their thickness
SERVO_CLAMP_CABLE = 23.1            # the cheek on the cable side ends here, from the top of the case
SERVO_CLAMP_TAB_GAP = 0.2           # between the ear and the tab behind it
SERVO_CLAMP_HOLE_R = 1.75
SERVO_SLIDE = 3.8                   # the servo goes in this far from its place, then slides home: the pin enters the slot

# The posts for the lower screw of each carrier. In upstream a shelf on the pen guide carries these
# 2 inserts.
CARRIER_POSTS = [(28.4, -92.85), (61.6, -92.85)]    # in upstream, before the stretch
CARRIER_POST_R = 4.5
CARRIER_SEAT_Y = 27.3

# What upstream has for its moving pen, in the upstream frame: (x0, y0, z0, x1, y1, z1). The script
# removes it. The guide ring around the pen is a cylinder, see clear_pen_zone().
UPSTREAM_PEN_PARTS = {
    "block between the top wall and the guide ring": (32.49, PLATE_TOP_Y, -130.0, 57.51, 31.0, -107.5),
    "shelf below the guide ring": (24.3, 15.5, -100.1, 65.7, 27.4, -82.7),
    "servo seat": (48.9, PLATE_TOP_Y, -96.1, 85.7, 15.8, -80.7),
}
UPSTREAM_RING = (13.15, 17.2, 4.1, 31.0)    # radius, radius at the plate, height of the chamfer at the plate, top
TOP_WALL_Z = -130.0                         # the inner face of the top wall, in upstream
TOP_RIM_FACE_Z = -133.25                    # outer face of the top rim, in upstream (before STRETCH)
SIDE_WALL_FACE_X = 122.0                    # outer face of the right side wall

# Left and right homing stops (brought over from variants/mks-dlc32-v2.1/enclosure.py, kept at the
# upstream ear height y = 30.3 because this build keeps the upstream motor carriers). The upstream
# ear has a 2.6 mm screw hole only 3.8 mm from the side wall. Each new ear moves the axis out to
# 8.5 mm from the side wall, carries an M3 tapered heat-set insert with a through-hole below it for
# a thumb screw, and sits on a 45 degree rib so it prints without supports. Coordinates before STRETCH.
HOMING_EAR = (122.0, 131.0, -119.0, -99.0)  # x0, x1, z0, z1: the upstream right homing ear to remove
HOMING_STOP_XZ = (130.5, -108.87)           # axis of the M3 heat-set insert / thumb screw (right side)
HOMING_EAR_TOP_Y = 30.3                     # flush with the top of the upstream side wall
HOMING_EAR_Z = (-113.1, -103.2)             # z span, matching the upstream ear
HOMING_EAR_X1 = 135.0                       # outer end: 4.5 mm from the screw axis (mouth r 2.67)
HOMING_EAR_T = 5.0                          # thickness at the outer end
HOMING_EAR_ROOT = 1.0                       # embedded into the side wall so the rounded wall corner stays manifold
HOMING_EAR_CORNER_R = 2.0                   # outer plan corner radius
HOMING_EAR_CHAMFER = 1.0                    # chamfer on the outer top edge
HOMING_SCREW_HOLE_R = 1.7                   # clearance through-hole below the insert for longer thumb screws

# Top WiFi antenna mount (brought over from variants/mks-dlc32-v2.1/enclosure.py). An RP-SMA female
# bulkhead jack of a U.FL pigtail goes through a 3 mm pad on the top rim at x 61, y 9.5, pointing up
# the wall (-z). A teardrop cutout through the 3 mm rim gives room for the hex flange and fingers
# while printing without supports. Coordinates before STRETCH.
ANTENNA_XY = (61.0, 9.5)                    # jack axis: clears both the pusher collar and the upper carrier boss
ANTENNA_HOLE_D = 6.6                        # for the 1/4-36 UNS thread (6.35 mm) of the RP-SMA jack
ANTENNA_PAD = (14.0, 17.5, 3.0)             # width along x, top y, thickness outside TOP_RIM_FACE_Z
ANTENNA_PAD_CHAMFER = 1.0                   # outer vertical edges and top outer edge
ANTENNA_BODY_HOLE_R = 6.5                   # teardrop radius through the rim for the hex flange and fingers
ANTENNA_BODY = (4.7, 20.0)                  # keep-out behind the pad for the check: radius and length (15 mm sleeve + 5 mm bend)

# For the checks: the board and what stands on its upper edge.
BOARD_PCB = (0.0, 0.0, -65.5, 90.0, 1.6, 4.5)
MOTOR_PLUGS = (8.3, 1.6, -63.5, 61.3, 20.0, -57.7)      # the 4 motor sockets, with room for plugs and wires
FIT_MIN = 0.14                      # least distance between 2 parts that slide on each other
BED_CHAMFER = 0.4                   # on a hole that opens on the bed, and on the tip of the pin

# The desk rig: a piece of the bottom with the tube, the toe holes and the seat of the servo, to
# test the pusher on the desk. Of the top wall it has only a strip, for the rib of the tube.
RIG_X = (13.0, 66.0)
RIG_WALL_HALF = 7.0                 # half of the width of the strip of top wall
# Cranks to find the bore that presses on the shaft of the servo. The grooves on the hub, opposite
# the arm, count the place in this list.
CRANK_BORE_SET = (4.8, 4.9, 5.0, 5.1)       # diameters
CRANK_BORE_MARK = (0.6, 0.4, 1.3)           # width, depth and pitch of the grooves
CRANK_BORE_SET_PITCH = 14.0                 # from crank to crank on the bed

# M3 tapered heat-set inserts: 5.0 mm at the wide end, 4.2 at the narrow end, 4.0 long. The pocket
# has the same taper, INSERT_GRIP smaller on the diameter, so a cold insert drops in ~2 mm and
# stands upright before the iron pushes it home.
INSERT_D_TOP, INSERT_D_BOTTOM, INSERT_L = 5.0, 4.2, 4.0
INSERT_GRIP = 0.2
INSERT_DEPTH = 5.4
INSERT_CHAMFER = 0.3
# The upstream bottom has straight 4.2 mm holes with a 0.6 mm chamfer (mouth radius 2.7 mm).
# taper_upstream_inserts() fills each active hole (the 4 board standoffs and 4 surviving carrier
# posts; the other 2 carrier posts are rebuilt in pusher_solids()) and re-cuts it as a tapered
# pocket. Coordinates before STRETCH.
UPSTREAM_INSERT_R = 2.7
UPSTREAM_BOARD_HOLES = [(4.0, -61.5), (4.0, 0.5), (86.0, -61.5), (86.0, 0.5)]
UPSTREAM_BOARD_HOLE = (0.0, INSERT_DEPTH)           # y of the mouth and depth
UPSTREAM_CARRIER_HOLES = [(-24.607, -82.146), (28.107, -125.860),
                          (61.893, -125.860), (114.607, -82.146)]
UPSTREAM_CARRIER_HOLE = (CARRIER_SEAT_Y, 6.0)       # y of the mouth and depth (matches upstream)
# The build has no cover. The 4 corner pads of the upstream bottom (3.5 mm radius, up to y 0) held
# the screws of a cover, each with a web to the nearest board standoff. remove_corner_pads() fills
# their holes in the plate and cuts each pad and its web off at the plate top, leaving the standoff.
CORNER_PADS = [(-4.4, -64.3), (94.4, -64.3), (-4.4, 4.1), (94.4, 4.1)]
CORNER_PAD_CUT_R = 4.2
UPSTREAM_BOARD_STANDOFF_R = 3.52            # upstream standoffs are r 3.50; 0.02 clearance avoids clipping STL vertices
M3_SCREW_HEAD = (2.9, 3.2)          # radius and height of the head of an M3 socket screw, for the checks

# The paths that must stay free below the board: (x0, y0, z0, x1, y1, z1). Each starts at the face
# of its connector. The DC plug is not a box: plug_paths() makes it from DC_JACK and DC_PLUG_HANDLE_D.
PLUG_PATH_END_Z = 50.0
PLUG_PATHS = {
    "USB plug and cable": (29.5, 1.25, 6.8, 42.1, 12.75, PLUG_PATH_END_Z),
    "SD card": (54.7, 1.05, 6.2, 69.4, 3.35, 22.0),
}
DC_PLUG_NAME = "DC plug and cable"

# The parts in the 3mf: object name -> (STL file, place of its centre on the bed for a new object).
# The bottom has no place: it keeps its own mesh frame.
PROJECT_PARTS = {
    "bottom.stl": ("bottom.stl", None),
    "oled bezel.stl": ("oled_bezel.stl", (41.0, 44.65)),
    "screen holder.stl": ("screen_holder.stl", (40.3, 89.65)),
    "cable clip.stl": ("cable_clip.stl", (41.4, 126.65)),
    "collar.stl": ("collar.stl", (297.4, 155.0)),
    "servo clamp.stl": ("servo_clamp.stl", (300.0, 190.0)),
    "crank.stl": ("crank.stl", (297.4, 215.0)),
}
# The gear and the moving pen holder of upstream. The pusher does not use them.
PROJECT_REMOVED = ("Spur Gear (20 teeth).stl", "pen.stl")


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


def zcone(x, y, r0, r1, z0, z1) -> TopoDS_Shape:
    """Cone along z: radius r0 at z0, r1 at z1 (z1 > z0)."""
    return BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(x, y, z0), gp_Dir(0, 0, 1)), r0, r1, z1 - z0).Shape()


def yprism(points, y0, y1) -> TopoDS_Shape:
    """A polygon of (x, z) points, extruded along y."""
    poly = BRepBuilderAPI_MakePolygon()
    for x, z in points:
        poly.Add(gp_Pnt(x, y0, z))
    poly.Close()
    return BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(poly.Wire()).Face(), gp_Vec(0, y1 - y0, 0)).Shape()


def xprism(points, x0, x1) -> TopoDS_Shape:
    """A polygon of (z, y) points, extruded along x."""
    poly = BRepBuilderAPI_MakePolygon()
    for z, y in points:
        poly.Add(gp_Pnt(x0, y, z))
    poly.Close()
    return BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(poly.Wire()).Face(), gp_Vec(x1 - x0, 0, 0)).Shape()


def zprism(points, z0, z1) -> TopoDS_Shape:
    """A polygon of (x, y) points, extruded along z."""
    poly = BRepBuilderAPI_MakePolygon()
    for x, y in points:
        poly.Add(gp_Pnt(x, y, z0))
    poly.Close()
    return BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(poly.Wire()).Face(), gp_Vec(0, 0, z1 - z0)).Shape()


def sphere(x, y, z, r) -> TopoDS_Shape:
    return BRepPrimAPI_MakeSphere(gp_Pnt(x, y, z), r).Shape()


def turn_x(s, angle) -> TopoDS_Shape:
    """The shape turned about the x axis by angle (radians)."""
    t = gp_Trsf()
    t.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0)), angle)
    return BRepBuilderAPI_Transform(s, t, True).Shape()


def mirror_x(s) -> TopoDS_Shape:
    """The shape mirrored about the centre plane x = PEN_X."""
    t = gp_Trsf()
    t.SetMirror(gp_Ax2(gp_Pnt(PEN_X, 0, 0), gp_Dir(1, 0, 0)))
    return BRepBuilderAPI_Transform(s, t, True).Shape()


def group(shapes) -> TopoDS_Shape:
    """The shapes as one compound, for the checks."""
    builder, c = BRep_Builder(), TopoDS_Compound()
    builder.MakeCompound(c)
    for s in shapes:
        builder.Add(c, s)
    return c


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


def unify(s):
    u = ShapeUpgrade_UnifySameDomain(s, True, True, False)
    u.Build()
    return u.Shape()


def fuse_many(shapes):
    if len(shapes) == 1:
        return shapes[0]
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


def distance(a, b):
    return BRepExtrema_DistShapeShape(a, b).Value()


def on_bed(s, turn=0.0):
    """The shape turned about x by turn (radians) and moved so its box starts at the origin. The
    STL axes are the bed axes, with z up."""
    if turn:
        s = turn_x(s, turn)
    b = bbox(s)
    return translate(s, -b[0], -b[1], -b[2])


def write_stl(s, path, deflection=0.05):
    BRepMesh_IncrementalMesh(s, deflection, False, 0.3, True)
    w = StlAPI_Writer()
    w.ASCIIMode = False
    if not w.Write(s, path):
        raise RuntimeError(f"STL write failed: {path}")


STL_RECORD = np.dtype([("n", "<3f4"), ("v", "<9f4"), ("a", "<u2")])


def read_stl(path):
    """(vertices, triangles) of a binary STL, with equal vertices merged."""
    data = Path(path).read_bytes()
    count = struct.unpack("<I", data[80:84])[0]
    points = np.frombuffer(data[84:84 + count * 50], dtype=STL_RECORD)["v"].reshape(-1, 3).astype(float)
    vertices, index = np.unique(np.round(points, 5), axis=0, return_inverse=True)
    triangles = index.reshape(-1, 3)
    flat = (triangles[:, 0] == triangles[:, 1]) | (triangles[:, 1] == triangles[:, 2]) | (triangles[:, 0] == triangles[:, 2])
    return vertices, triangles[~flat]


def open_edges(triangles):
    """The number of edges that do not have exactly 2 triangles. A closed mesh has 0."""
    edges = np.sort(np.concatenate([triangles[:, [0, 1]], triangles[:, [1, 2]], triangles[:, [2, 0]]]), axis=1)
    _, counts = np.unique(edges, axis=0, return_counts=True)
    return int((counts != 2).sum())


def insert_pocket(x, z, y_face, depth=INSERT_DEPTH):
    """A tapered pocket for a heat-set insert. It opens at y_face and goes toward the wall."""
    def r(d):
        return (INSERT_D_TOP - INSERT_GRIP - (INSERT_D_TOP - INSERT_D_BOTTOM) * d / INSERT_L) / 2

    def cone(ra, rb, a, b):
        """Radius ra at depth a, rb at depth b."""
        return ycone(x, z, rb, ra, y_face - b, y_face - a)
    c, e = INSERT_CHAMFER, 0.01                 # e: the pieces go this far into each other, and past the face
    return fuse_many([
        cone(r(c) + c + e, r(c), -e, c),
        cone(r(c - e), r(INSERT_L), c - e, INSERT_L),
        ycyl(x, z, r(INSERT_L), y_face - depth, y_face - (INSERT_L - e)),
    ])


def insert_pocket_z(x, y, z_face, depth=INSERT_DEPTH):
    """As insert_pocket(), but it opens at z_face and goes down the wall (+z)."""
    return translate(turn_x(insert_pocket(0.0, 0.0, 0.0, depth), -np.pi / 2), x, y, z_face)


# ----------------------------------------------------------------------------------------------
# The bottom
# ----------------------------------------------------------------------------------------------
def load_upstream_bottom():
    """The upstream bottom, sewn into a solid. The result is cached."""
    brep = os.path.join(CACHE, "upstream_bottom.brep")
    if not os.path.exists(brep) or os.path.getmtime(brep) < os.path.getmtime(UPSTREAM_BOTTOM_STL):
        os.makedirs(CACHE, exist_ok=True)
        mesh = TopoDS_Shape()
        StlAPI_Reader().Read(mesh, UPSTREAM_BOTTOM_STL)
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
            raise SystemExit("the upstream bottom mesh did not sew into a valid solid")
        BRepTools.Write_s(solid, brep)
    s = TopoDS_Shape()
    BRepTools.Read_s(s, brep, BRep_Builder())
    return s


def add_base_extension(b):
    """The bottom with the strip of plate below the board."""
    x0, _, _, x1, _, z1 = bbox(common(b, box(-BIG, WALL_FACE_Y + 1.0, 0.0, BIG, PLATE_TOP_Y - 0.5, BIG)))   # the plate at the lower end
    r, e = BASE_CORNER_R, z1 + BASE_EXTENSION
    y0, y1 = WALL_FACE_Y, PLATE_TOP_Y
    strip = [box(x0, y0, z1 - r - 1.0, x1, y1, e - r), box(x0 + r, y0, z1, x1 - r, y1, e),
             ycyl(x0 + r, e - r, r, y0, y1), ycyl(x1 - r, e - r, r, y0, y1)]
    return fuse_many([b] + strip)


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
    """The 2 posts for the OLED, with a fin between them. The lower post goes on to the lower edge
    of the plate, at edge_z: the 0.2 mm of plate between them would print as a sliver."""
    (x, z0), (_, z1) = OLED_POSTS
    r, y0, top = OLED_POST_R, PLATE_TOP_Y - 0.05, oled_post_top()
    if not z1 < edge_z < z1 + r + 1.0:
        raise SystemExit(f"the lower OLED post at z {z1} is not at the lower edge of the plate (z {edge_z:.2f})")
    return fuse_many([ycyl(px, pz, r, y0, top) for px, pz in OLED_POSTS] +
                     [box(x - OLED_FIN_T / 2, y0, z0, x + OLED_FIN_T / 2, top, z1), box(x - r, y0, z1, x + r, top, edge_z)])


def cable_clip_post_top():
    """The lower tab of the clip lies here: the slit is at the height of the axis of the plug."""
    return DC_JACK[1] - CABLE_CLIP_SLIT / 2 - CABLE_CLIP_TAB


def cable_clip_post():
    x, z = CABLE_CLIP_POST_XZ
    return ycyl(x, z, CABLE_CLIP_POST_R, PLATE_TOP_Y - 0.05, cable_clip_post_top())


def stretch(b):
    """The bottom with its part above STRETCH_Z moved up the wall by STRETCH, and plate in the gap."""
    def piece(z0, z1):
        return common(b, box(-BIG, -BIG, z0, BIG, BIG, z1))
    count = int(np.ceil(STRETCH / STRETCH_SLAB))
    t = STRETCH / count
    slab = piece(STRETCH_Z, STRETCH_Z + t)
    halves = [volume(piece(STRETCH_Z, STRETCH_Z + t / 2)), volume(piece(STRETCH_Z + t / 2, STRETCH_Z + t))]
    y0, y1 = bbox(slab)[1], bbox(slab)[4]
    if abs(halves[0] - halves[1]) > 1e-4 * halves[0] or y0 < WALL_FACE_Y - 0.01 or y1 > PLATE_TOP_Y + 0.01:
        raise SystemExit(f"the bottom is not only plate with a constant section at z {STRETCH_Z}..{STRETCH_Z + t:.2f}")
    fill = [translate(slab, dz=-t * (k + 1)) for k in range(count)]
    return fuse_many([piece(STRETCH_Z, BIG), translate(piece(-BIG, STRETCH_Z), dz=-STRETCH)] + fill)


def clear_pen_zone(b):
    """The stretched bottom without the guide ring, the shelf and the servo seat of the moving pen
    of upstream. The 2 inserts of the shelf come back on posts, see pusher_solids()."""
    r, r_plate, chamfer, top = UPSTREAM_RING
    gone = [box(x0, y0, z0 - STRETCH, x1, y1, z1 - STRETCH) for x0, y0, z0, x1, y1, z1 in UPSTREAM_PEN_PARTS.values()]
    gone += [ycyl(PEN_X, PEN_Z, r, PLATE_TOP_Y, top),
             ycone(PEN_X, PEN_Z, r_plate, r_plate - chamfer, PLATE_TOP_Y, PLATE_TOP_Y + chamfer)]
    return cut(b, fuse_many(gone))


def servo_top():
    """z of the top of the case of the servo: the crank is between it and the collar."""
    return collar_face_z() + CRANK_GAP + CRANK_T + SERVO_CASE_GAP


def servo_clamp_screws():
    """(x, z) of the 2 screws of the servo clamp."""
    x0, x1, _, _ = SERVO_CASE
    across, along = SERVO_CLAMP_SCREW
    return [(PEN_X + (x0 + x1) / 2 + side * across, servo_top() + along) for side in (-1, 1)]


def servo_seat():
    """(solids, holes): a pad under the case of the servo, a stop in front of each ear, and 2 bosses
    with a heat-set insert for the screws of the clamp."""
    top, e = servo_top(), 0.05
    x0, x1, half, length = SERVO_CASE
    _, _, ear_front, _ = SERVO_EARS
    width, depth = SERVO_STOP
    pad_y, boss_y = SERVO_Y - half, SERVO_Y + half - SERVO_BOSS_DROP
    solids_ = [box(PEN_X + x0 - 0.5, PLATE_TOP_Y - e, top + SERVO_GEARBOX[3], PEN_X + x1 + 0.5, pad_y, top + length + 0.5)]
    for x, end in zip(SERVO_EAR_HOLES, (x0, x1)):         # each stop is beside the case, 0.3 from it
        a, c = sorted((PEN_X + end + np.sign(end) * 0.3, PEN_X + x + np.sign(end) * width))
        solids_.append(box(a, PLATE_TOP_Y - e, top + ear_front - depth, c, SERVO_Y + half, top + ear_front))
    (sx0, _), (sx1, _) = screws = servo_clamp_screws()
    solids_.append(box(sx0, PLATE_TOP_Y - e, top + SERVO_PLINTH[0], sx1, pad_y, top + SERVO_PLINTH[1]))
    solids_ += [ycyl(x, z, SERVO_BOSS_R, PLATE_TOP_Y - e, boss_y) for x, z in screws]
    return solids_, [insert_pocket(x, z, boss_y, SERVO_INSERT_DEPTH) for x, z in screws]


def servo_clamp():
    """The clamp over the servo. It prints with its top face on the bed."""
    top = servo_top()
    x0, x1, half, _ = SERVO_CASE
    y0 = SERVO_Y + half + SERVO_CLAMP_LIFT
    y1 = y0 + SERVO_CLAMP_T
    z0, z1 = top + SERVO_CLAMP_BRIDGE[0], top + SERVO_CLAMP_BRIDGE[1]
    down, room, t = SERVO_CLAMP_CHEEK
    cheek_y = SERVO_Y + half - down
    left, right = PEN_X + x0 - room, PEN_X + x1 + room
    (sx0, _), (sx1, _) = screws = servo_clamp_screws()
    body = [box(sx0, y0, z0, sx1, y1, z1)] + [ycyl(x, z, SERVO_BOSS_R, y0, y1) for x, z in screws]
    body += [box(left - t, cheek_y, z0, left, y0 + 0.05, z1),
             box(right, cheek_y, z0, right + t, y0 + 0.05, top + SERVO_CLAMP_CABLE),
             box(right, cheek_y, top + SERVO_EARS[3] + SERVO_CLAMP_TAB_GAP, PEN_X + SERVO_EARS[1] - 0.02, y1, z0 + 0.1)]
    holes = [ycyl(x, z, SERVO_CLAMP_HOLE_R, y0 - 0.1, y1 + 0.1) for x, z in screws]
    return cut(fuse_many(body), fuse_many(holes))


def servo_clamp_screw_heads():
    """The heads of the 2 screws of the servo clamp, for the checks."""
    r, h = M3_SCREW_HEAD
    top = SERVO_Y + SERVO_CASE[2] + SERVO_CLAMP_LIFT + SERVO_CLAMP_T
    return group([ycyl(x, z, r, top, top + h) for x, z in servo_clamp_screws()])


def pusher_solids():
    """(solids, holes) that make the bottom of the pusher: the tube for the pen with its rib to the
    top wall and the boss for the thumb screw, the posts for the lower screws of the carriers, the
    seat of the servo, and the holes for the pen, the toes, the inserts and the screws."""
    e = 0.05
    wall = TOP_WALL_Z - STRETCH - PEN_Z                 # the inner face of the top wall, from the pen axis
    boss_r, boss_end = PEN_BOSS
    # The rib, from the side: a wedge that grows from the top wall at 45 degrees, a short bridge to
    # the tube above the collar, and a spine up the tube to the boss.
    side = [(wall - 0.5, PEN_RIB_Y - (-COLLAR_ROOM_R - wall + 0.5)), (-COLLAR_ROOM_R, PEN_RIB_Y), (-PEN_TUBE_R + 0.8, PEN_RIB_Y),
            (-PEN_TUBE_R + 0.8, PEN_SCREW_Y), (-boss_end, PEN_SCREW_Y), (-boss_end, CARRIER_SEAT_Y + 3.0),
            (wall - 0.5, CARRIER_SEAT_Y + 3.0)]
    solids_ = [ycyl(PEN_X, PEN_Z, PEN_TUBE_R, WALL_FACE_Y, PEN_TUBE_TOP_Y),
               xprism([(PEN_Z + z, y) for z, y in side], PEN_X - boss_r, PEN_X + boss_r),
               zcyl(PEN_X, PEN_SCREW_Y, boss_r, PEN_Z - boss_end, PEN_Z - PEN_TUBE_R + 0.8)]
    depth, half_angle = PEN_GROOVE
    root = PEN_BORE_R - 0.4                             # the V starts inside the bore
    half = (PEN_BORE_R + depth - root) * np.tan(np.radians(half_angle))
    holes = [ycyl(PEN_X, PEN_Z, PEN_BORE_R, WALL_FACE_Y - 0.1, PEN_TUBE_TOP_Y + 0.1),
             ycone(PEN_X, PEN_Z, PEN_BORE_R, PEN_BORE_R + 0.6, PEN_TUBE_TOP_Y - 0.6, PEN_TUBE_TOP_Y + e),
             yprism([(PEN_X - half, PEN_Z + root), (PEN_X + half, PEN_Z + root), (PEN_X, PEN_Z + PEN_BORE_R + depth)],
                    WALL_FACE_Y - 0.1, PEN_TUBE_TOP_Y + 0.1),
             insert_pocket_z(PEN_X, PEN_SCREW_Y, PEN_Z - boss_end, boss_end - PEN_BORE_R + 0.2)]
    for side_ in (-1, 1):                               # each toe hole, with a chamfer on the bed
        x = PEN_X + side_ * TOE_OFFSET
        holes += [ycyl(x, PEN_Z, TOE_HOLE_R, WALL_FACE_Y - 0.1, PLATE_TOP_Y + 0.1),
                  ycone(x, PEN_Z, TOE_HOLE_R + BED_CHAMFER + e, TOE_HOLE_R, WALL_FACE_Y - e, WALL_FACE_Y + BED_CHAMFER)]
    for x, z in CARRIER_POSTS:
        z -= STRETCH
        solids_.append(ycyl(x, z, CARRIER_POST_R, PLATE_TOP_Y - e, CARRIER_SEAT_Y))
        holes.append(insert_pocket(x, z, CARRIER_SEAT_Y, UPSTREAM_CARRIER_HOLE[1]))
    seat, seat_holes = servo_seat()
    return solids_ + seat, holes + seat_holes


def desk_rig(bottom):
    """The piece of the bottom for the test on the desk. It has no posts for the carriers."""
    x0, x1 = RIG_X
    neck = PEN_Z - COLLAR_ROOM_R - 1.0
    piece = common(bottom, fuse_many([box(PEN_X - RIG_WALL_HALF, -BIG, -BIG, PEN_X + RIG_WALL_HALF, BIG, neck + 0.01),
                                      box(x0, -BIG, neck, x1, BIG, servo_top() + SERVO_CASE[3] + 1.0)]))
    posts = [ycyl(x, z - STRETCH, CARRIER_POST_R + 0.05, PLATE_TOP_Y, BIG) for x, z in CARRIER_POSTS]
    return unify(cut(piece, fuse_many(posts)))


def _side(x0, x1, mirror):
    return (2 * PEN_X - x1, 2 * PEN_X - x0) if mirror else (x0, x1)


def homing_ear():
    """The right homing ear: a pad with an M3 heat-set insert for a thumb screw, on a 45 degree rib."""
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
    return cut(ear, fuse_many([insert_pocket(sx, sz, top), hole]))


def homing_ears(b):
    """The bottom part with wider heat-set insert homing ears in place of the upstream ears."""
    x0, x1, z0, z1 = HOMING_EAR
    for mirror in (False, True):
        a, c = _side(x0, x1, mirror)
        zone = box(a, -BIG, z0, c, BIG, z1)
        if volume(common(b, zone)) < 100.0:
            raise SystemExit("homing ear not found")
        ear = homing_ear()
        b = fuse_many([cut(b, zone), mirror_x(ear) if mirror else ear])
    return b


def antenna_mount(b):
    """The bottom part with the pad and the holes for the RP-SMA jack of the WiFi antenna."""
    ax, ay = ANTENNA_XY
    w, top, t = ANTENNA_PAD
    c, e = ANTENNA_PAD_CHAMFER, 0.01
    zf, zo = TOP_RIM_FACE_Z, TOP_RIM_FACE_Z - t
    x0, x1 = ax - w / 2, ax + w / 2
    pad = zprism([(x0, WALL_FACE_Y), (x1, WALL_FACE_Y), (x1, top), (x0, top)], zo, zf + 0.5)
    corners = [
        yprism([(x0 - e, zo + c + e), (x0 + c + e, zo - e), (x0 - e, zo - e)], WALL_FACE_Y - 1, top + 1),   # left outer vertical edge
        yprism([(x1 + e, zo + c + e), (x1 - c - e, zo - e), (x1 + e, zo - e)], WALL_FACE_Y - 1, top + 1),   # right outer vertical edge
        xprism([(zo - e, top + e), (zo - e, top - c - e), (zo + c + e, top + e)], x0 - 1, x1 + 1),          # top outer edge
        xprism([(zo - e, WALL_FACE_Y - e), (zo - e, WALL_FACE_Y + 0.5 + e), (zo + 0.5 + e, WALL_FACE_Y - e)], x0 - 1, x1 + 1),  # bed edge
    ]
    b = fuse_many([b, cut(pad, fuse_many(corners))])
    # the jack hole through the pad, and a teardrop hole through the rim for its body (it prints with y up)
    r = ANTENNA_BODY_HOLE_R
    tear = fuse_many([zcyl(ax, ay, r, zf - e, zf + 4.0),
                      zprism([(ax - r / np.sqrt(2), ay + r / np.sqrt(2)), (ax, ay + r * np.sqrt(2)),
                              (ax + r / np.sqrt(2), ay + r / np.sqrt(2)), (ax, ay)], zf - e, zf + 4.0)])
    return cut(b, fuse_many([zcyl(ax, ay, ANTENNA_HOLE_D / 2, zo - 1.0, zf + 0.5), tear]))


def antenna_jack_body():
    """Keep-out of the body of the RP-SMA jack behind the pad (after STRETCH), for the check."""
    ax, ay = ANTENNA_XY
    r, length = ANTENNA_BODY
    zf = TOP_RIM_FACE_Z - STRETCH
    return zcyl(ax, ay, r, zf + CLEARANCE_MIN + 0.1, zf + length)


def taper_upstream_inserts(b):
    """The bottom with tapered heat-set insert pockets in place of the upstream straight holes
    for the 4 board standoffs and the 4 surviving carrier posts."""
    holes = [(x, z, *UPSTREAM_BOARD_HOLE) for x, z in UPSTREAM_BOARD_HOLES]
    holes += [(x, z, *UPSTREAM_CARRIER_HOLE) for x, z in UPSTREAM_CARRIER_HOLES]
    fills = [ycyl(x, z, UPSTREAM_INSERT_R + 0.05, y - depth - 0.05, y) for x, z, y, depth in holes]
    b = fuse_many([b] + fills)
    return cut(b, fuse_many([insert_pocket(x, z, y, depth) for x, z, y, depth in holes]))


def remove_corner_pads(b):
    """The bottom without the 4 corner pads for the screws of a cover: each upstream insert hole is
    filled in the plate, and each pad and its web to the nearest board standoff are cut off at the
    plate top."""
    top, depth = UPSTREAM_BOARD_HOLE
    b = fuse_many([b] + [ycyl(x, z, UPSTREAM_INSERT_R + 0.05, top - depth - 0.05, top) for x, z in CORNER_PADS])
    r, y0, y1 = CORNER_PAD_CUT_R, PLATE_TOP_Y, top + 1.0
    cuts = []
    for px, pz in CORNER_PADS:
        sx, sz = min(UPSTREAM_BOARD_HOLES, key=lambda s: (s[0] - px) ** 2 + (s[1] - pz) ** 2)
        d = ((sx - px) ** 2 + (sz - pz) ** 2) ** 0.5
        nx, nz = -(sz - pz) / d * r, (sx - px) / d * r                             # across the web
        web = yprism([(px + nx, pz + nz), (sx + nx, sz + nz), (sx - nx, sz - nz), (px - nx, pz - nz)], y0, y1)
        cuts.append(cut(fuse_many([ycyl(px, pz, r, y0, y1), web]),
                        ycyl(sx, sz, UPSTREAM_BOARD_STANDOFF_R, y0 - 1.0, y1 + 1.0)))
    return cut(b, fuse_many(cuts))


def make_bottom():
    b = remove_corner_pads(taper_upstream_inserts(antenna_mount(homing_ears(load_upstream_bottom()))))
    b = add_base_extension(clear_pen_zone(stretch(b)))
    b = cut(b, box(*PORT_WALL))
    more, holes = pusher_solids()
    b = fuse_many([b, oled_posts(bbox(b)[5]), cable_clip_post()] + more)
    pockets = [insert_pocket(x, z, oled_post_top()) for x, z in OLED_POSTS]
    pockets.append(insert_pocket(*CABLE_CLIP_POST_XZ, cable_clip_post_top(), CABLE_CLIP_INSERT_DEPTH))
    return cut(b, fuse_many(pockets + holes))


# ----------------------------------------------------------------------------------------------
# The pusher
# ----------------------------------------------------------------------------------------------
def collar_r():
    """(bore, outer) radius of the collar."""
    return PEN_TUBE_R + COLLAR_FIT, PEN_TUBE_R + COLLAR_FIT + COLLAR_WALL


def slot_floor_z():
    """z of the closed end of the slot in the collar."""
    return PEN_Z + collar_r()[0] + SLOT_WALL[0]


def collar_face_z():
    """z of the face of the collar toward the servo, where the slot opens."""
    return slot_floor_z() + CRANK_PIN_IN + CRANK_GAP


def slot_height():
    """The middle of the slot above the lower end of the collar: at travel the collar is COLLAR_REST
    above the plate, and the pin is at its lowest."""
    return SERVO_Y - CRANK_PIN_OFFSET - (PLATE_TOP_Y + COLLAR_REST)


def toe_length():
    """From the lower end of the collar to the tips of the toes: at draw the tips are level with
    the wall face of the plate, and the pin is at its highest."""
    return SERVO_Y + CRANK_PIN_OFFSET - slot_height() - WALL_FACE_Y


def crank_angle(out):
    """The angle of the crank from draw (radians) that puts the toes this far out of the wall face."""
    return float(np.arccos(1.0 - out / CRANK_PIN_OFFSET))


def collar(out=0.0):
    """The collar, with its toes this far out of the wall face of the plate. It is a ring with a gap
    for the rib of the tube, an ear with a toe on each side, and a pad with the slot for the pin.
    The ears and the pad have the full length of the ring: the collar prints with its toes up, and
    then nothing hangs over."""
    ri, ro = collar_r()
    y0 = WALL_FACE_Y - out + toe_length()               # the lower end of the ring
    y1 = y0 + COLLAR_L
    slot_y, half = y0 + slot_height(), CRANK_PIN_R + SLOT_FIT
    reach = CRANK_PIN_OFFSET + CRANK_PIN_R + SLOT_END
    pad = reach + SLOT_WALL[1]
    face = collar_face_z()
    if slot_y - half - SLOT_WALL[1] < y0 - 1e-9:
        raise SystemExit("the slot of the collar is too low: raise SERVO_Y")
    body = [cut(ycyl(PEN_X, PEN_Z, ro, y0, y1), box(PEN_X - PEN_BOSS[0] - COLLAR_GAP, y0 - 1, PEN_Z - ro - 1,
                                                    PEN_X + PEN_BOSS[0] + COLLAR_GAP, y1 + 1, PEN_Z)),
            box(PEN_X - pad, y0, PEN_Z + ri * 0.7, PEN_X + pad, y1, face)]
    for side in (-1, 1):
        x = PEN_X + side * TOE_OFFSET
        body += [ycyl(x, PEN_Z, TOE_EAR_R, y0, y1), ycyl(x, PEN_Z, TOE_R, y0 - toe_length() + TOE_R, y0 + 0.01),
                 sphere(x, y0 - toe_length() + TOE_R, PEN_Z, TOE_R)]
    cuts = [ycyl(PEN_X, PEN_Z, ri, y0 - 0.1, y1 + 0.1),
            ycone(PEN_X, PEN_Z, ri + 0.5, ri, y0 - 0.01, y0 + 0.5), ycone(PEN_X, PEN_Z, ri, ri + 0.5, y1 - 0.5, y1 + 0.01),
            box(PEN_X - reach, slot_y - half, slot_floor_z(), PEN_X + reach, slot_y + half, face + 0.1)]
    return cut(fuse_many(body), fuse_many(cuts))


def crank(angle=0.0, slide=0.0, spline_r=CRANK_SPLINE[0], grooves=0):
    """The crank on the shaft of the servo: a hub and an arm, with the pin toward the collar. angle
    is from draw, in radians: the pin goes around on the -x side, away from the near ear stop of
    the servo. slide moves the crank along the shaft, away from the collar. grooves is the number
    of grooves on the hub, opposite the arm."""
    front = collar_face_z() + CRANK_GAP + slide
    back = front + CRANK_T
    hub_r, end_r = CRANK_HUB_R, CRANK_PIN_R + CRANK_ARM_RIM
    spline_depth = CRANK_SPLINE[1]
    hole_r, head_r, head_depth = CRANK_SCREW
    mark_w, mark_d, mark_pitch = CRANK_BORE_MARK
    pin_y = SERVO_Y + CRANK_PIN_OFFSET
    tip, c = front - CRANK_GAP - CRANK_PIN_IN, BED_CHAMFER
    body = fuse_many([zcyl(PEN_X, SERVO_Y, hub_r, front, back), zcyl(PEN_X, pin_y, end_r, front, back),
                      box(PEN_X - end_r, SERVO_Y, front, PEN_X + end_r, pin_y, back),
                      zcyl(PEN_X, pin_y, CRANK_PIN_R, tip + c, front + 0.01),
                      zcone(PEN_X, pin_y, CRANK_PIN_R - c, CRANK_PIN_R, tip, tip + c + 0.01)])       # a lead on the pin
    cuts = [zcyl(PEN_X, SERVO_Y, spline_r, back - spline_depth, back + 0.1), zcyl(PEN_X, SERVO_Y, hole_r, front - 0.1, back),
            zcone(PEN_X, SERVO_Y, spline_r, spline_r + c + 0.01, back - c, back + 0.01),              # the bore opens on the bed
            zcyl(PEN_X, SERVO_Y, head_r, front - 0.1, front + head_depth)]
    for k in range(grooves):
        x = PEN_X + (k - (grooves - 1) / 2) * mark_pitch
        cuts.append(box(x - mark_w / 2, SERVO_Y - hub_r - 1.0, front - 0.1, x + mark_w / 2, SERVO_Y - hub_r + mark_d, back + 0.1))
    t = gp_Trsf()
    t.SetRotation(gp_Ax1(gp_Pnt(PEN_X, SERVO_Y, 0), gp_Dir(0, 0, 1)), angle)
    return BRepBuilderAPI_Transform(cut(body, fuse_many(cuts)), t, True).Shape()


def crank_bore_set():
    """The cranks of CRANK_BORE_SET side by side, as they lie on the bed."""
    return group([translate(crank(spline_r=d / 2, grooves=k + 1), k * CRANK_BORE_SET_PITCH)
                  for k, d in enumerate(CRANK_BORE_SET)])


def servo(slide=0.0):
    """The servo in its seat, as boxes, for the checks."""
    top = servo_top() + slide
    x0, x1, half, length = SERVO_CASE
    gx0, gx1, ghalf, glen = SERVO_GEARBOX
    ex0, ex1, ear_front, ear_back = SERVO_EARS
    return group([box(PEN_X + x0, SERVO_Y - half, top + glen, PEN_X + x1, SERVO_Y + half, top + length),
                  box(PEN_X + gx0, SERVO_Y - ghalf, top, PEN_X + gx1, SERVO_Y + ghalf, top + glen + 0.01),
                  box(PEN_X + ex0, SERVO_Y - half, top + ear_front, PEN_X + ex1, SERVO_Y + half, top + ear_back),
                  zcyl(PEN_X, SERVO_Y, SERVO_SHAFT[0], top - SERVO_SHAFT[1], top + 0.01)])


def carriers():
    """The 2 motor carriers of upstream in their place on the stretched bottom, for the checks. They
    are solids 359 and 360 of the upstream STEP. The result is cached."""
    brep = os.path.join(CACHE, "carriers.brep")
    if not os.path.exists(brep) or os.path.getmtime(brep) < os.path.getmtime(UPSTREAM_STEP):
        reader = STEPControl_Reader()
        reader.ReadFile(UPSTREAM_STEP)
        reader.TransferRoots()
        found = list(solids(reader.OneShape()))
        pair = [found[i] for i in (359, 360)]
        for s_, (x0, x1) in zip(pair, ((-28.9, 35.3), (54.7, 118.9))):
            b = bbox(s_)
            if abs(b[0] - x0) > 0.1 or abs(b[3] - x1) > 0.1 or abs(b[1] - CARRIER_SEAT_Y) > 0.01:
                raise SystemExit("solids 359 and 360 of the upstream STEP are not the 2 carriers")
        os.makedirs(CACHE, exist_ok=True)
        BRepTools.Write_s(group(pair), brep)
    s_ = TopoDS_Shape()
    BRepTools.Read_s(s_, brep, BRep_Builder())
    return translate(s_, dz=-STRETCH)


# ----------------------------------------------------------------------------------------------
# The parts on the posts
# ----------------------------------------------------------------------------------------------
def screen_holder():
    """The plate behind the OLED. It lies on the 2 posts and the fin. A pad under each bare rail of
    the PCB carries the OLED. Between the rails the plate is open over the full width of the PCB,
    for the parts on the back of the PCB."""
    (sx, z0), (_, z1) = OLED_POSTS
    left, r = oled_left(), OLED_POST_R
    _, _, pz0, pz1 = oled_pocket()
    yb = oled_post_top()
    yt = yb + OLED_HOLDER_T
    (a0, a1), (b0, _) = OLED_RAILS
    body = fuse_many([box(left + a0, yb, pz0 - OLED_HOLDER_BAR, sx + r, yt, pz1 + OLED_HOLDER_BAR),
                      box(sx - r, yb, z0, sx + r, yt, z1)] +
                     [ycyl(sx, z, r, yb, yt) for z in (z0, z1)])
    body = cut(body, box(left + a1 + 0.2, yb - 0.1, pz0, left + b0 - 0.2, yt + 0.1, pz1))
    pads = [box(left + a, yt - 0.01, pz0 + 0.75, left + b, yt + OLED_HOLDER_PAD, pz1 - 0.75) for a, b in OLED_RAILS]
    holes = [ycyl(sx, z, OLED_SCREW_HOLE_R, yb - 0.1, yt + 0.1) for z in (z0, z1)]
    return cut(fuse_many([body] + pads), fuse_many(holes))


def oled_bezel():
    """The frame in front of the OLED, with a window and a rim around the PCB. At each post a spacer
    stands on the screen holder, so the plate stays OLED_GLASS_ROOM in front of the glass."""
    px0, px1, pz0, pz1 = oled_pocket()
    (w, h), r = OLED_RIM, OLED_POST_R
    y0 = oled_bezel_y()
    y1 = y0 + OLED_BEZEL_T
    seat = oled_post_top() + OLED_HOLDER_T
    x0, x1, z0, z1 = px0 - w, px1 + w, pz0 - w, pz1 + w
    rim = cut(box(x0, y0 - h, z0, x1, y0 + 0.01, z1), box(px0, y0 - h - 0.1, pz0, px1, y0 + 0.1, pz1))
    parts = [box(x0, y0, z0, x1, y1, z1), rim]
    for (x, z), zw in zip(OLED_POSTS, (z0, z1)):
        parts += [ycyl(x, z, r, seat, y1), box(x - r, y0, min(z, zw), x + r, y1, max(z, zw))]   # the spacer, and its ear to the plate
    a, e, wh = OLED_WINDOW
    left, cz = oled_left(), OLED_XZ[1]
    window = box(left + a, y0 - 0.1, cz - wh / 2, left + e, y1 + 0.1, cz + wh / 2)
    (p0, p1, plen), (m, depth) = OLED_PINS, OLED_PIN_RELIEF
    relief = box(left + p0 - m, y0 - 0.1, cz - plen / 2 - m, left + p1 + m, y0 + depth, cz + plen / 2 + m)
    holes = [ycyl(x, z, OLED_SCREW_HOLE_R, seat - 0.1, y1 + 0.1) for x, z in OLED_POSTS]
    return cut(fuse_many(parts), fuse_many([window, relief] + holes))


def cable_clip():
    """The clip for the handle of the DC plug: a ring with a slit toward the post, and a tab on each
    side of the slit. An M3 x 10 screw through the 2 tabs goes into the insert of the post."""
    jx, jy, _ = DC_JACK
    px, pz = CABLE_CLIP_POST_XZ
    z0, z1 = CABLE_CLIP_Z
    ri = (DC_PLUG_HANDLE_D + CABLE_CLIP_FIT) / 2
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


def screw_heads():
    """The heads of the 2 bezel screws and of the clip screw, for the checks."""
    r, h = M3_SCREW_HEAD
    top = oled_bezel_y() + OLED_BEZEL_T
    px, pz = CABLE_CLIP_POST_XZ
    clip_top = DC_JACK[1] + CABLE_CLIP_SLIT / 2 + CABLE_CLIP_TAB
    return [ycyl(x, z, r, top, top + h) for x, z in OLED_POSTS] + [ycyl(px, pz, r, clip_top, clip_top + h)]


def plug_paths():
    """The paths that must stay free below the board: the handle of the DC plug with its cable, a
    USB plug, and the SD card."""
    jx, jy, face = DC_JACK
    paths = {DC_PLUG_NAME: zcyl(jx, jy, DC_PLUG_HANDLE_D / 2, face, PLUG_PATH_END_Z)}
    paths.update({name: box(*b) for name, b in PLUG_PATHS.items()})
    return paths


# ----------------------------------------------------------------------------------------------
# Checks
# ----------------------------------------------------------------------------------------------
def check(parts):
    """A list of problems: a part that is not one valid solid, 2 parts that overlap, or a part in or
    too near a plug path. The parts lie on each other, so only an overlap counts between them."""
    problems = []
    for name, s in parts.items():
        if len([p for p in solids(s) if volume(p) > 1.0]) != 1 or not BRepCheck_Analyzer(s).IsValid():
            problems.append(f"the {name} is not one valid solid")
    names = list(parts)
    for i, a in enumerate(names):
        for b in names[i + 1:]:
            ov = volume(common(parts[a], parts[b]))
            if ov > 0.01:
                problems.append(f"the {a} overlaps the {b} by {ov:.2f} mm3")
    for k, head in enumerate(screw_heads()):
        for name, s in parts.items():
            ov = volume(common(head, s))
            if ov > 0.01:
                problems.append(f"screw head {k} overlaps the {name} by {ov:.2f} mm3")
    for path_name, path in plug_paths().items():
        for name, s in parts.items():
            if (path_name, name) == (DC_PLUG_NAME, "cable clip"):
                continue                                    # the clip holds the handle of this plug
            gap = distance(path, s)
            if volume(common(path, s)) > 0.01 or gap < CLEARANCE_MIN:
                problems.append(f"the {name} is {gap:.2f} mm from the path of the {path_name}")
    return problems


def check_pusher(bottom):
    """(problems, lines) for the pusher. The lines give the distances at draw, insert and travel."""
    problems, lines = [], []
    end = servo_top() + SERVO_CASE[3]
    zone = common(bottom, box(PEN_X - 45, -BIG, PEN_Z - 35, PEN_X + 45, BIG, end + 5))     # the part of the bottom around the pusher
    fixed = {"bottom": zone, "servo": servo(), "carriers": carriers(), "board": box(*BOARD_PCB), "motor plugs": box(*MOTOR_PLUGS)}

    def need(a_name, a, b_name, b, least):
        """a and b must not overlap, and must be at least this far apart. Returns the distance."""
        ov, gap = volume(common(a, b)), distance(a, b)
        if ov > 0.01:
            problems.append(f"the {a_name} overlaps the {b_name} by {ov:.2f} mm3")
        elif gap < least - 1e-6:
            problems.append(f"the {a_name} is {gap:.2f} mm from the {b_name}: the least is {least}")
        return gap

    need("servo", fixed["servo"], "bottom", zone, 0.0)                  # it lies on its seat
    clamp, heads = servo_clamp(), servo_clamp_screw_heads()
    need("servo clamp", clamp, "servo", fixed["servo"], 0.0)            # it lies on the case
    need("servo clamp", clamp, "bottom", zone, SERVO_BOSS_DROP)         # the screws press on the servo, not on the bosses
    need("heads of the clamp screws", heads, "servo clamp", clamp, 0.0)
    lines.append(f"servo clamp and its screw heads to the carriers "
                 f"{min(need('servo clamp', clamp, 'carriers', fixed['carriers'], CLEARANCE_MIN), need('heads of the clamp screws', heads, 'carriers', fixed['carriers'], CLEARANCE_MIN)):.2f} mm, "
                 f"to the collar {need('servo clamp', clamp, 'collar', collar(), CLEARANCE_MIN):.2f} mm, "
                 f"to the crank {need('servo clamp', clamp, 'crank', group([crank(a_) for a_ in (0.0, np.pi / 2, np.pi)]), CLEARANCE_MIN):.2f} mm")
    need("carriers", fixed["carriers"], "bottom", zone, 0.0)            # they lie on their posts
    lines.append(f"servo to the board {need('servo', fixed['servo'], 'board', fixed['board'], CLEARANCE_MIN):.2f} mm, "
                 f"to the motor plugs {need('servo', fixed['servo'], 'motor plugs', fixed['motor plugs'], CLEARANCE_MIN):.2f} mm")
    lines.append(f"tube to the carriers {distance(cut(ycyl(PEN_X, PEN_Z, PEN_TUBE_R, 26.0, 31.5), box(PEN_X - PEN_BOSS[0], 0, PEN_Z - 30, PEN_X + PEN_BOSS[0], 40, PEN_Z)), fixed['carriers']):.2f} mm")
    jack = antenna_jack_body()
    jack_bottom = need("antenna jack", jack, "bottom", zone, CLEARANCE_MIN)
    jack_carriers = need("antenna jack", jack, "carriers", fixed["carriers"], CLEARANCE_MIN)
    jack_collar = BIG
    states = {"draw": 0.0, "half way": CRANK_PIN_OFFSET, "insert": PEN_OUT, "travel": 2 * CRANK_PIN_OFFSET}
    for state, out in states.items():
        angle = crank_angle(out)
        c, k = collar(out), crank(angle)
        tips = WALL_FACE_Y - bbox(c)[1]
        if abs(tips - out) > 0.01:
            problems.append(f"at {state} the toes are {tips:.2f} mm out, not {out}")
        gaps = {"bottom": need(f"collar at {state}", c, "bottom", zone, FIT_MIN),
                "servo": need(f"collar at {state}", c, "servo", fixed["servo"], CLEARANCE_MIN),
                "carriers": need(f"collar at {state}", c, "carriers", fixed["carriers"], CLEARANCE_MIN),
                "crank": need(f"crank at {state}", k, "collar", c, FIT_MIN)}
        jack_collar = min(jack_collar, need("antenna jack", jack, f"collar at {state}", c, CLEARANCE_MIN))
        need(f"crank at {state}", k, "bottom", zone, CLEARANCE_MIN)
        need(f"crank at {state}", k, "servo", fixed["servo"], 0.0)       # the shaft is in its bore
        lines.append(f"{state:8s} crank {np.degrees(angle):5.1f} deg, toes {tips:5.2f} mm out, pen {PEN_OUT - tips:5.2f} mm past them: "
                     f"collar to the bottom {gaps['bottom']:.2f}, to the servo {gaps['servo']:.2f}, to the carriers {gaps['carriers']:.2f}, "
                     f"to the crank {gaps['crank']:.2f} mm")
    lines.append(f"antenna jack to the bottom {jack_bottom:.2f} mm, to the carriers {jack_carriers:.2f} mm, to the collar {jack_collar:.2f} mm")
    # To build it: the collar goes down the tube before the carriers go on. Then the servo goes in
    # with its crank SERVO_SLIDE from its place, and slides home.
    for lift in np.arange(4.0, PEN_TUBE_TOP_Y + toe_length(), 4.0):
        if volume(common(collar(-lift), zone)) > 0.01:
            problems.append(f"the collar does not go down the tube: it hits the bottom {lift:.0f} mm above draw")
    for state, out in states.items():
        if volume(common(crank(crank_angle(out), SERVO_SLIDE), collar(out))) > 0.01:
            problems.append(f"at {state} the pin is still in the slot when the servo is {SERVO_SLIDE} mm from its place")
    back = group([servo(SERVO_SLIDE), crank(0.0, SERVO_SLIDE)])
    if volume(common(back, zone)) > 0.01:
        problems.append(f"the servo cannot go in {SERVO_SLIDE} mm from its place: it hits the bottom")
    reach = np.hypot(collar_face_z() - CRANK_PIN_IN / 2 - PEN_Z, CRANK_PIN_OFFSET)      # the pin, from the pen axis, at half way
    lines.append(f"the pin pushes at most {reach:.1f} mm from the pen axis; the collar is {COLLAR_L} mm long, "
                 f"{COLLAR_L / (2 * 0.3 * reach):.2f} x the length where it can jam at a friction of 0.3")
    return problems, lines


# ----------------------------------------------------------------------------------------------
# The 3mf of Bambu Studio
# ----------------------------------------------------------------------------------------------
def mesh_xml(template, vertices, triangles):
    """An object file of the 3mf with a new mesh. The template is another object file."""
    head = template[:template.index("<vertices>") + len("<vertices>")]
    tail = template[template.index("</triangles>"):]
    body = "\n" + "".join(f'     <vertex x="{p[0]:.6g}" y="{p[1]:.6g}" z="{p[2]:.6g}"/>\n' for p in vertices)
    body += "    </vertices>\n    <triangles>\n"
    body += "".join(f'     <triangle v1="{i}" v2="{j}" v3="{k}"/>\n' for i, j, k in triangles) + "    "
    return head + body + tail


def object_ids(settings):
    """Object name -> object id, from the model settings of the 3mf."""
    return {name: oid for oid, name in re.findall(r'<object id="(\d+)">\s*<metadata key="name" value="([^"]+)"', settings)}


def replace_mesh(files, oid, vertices, triangles, bed_height):
    """Give object oid a new mesh. With a bed_height, the part lies on the bed: its place on the
    plate stays, and its item moves to half of the height."""
    model = files["3D/3dmodel.model"].decode()
    path = re.search(rf'<object id="{oid}"[^>]*>\s*<components>\s*<component p:path="/([^"]+)"', model).group(1)
    files[path] = mesh_xml(files[path].decode(), vertices, triangles).encode()
    if bed_height is not None:
        item = re.search(rf'(<item objectid="{oid}" [^>]*transform=")([^"]+)"', model)
        tr = item.group(2).split()
        tr[11] = f"{bed_height / 2:g}"
        files["3D/3dmodel.model"] = model.replace(item.group(0), item.group(1) + " ".join(tr) + '"').encode()
    settings = files["Metadata/model_settings.config"].decode()
    block = re.search(rf'  <object id="{oid}">.*?\n  </object>\n', settings, re.DOTALL).group(0)
    new_block = re.sub(r'face_count="\d+"', f'face_count="{len(triangles)}"', block)
    files["Metadata/model_settings.config"] = settings.replace(block, new_block).encode()


def add_object(files, name, vertices, triangles, bed_xy, bed_height):
    """Add a part that lies on the bed, on plate 1, with filament 1."""
    model = files["3D/3dmodel.model"].decode()
    settings = files["Metadata/model_settings.config"].decode()
    oid = max(map(int, re.findall(r'<object id="(\d+)"', model))) + 2
    cid = oid - 1
    number = max(int(n) for n in re.findall(r"object_(\d+)\.model", " ".join(files))) + 1
    path = f"3D/Objects/object_{number}.model"
    template = next(files[k].decode() for k in files if k.startswith("3D/Objects/"))
    xml = mesh_xml(template, vertices, triangles)
    xml = re.sub(r'<object id="\d+" p:UUID="[0-9a-f]{4}', f'<object id="{cid}" p:UUID="{number:04x}', xml, count=1)
    files[path] = xml.encode()
    place = f"1 0 0 0 1 0 0 0 1 {bed_xy[0]:g} {bed_xy[1]:g} {bed_height / 2:g}"
    model = model.replace(" </resources>", (
        f'  <object id="{oid}" p:UUID="{number:08x}-61cb-4c03-9d28-80fed5dfa1dc" type="model">\n   <components>\n'
        f'    <component p:path="/{path}" objectid="{cid}" p:UUID="{number:04x}0000-b206-40ff-9872-83e8017abed1" '
        f'transform="1 0 0 0 1 0 0 0 1 0 0 0"/>\n   </components>\n  </object>\n </resources>'))
    model = model.replace(" </build>", (
        f'  <item objectid="{oid}" p:UUID="{oid:08x}-b1ec-4553-aec9-835e5b724bb4" transform="{place}" printable="1"/>\n </build>'))
    files["3D/3dmodel.model"] = model.encode()
    rels = files["3D/_rels/3dmodel.model.rels"].decode()
    rel_id = max(int(n) for n in re.findall(r'Id="rel-(\d+)"', rels)) + 1
    files["3D/_rels/3dmodel.model.rels"] = rels.replace("</Relationships>", (
        f' <Relationship Target="/{path}" Id="rel-{rel_id}" '
        f'Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>\n</Relationships>')).encode()
    faces = len(triangles)
    settings = settings.replace("  <plate>", (
        f'  <object id="{oid}">\n    <metadata key="name" value="{name}"/>\n    <metadata key="extruder" value="1"/>\n'
        f'    <metadata face_count="{faces}"/>\n    <part id="{cid}" subtype="normal_part">\n'
        f'      <metadata key="name" value="{name}"/>\n      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>\n'
        f'      <metadata key="source_file" value="{name}"/>\n      <metadata key="source_object_id" value="0"/>\n'
        f'      <metadata key="source_volume_id" value="0"/>\n      <metadata key="source_offset_x" value="0"/>\n'
        f'      <metadata key="source_offset_y" value="0"/>\n      <metadata key="source_offset_z" value="0"/>\n'
        f'      <mesh_stat face_count="{faces}" edges_fixed="0" degenerate_facets="0" facets_removed="0" '
        f'facets_reversed="0" backwards_edges="0"/>\n    </part>\n  </object>\n  <plate>'), 1)
    identify = max(map(int, re.findall(r'key="identify_id" value="(\d+)"', settings))) + 10
    settings = settings.replace("  </plate>", (
        f'    <model_instance>\n      <metadata key="object_id" value="{oid}"/>\n      <metadata key="instance_id" value="0"/>\n'
        f'      <metadata key="identify_id" value="{identify}"/>\n    </model_instance>\n  </plate>'), 1)
    last = list(re.finditer(r"   <assemble_item [^\n]*\n", settings))[-1].end()
    settings = settings[:last] + f'   <assemble_item object_id="{oid}" instance_id="0" transform="{place}" offset="0 0 0" />\n' + settings[last:]
    files["Metadata/model_settings.config"] = settings.encode()
    cuts = files["Metadata/cut_information.xml"].decode()
    count = len(re.findall("<object id=", cuts)) + 1
    files["Metadata/cut_information.xml"] = cuts.replace("</objects>", (
        f' <object id="{count}">\n  <cut_id id="0" check_sum="1" connectors_cnt="0"/>\n </object>\n</objects>')).encode()


def remove_object(files, oid):
    """Take a part out of the 3mf: its mesh, its place on the plate and its settings."""
    model = files["3D/3dmodel.model"].decode()
    path = re.search(rf'<object id="{oid}"[^>]*>\s*<components>\s*<component p:path="/([^"]+)"', model).group(1)
    del files[path]
    model = re.sub(rf'  <object id="{oid}" .*?</object>\n', "", model, count=1, flags=re.DOTALL)
    files["3D/3dmodel.model"] = re.sub(rf'  <item objectid="{oid}" [^\n]*\n', "", model, count=1).encode()
    rels = files["3D/_rels/3dmodel.model.rels"].decode()
    files["3D/_rels/3dmodel.model.rels"] = re.sub(rf' <Relationship Target="/{re.escape(path)}"[^\n]*\n', "", rels).encode()
    settings = files["Metadata/model_settings.config"].decode()
    settings = re.sub(rf'  <object id="{oid}">.*?\n  </object>\n', "", settings, count=1, flags=re.DOTALL)
    settings = re.sub(rf'    <model_instance>\s*<metadata key="object_id" value="{oid}"/>.*?</model_instance>\n', "",
                      settings, count=1, flags=re.DOTALL)
    files["Metadata/model_settings.config"] = re.sub(rf'   <assemble_item object_id="{oid}" [^\n]*\n', "", settings, count=1).encode()
    # The entries of the cut information are all the same, and Bambu Studio counts them from 1.
    cuts = files["Metadata/cut_information.xml"].decode()
    last = list(re.finditer(r' <object id="\d+">.*?</object>\n', cuts, re.DOTALL))[-1]
    files["Metadata/cut_information.xml"] = (cuts[:last.start()] + cuts[last.end():]).encode()


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def project_has_other_edits(path):
    """True if the 3mf is not the file of the last commit and not the last file that this script
    wrote. Then someone saved it from Bambu Studio, and a write would erase that."""
    now = sha256(path)
    record = os.path.join(CACHE, "project.sha256")
    if os.path.exists(record) and Path(record).read_text().strip() == now:
        return False
    repo = subprocess.run(["git", "rev-parse", "--show-toplevel"], cwd=HERE, capture_output=True, text=True, check=False).stdout.strip()
    if not repo:
        return True                                     # not in a git repository: nothing to compare with
    committed = subprocess.run(["git", "show", "HEAD:" + os.path.relpath(path, repo)], cwd=repo, capture_output=True, check=False)
    return committed.returncode != 0 or hashlib.sha256(committed.stdout).hexdigest() != now


def write_project(path, force):
    if project_has_other_edits(path) and not force:
        raise SystemExit(f"{os.path.basename(path)} has changes that this script did not make. "
                         "Commit or copy the file, or run with --force to write over them.")
    with zipfile.ZipFile(path) as z:
        infos = z.infolist()
        files = {i.filename: z.read(i) for i in infos}
    for name in PROJECT_REMOVED:
        oid = object_ids(files["Metadata/model_settings.config"].decode()).get(name)
        if oid is not None:
            remove_object(files, oid)
    for name, (stl, bed_xy) in PROJECT_PARTS.items():
        vertices, triangles = read_stl(os.path.join(STL_OUT, stl))
        if bed_xy is None:
            vertices, height = vertices - np.array(BOTTOM_MESH_OFFSET), None
        else:
            low, high = vertices.min(0), vertices.max(0)
            vertices, height = vertices - (low + high) / 2, high[2] - low[2]
        oid = object_ids(files["Metadata/model_settings.config"].decode()).get(name)
        if oid is None:
            add_object(files, name, vertices, triangles, bed_xy, height)
        else:
            replace_mesh(files, oid, vertices, triangles, height)
    with zipfile.ZipFile(path + ".tmp", "w", zipfile.ZIP_DEFLATED) as z:
        for i in infos:
            if i.filename in files:
                z.writestr(i, files.pop(i.filename))
        for name in sorted(files):
            z.writestr(name, files[name])
    shutil.move(path + ".tmp", path)
    os.makedirs(CACHE, exist_ok=True)
    with open(os.path.join(CACHE, "project.sha256"), "w") as f:
        f.write(sha256(path))
    print(f"wrote {os.path.basename(path)}. Its plate pictures are old until Bambu Studio saves it.")


# ----------------------------------------------------------------------------------------------
def main(args):
    print("Making the bottom...")
    bottom = make_bottom()
    print("Making the screen holder, the OLED bezel, the cable clip, the collar, the crank and the servo clamp...")
    parts = {"bottom": bottom, "screen holder": screen_holder(), "OLED bezel": oled_bezel(), "cable clip": cable_clip(),
             "collar": collar(), "crank": crank(), "servo clamp": servo_clamp()}
    problems = check(parts)
    print("Checking the pusher...")
    pusher_problems, lines = check_pusher(bottom)
    problems += pusher_problems
    print("  " + "\n  ".join(lines))
    # How each part lies on the bed. The bottom keeps the board frame: Bambu Studio turns it.
    printed = {
        "bottom.stl": bottom,
        "screen_holder.stl": on_bed(parts["screen holder"], np.pi / 2),     # its back face on the bed, the pads up
        "oled_bezel.stl": on_bed(parts["OLED bezel"], -np.pi / 2),          # its front face on the bed
        "cable_clip.stl": on_bed(parts["cable clip"]),                      # one end of the ring on the bed
        "collar.stl": on_bed(parts["collar"], -np.pi / 2),                  # its upper end on the bed, the toes up
        "crank.stl": on_bed(parts["crank"], np.pi),                         # the face toward the servo on the bed, the pin up
        "servo_clamp.stl": on_bed(parts["servo clamp"], -np.pi / 2),        # its top face on the bed, the cheeks up
    }
    os.makedirs(STL_OUT, exist_ok=True)
    for name, s in printed.items():
        path = os.path.join(STL_OUT, name)
        write_stl(s, path)
        vertices, triangles = read_stl(path)
        size = vertices.max(0) - vertices.min(0)
        edges = open_edges(triangles)
        print(f"  {name:18s} {volume(s):9.1f} mm3   {size[0]:6.2f} x {size[1]:6.2f} x {size[2]:6.2f} mm")
        if edges:
            problems.append(f"the mesh of {name} has {edges} open edges")
    if "--rig" in args:
        rig = desk_rig(bottom)
        if len(list(solids(rig))) != 1 or not BRepCheck_Analyzer(rig).IsValid():
            problems.append("the desk rig is not one valid solid")
        write_stl(on_bed(rig, np.pi / 2), os.path.join(STL_OUT, "desk_rig.stl"))    # the wall face on the bed
        vertices, triangles = read_stl(os.path.join(STL_OUT, "desk_rig.stl"))
        size = vertices.max(0) - vertices.min(0)
        print(f"  {'desk_rig.stl':18s} {volume(rig):9.1f} mm3   {size[0]:6.2f} x {size[1]:6.2f} x {size[2]:6.2f} mm")
        if open_edges(triangles):
            problems.append(f"the mesh of desk_rig.stl has {open_edges(triangles)} open edges")
        cranks = crank_bore_set()
        if len(list(solids(cranks))) != len(CRANK_BORE_SET) or not BRepCheck_Analyzer(cranks).IsValid():
            problems.append("the crank bore set is not one valid solid for each bore")
        write_stl(on_bed(cranks, np.pi), os.path.join(STL_OUT, "crank_bore_set.stl"))   # as crank.stl, the pins up
        vertices, triangles = read_stl(os.path.join(STL_OUT, "crank_bore_set.stl"))
        size = vertices.max(0) - vertices.min(0)
        print(f"  {'crank_bore_set.stl':18s} {volume(cranks):9.1f} mm3   {size[0]:6.2f} x {size[1]:6.2f} x {size[2]:6.2f} mm")
        if open_edges(triangles):
            problems.append(f"the mesh of crank_bore_set.stl has {open_edges(triangles)} open edges")
    if problems:
        raise SystemExit("FAIL\n  " + "\n  ".join(problems))
    print("PASS: each part is one valid solid, no part overlaps another, the plug paths are free, and the pusher moves free")
    if "--3mf" in args:
        write_project(PROJECT_3MF, "--force" in args)


if __name__ == "__main__":
    main(sys.argv[1:])
