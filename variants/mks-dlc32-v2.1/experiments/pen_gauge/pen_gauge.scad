// Gauge pen for the horn-lift pen holder.
//
// The rod goes into the pen holder like a marker, and the clamp bolt holds it. The collar rests on
// the back end of the holder, so the gauge always sits at the same depth. The blade above the
// collar has ruler ticks: 1 mm ticks, a longer tick every 5 mm and a number every 10 mm. Zero is at
// the top face of the collar.
//
// Use: prop the phone still, and read or track the ticks. The ticks also give the camera its scale.
//
// Sizes (pen_lift.py, enclosure.py, output/stl/pen_holder.stl):
//   pen bore 16.8 mm with 2 ribs at r 8.5, end lip 14 mm, holder 51.6 mm long.
//   ROD_L 40 ends 11 mm before the wall end, so the rod never reaches the end lip.
//
// Print standing on the rod end, no supports.

include <BOSL2/std.scad>

$fa = $preview ? 12 : 2;
$fs = $preview ? 1  : 0.25;

ROD_D = 13.0;        // 16.8 mm bore: the bolt pushes the rod into the V of the 2 ribs
ROD_L = 40.0;
COLLAR_D = 18.0;     // rests on the back end of the holder (bore 16.8)
COLLAR_H = 2.0;
BLADE_W = 14.0;
BLADE_T = 4.0;
SCALE_L = 40;        // mm of ticks above the collar
TICK_DEPTH = 0.6;
TICK_W = 0.4;
TICK_L = [3, 5, 8];  // 1 mm, 5 mm, 10 mm ticks
TEXT_SIZE = 3.2;

module ticks() {
    for (i = [0 : SCALE_L]) {
        l = i % 10 == 0 ? TICK_L[2] : i % 5 == 0 ? TICK_L[1] : TICK_L[0];
        // tick i is at height i above the collar top, cut into the front face from the left edge
        translate([-BLADE_W / 2 - 0.01, -BLADE_T / 2 - 0.01, COLLAR_H + i - TICK_W / 2])
            cube([l, TICK_DEPTH + 0.01, TICK_W]);
    }
    for (i = [10 : 10 : SCALE_L - 5]) {
        translate([BLADE_W / 2 - 1, -BLADE_T / 2 + TICK_DEPTH - 0.01, COLLAR_H + i])
            rot([90, 0, 0])
                linear_extrude(TICK_DEPTH + 0.02)
                    text(str(i), size = TEXT_SIZE, halign = "right", valign = "center",
                         font = "Liberation Sans:style=Bold");
    }
}

// rod below z 0, collar and blade above it
down(ROD_L) cyl(d = ROD_D, h = ROD_L, anchor = BOTTOM, chamfer1 = 0.5);
cyl(d = COLLAR_D, h = COLLAR_H, anchor = BOTTOM, chamfer2 = 0.4);
difference() {
    up(COLLAR_H - 0.01)
        cuboid([BLADE_W, BLADE_T, SCALE_L + 2], anchor = BOTTOM,
               rounding = 0.8, edges = [TOP + LEFT, TOP + RIGHT, TOP + FRONT, TOP + BACK]);
    ticks();
}
