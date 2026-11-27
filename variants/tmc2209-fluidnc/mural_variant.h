#ifndef MuralVariant_h
#define MuralVariant_h

// The main Mural build: the TMC2209 Pen/Laser FluidNC CNC Controller with the printed parts in
// STLs/ and the parts in BOM.md.
//
// A variant is a board with a set of printed parts. Each variant has a folder in variants/ with
// this header. The header selects the board and sets every value that the mechanics change. The
// firmware in src/ is shared by all variants and reads only these flags. The PlatformIO env of a
// variant puts its folder on the include path (platformio.ini).

// Board: the pins are in src/pins.h.
#define MURAL_BOARD_FLUIDNC

// Pen: gear and rack. Define PEN_HORN_LIFT for a pen holder that a servo horn moves in a slot.

// Distance from the middle of the pulley to the wall. [mm]
#define MID_PULLEY_TO_WALL_MM 41.0

// Length of a fully retracted belt that hits its stop screw, from the outer edge of the screw to
// the point where the belt meets the pulley. [mm]
#define HOMED_STEP_OFFSET_MM 40.0

#endif
