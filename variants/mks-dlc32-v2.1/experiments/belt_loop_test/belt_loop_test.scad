// Belt loop test array: the upstream belt loop with a thicker ring and several hole sizes,
// to find a hole that slips over an M3 thumb screw head (measured 11.10 mm) used as the
// homing stop. Each loop has a snap-off tag with its hole size.
//
// Source: ../../upstream_belt_loop.stl (the left loop), extracted unchanged from STLs/white parts.3mf.
// Upstream: 15 mm wide ring, 1.0 mm thick, 11.0 mm hole.
//
// Render: openscad --backend=manifold --export-format binstl -o belt_loop_test.stl belt_loop_test.scad

include <BOSL2/std.scad>

$fa = $preview ? 12 : 2;
$fs = $preview ? 1  : 0.25;

HOLE_SIZES = [11.4, 11.6, 11.8, 12.0, 12.2, 12.4];  // mm
// Labels as text: str(12.0) would print "12".
LABELS = ["11.4", "11.6", "11.8", "12.0", "12.2", "12.4"];
RING_T = 2.0;           // ring thickness; upstream 1.0
HOLE_Y = 4.5;           // hole center, in the print frame below
PITCH = 20;             // spacing between loops on the plate

TAG = [10, 5, 1.0];     // snap-off tag: width, length, thickness
TAG_GAP = 0.6;          // ring edge to tag
BRIDGE = [1.2, 0.6];    // bridge width and height: thin enough to snap off
TEXT_H = 0.4;           // raised label height

// Upstream loop in print position: ring flat on the bed (z = 0..1), belt tab upward,
// hole centered at (0, HOLE_Y), ring bottom edge at y = 12.
module upstream_loop() {
    up(3.5) xrot(90) import("../../upstream_belt_loop.stl");
}

module loop(hole) {
    difference() {
        union() {
            upstream_loop();
            // Thicker ring: the ring's footprint, extruded to RING_T. Only y > -3.5: the belt slot
            // of the tab (y -12..-3) starts at z 1, and an extrusion over the tab would fill it.
            linear_extrude(RING_T) intersection() {
                projection(cut = true) down(0.5) upstream_loop();
                translate([-20, -3.5]) square([40, 40]);
            }
        }
        // Hole: through everything, 1 mm extra on both sides.
        translate([0, HOLE_Y, -1]) cylinder(d = hole, h = RING_T + 9);
    }
}

module tag(label) {
    ring_edge = 12;
    // bridge from the ring edge to the tag
    translate([-BRIDGE[0] / 2, ring_edge - 0.3, 0]) cube([BRIDGE[0], TAG_GAP + 0.6, BRIDGE[1]]);
    translate([-TAG[0] / 2, ring_edge + TAG_GAP, 0]) {
        cube(TAG);
        translate([TAG[0] / 2, TAG[1] / 2, TAG[2]])
            linear_extrude(TEXT_H)
                text(label, size = 2.6, font = "Liberation Sans:style=Bold",
                     halign = "center", valign = "center");
    }
}

for (i = [0 : len(HOLE_SIZES) - 1]) {
    right(i * PITCH) {
        loop(HOLE_SIZES[i]);
        tag(LABELS[i]);
    }
}
