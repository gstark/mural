// Calibration pen: a copy of the Crayola broad line marker with a mm scale on 4 sides of the barrel.
//
// The pen prints in one color. It has 4 dovetail slots, 90 degrees apart, open at the back end. The
// scale is on 4 flat strips that print beside the pen. Only the top INLAY of a strip has the second
// color, so the plate needs a filament change on a few layers only. Slide each strip in from the back
// end until it stops at the closed end of its slot, at SLOT_Z0. Add a drop of glue if it is loose.
//
// The scale is the distance from the nib tip: 1 mm ticks, a longer tick every 5 mm, a full tick and a
// number every 10 mm.
//
// Sizes (2026-11-30): barrel 14.67 mm and overall length 115 mm, by calipers. The nib and collar
// sizes come from a Lookout photo, scaled from the barrel. The barrel does not pass the 14 mm end lip
// of the holder, as the real pen. The strip faces are flat and stay inside the barrel diameter.
//
// The nib is hard plastic, not felt. Pen down presses the tip 3 mm into the wall (pen_lift.PEN_PRESS), so
// this pen pushes the Mural off the wall there. Use it with the pen up, or clamp it 3 mm shallower.
//
//   PART = "pen" | "strip_body" | "strip_marks" | "all"     (openscad -D 'PART="pen"' ...)
//   "all" shows the pen with its 4 strips fitted.
//
// Print the pen standing on the back end, nib up, no supports, with a brim. Print the strips flat,
// marks up.

include <BOSL2/std.scad>

$fa = $preview ? 12 : 2;
$fs = $preview ? 1  : 0.25;

PART = "all";

// Pen, in the tip frame: z = 0 at the nib tip, z = PEN_L at the back end.
PEN_L = 115.0;
BARREL_D = 14.67;
BARREL_Z0 = 19.5;        // shoulder: collar to barrel
COLLAR_D = 9.5;
NIB_L = 6.2;
NIB_BASE_D = 6.8;
NIB_TIP_R = 0.8;
BACK_CHAMFER = 0.6;      // bed edge
SHOULDER_CHAMFER = 0.8;
R = BARREL_D / 2;

// Strip section: a dovetail, wide at the floor of the slot. FACE_X is the distance of the flat face
// from the pen axis: the face edges (half width STRIP_W_TOP / 2) stay just inside the barrel.
STRIP_W_TOP = 7.0;
STRIP_W_BOT = 7.6;
STRIP_T = 1.6;
FACE_X = 6.4;            // sqrt(R^2 - 3.5^2) = 6.45
FIT = 0.15;              // clearance on each side of the dovetail and under the strip
SLOT_Z0 = 21.0;          // closed end of the slot: the nib end of each strip
STRIP_L = PEN_L - BACK_CHAMFER - SLOT_Z0 - 0.2;

// Scale on the strip face
INLAY = 0.6;             // 3 layers of 0.2 mm
TICK_W = [0.4, 0.4, 0.8];    // 1, 5, 10 mm ticks
TICK_L = [1.4, 2.2, 3.2];    // from the tick edge of the face
TEXT_SIZE = 3.0;
TEXT_Y = 1.65;           // number centre, from the face centre line
FONT = "Liberation Sans:style=Bold";
SCALE_Z = [22, 113];     // first and last tick, mm from the tip

// Strip section in its own frame: x across the strip, y up from the bottom face.
function strip_section(grow = 0) = [
    [-STRIP_W_BOT / 2 - grow, -grow], [STRIP_W_BOT / 2 + grow, -grow],
    [STRIP_W_TOP / 2 + grow, STRIP_T + grow], [-STRIP_W_TOP / 2 - grow, STRIP_T + grow]];

// Strip, flat on the bed: x along the strip (x = 0 at its nib end, which sits at SLOT_Z0), y across.
module strip_plain() {
    rotate([90, 0, 90]) linear_extrude(STRIP_L) polygon(strip_section());   // section x -> y, y -> z
}

module strip_marks_2d() {
    for (z = [SCALE_Z[0] : SCALE_Z[1]]) {
        k = z % 10 == 0 ? 2 : z % 5 == 0 ? 1 : 0;
        translate([z - SLOT_Z0 - TICK_W[k] / 2, -STRIP_W_TOP / 2 - 1]) square([TICK_W[k], TICK_L[k] + 1]);
    }
    for (z = [ceil(SCALE_Z[0] / 10) * 10 : 10 : SCALE_Z[1]])
        translate([z - SLOT_Z0, TEXT_Y])
            text(str(z), size = TEXT_SIZE, font = FONT, halign = "center", valign = "center");
}

module strip_marks_raw() { up(STRIP_T - INLAY) linear_extrude(INLAY + 1) strip_marks_2d(); }
module strip_body()  { difference() { strip_plain(); strip_marks_raw(); } }
module strip_marks() { intersection() { strip_plain(); strip_marks_raw(); } }

// Strip frame to pen frame: the strip bottom on the slot floor at x = FACE_X - STRIP_T, the face out
// (+x), the strip along +z from SLOT_Z0. The ticks are on the -y edge.
module to_slot(a) {
    zrot(a) translate([FACE_X - STRIP_T, 0, SLOT_Z0]) rotate([0, 90, 0]) zrot(180) children();
}

module slot_cut() {
    // the dovetail grown by FIT, on past the barrel surface at the same slope
    slope = (STRIP_W_BOT - STRIP_W_TOP) / 2 / STRIP_T;
    top = STRIP_T + 3;
    hw = STRIP_W_BOT / 2 + FIT - slope * (top + FIT);
    up(SLOT_Z0) linear_extrude(PEN_L)
        translate([FACE_X - STRIP_T, 0]) rotate(-90)
            polygon([strip_section(FIT)[0], strip_section(FIT)[1], [hw, top], [-hw, top]]);
}

module pen_solid() {
    hull() {
        up(NIB_TIP_R) sphere(r = NIB_TIP_R);
        up(NIB_L) cyl(d = NIB_BASE_D, h = 0.01, anchor = BOTTOM);
    }
    up(NIB_L - 0.01) cyl(d = COLLAR_D, h = BARREL_Z0 - NIB_L + 0.02, anchor = BOTTOM);
    up(BARREL_Z0) cyl(d = BARREL_D, h = PEN_L - BARREL_Z0, anchor = BOTTOM,
                      chamfer1 = SHOULDER_CHAMFER, chamfer2 = BACK_CHAMFER);
}

module pen() { difference() { pen_solid(); for (a = [0 : 90 : 270]) zrot(a) slot_cut(); } }

// Print frame for the pen: back end on the bed, nib up.
module on_bed() { up(PEN_L) xrot(180) children(); }

if (PART == "pen") on_bed() pen();
if (PART == "strip_body") strip_body();
if (PART == "strip_marks") strip_marks();
if (PART == "all") {
    color("white") pen();
    for (a = [0 : 90 : 270]) to_slot(a) {
        color("white") strip_body();
        color("royalblue") strip_marks();
    }
}
