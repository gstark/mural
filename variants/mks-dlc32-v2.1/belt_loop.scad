// Belt loop for the homing stop of the DLC32 variant: the upstream loop with a 2.0 mm ring and a
// hole that goes over the head of the M3 thumb screw (11.1 mm, measured). The hole size comes from
// the test array in experiments/belt_loop_test/ (11.8 mm chosen on 2026-11-27).
//
// The upstream left and right loops are mirror images in x. upstream_belt_loop.stl is the left one.
//
// Render both:
//   openscad --backend=manifold --export-format binstl -D MIRROR=false -o output/stl/left_belt_loop.stl belt_loop.scad
//   openscad --backend=manifold --export-format binstl -D MIRROR=true  -o output/stl/right_belt_loop.stl belt_loop.scad

include <BOSL2/std.scad>

$fa = $preview ? 12 : 2;
$fs = $preview ? 1  : 0.25;

HOLE = 11.8;            // mm, for an 11.1 mm screw head
RING_T = 2.0;           // ring thickness; upstream 1.0
HOLE_Y = 4.5;           // hole centre, in the print frame below
RING_Y0 = -3.5;         // the ring extrusion starts here, 0.5 mm into the solid front wall of the tab
                        // (y -4..-3), so the two fuse. The belt slot of the tab starts at y -4.
MIRROR = false;         // true: the right loop

// Upstream loop in print position: ring flat on the bed (z = 0..1), belt tab up, hole centre at
// (0, HOLE_Y).
module upstream_loop() {
    up(3.5) xrot(90) import("upstream_belt_loop.stl");
}

// The imported bed face lands at z 0.000002, not 0, after the transform. A cut at BED_CUT puts the
// bed faces of the upstream part and of the ring extrusion on one plane: without it, the STL has
// vertex pairs 0.000002 mm apart, and a slicer that merges close vertices finds 72 bad edges.
BED_CUT = 0.01;

module loop() {
    down(BED_CUT) difference() {
        union() {
            upstream_loop();
            // Thicker ring: the footprint of the ring, extruded to RING_T. Only y > RING_Y0: the belt
            // slot of the tab starts at z 1, and an extrusion over the tab would fill it.
            linear_extrude(RING_T) intersection() {
                projection(cut = true) down(0.5) upstream_loop();
                translate([-20, RING_Y0]) square([40, 40]);
            }
        }
        translate([0, HOLE_Y, -1]) cylinder(d = HOLE, h = RING_T + 9);
        translate([-50, -50, -1]) cube([100, 100, 1 + BED_CUT]);
    }
}

if (MIRROR) xflip() loop(); else loop();
