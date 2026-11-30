#ifndef MuralVariant_h
#define MuralVariant_h

// The MKS DLC32 V2.1 variant: a Makerbase MKS DLC32 V2.1 or V2.2 board with the printed parts of
// this folder. See README.md here, and variants/tmc2209-fluidnc/mural_variant.h for what a variant header is.

// Board: the pins are in src/pins.h.
#define MURAL_BOARD_MKS_DLC32

// Motor direction. Neither channel is inverted: the left motor is mounted mirrored, and its plug
// sits the other way round from the right one, which reverses it. See "Motor plugs" in README.md.
#define LEFT_DIR_INVERTED false
#define RIGHT_DIR_INVERTED false

// Pen servo signal: the S pin of the Probe connector J12 (IO22), next to its 5V and GND, so the
// servo needs one 3-pin plug. The board default is 32, the S pin of J18. See "Servo signal on J18".
#define PEN_SERVO_PIN 22

// Pen: the servo horn moves the pen holder in a slot, with no gear and no rack. See src/pen.h.
#define PEN_HORN_LIFT

// Distance from the middle of the pulley to the wall. The motors are 13 mm closer to the wall
// than in the main build (MOTOR_DROP in enclosure.py): 28 mm from the plate. The Mural stands on
// ball rollers, 1.5 mm from the wall (ROLLER_STANDOFF). [mm]
#define MID_PULLEY_TO_WALL_MM 29.5

// Length of a fully retracted belt that hits its stop screw, from the point where the strand to
// the hook meets the pulley. The belt wraps the pulley a little further, leaves through the fan
// exit (enclosure.py, FAN_ANGLES), goes over the shoulder and the corner of the bottom part to the
// homing stop, an M3 thumb screw, and its loop stops on the far side of the screw head. With the
// slot of the top rim this was 86.2 mm. The fan exit makes the path 27.9 mm shorter (same method,
// taut belt on a section of bottom.stl at belt height, 2026-11-30). Calculated from the model, not
// measured on printed parts yet. [mm]
#define HOMED_STEP_OFFSET_MM 58.3

#endif
