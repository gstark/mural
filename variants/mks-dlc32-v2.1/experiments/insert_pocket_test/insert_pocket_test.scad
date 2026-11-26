// Heat-set insert pocket test: 16 bosses, each with a different hole, to find the hole that holds
// an M3 insert upright before and while the iron pushes it in.
//
// The bottom part has the upstream hole: 4.2 mm, 5.4 mm deep, with a 0.6 mm chamfer at 45 degrees,
// in a boss of 7 mm that stands 3 mm above the plate. The narrow end of the insert is also 4.2 mm,
// so the cold insert goes only 0.5 mm into the chamfer. It rests on a cone, and it can lean.
// Each boss here is a copy of that boss, so the wall around the hole gets as hot as on the part.
//
// Insert, measured: 4.2 mm at the narrow end, 5.0 mm at the wide end, 4.0 mm long.
//
// Row A: cone. The mouth is 5.4 mm, as now. The cone is 0.6 (as now), 1.0, 1.5 and 2.0 mm deep.
// Row B: counterbore of 4.6 mm, with a flat floor. It is 0.75, 1.0, 1.25 and 1.5 mm deep.
// Row C: counterbore of 4.8 mm, with a flat floor. It is 1.0, 1.5, 2.0 and 2.5 mm deep.
//        The insert is a cone, so it reaches the floor only in a counterbore that is not too
//        deep for its width: about 1.5 mm for 4.6 mm and 2.5 mm for 4.8 mm, in a printed hole.
// Row D: the hole has the taper of the insert along the full 4 mm. It is smaller than the insert
//        by 0.5, 0.4, 0.3 and 0.2 mm on the diameter.
// A1 is the hole of the bottom part, for comparison. Rows B, C and D have a 0.3 mm chamfer.
//
// Print it with the plate on the bed, with the settings of the bottom part.
//
// Part:     openscad --export-format binstl -o insert_pocket_test.stl insert_pocket_test.scad
// Drawing:  openscad -o profiles.png -D 'MODE="sheet"' --projection=ortho --camera=0,0,0,0,0,0,100 \
//               --viewall --autocenter --imgsize=1800,1500 insert_pocket_test.scad

include <BOSL2/std.scad>
include <BOSL2/rounding.scad>

$fa = $preview ? 12 : 2;
$fs = $preview ? 1  : 0.25;

MODE = "part";              // "part", or "sheet" for the drawing of the 16 sections

INSERT_D = [4.2, 5.0];      // narrow end, wide end
INSERT_L = 4.0;
HOLE_D = 4.2;               // upstream
HOLE_DEPTH = 5.4;           // upstream
MOUTH_D = 5.4;              // upstream: the 4.2 mm hole with its 0.6 mm chamfer
BOSS_D = 7.0;               // upstream
BOSS_H = 3.0;               // upstream
PLATE_T = 3.0;              // upstream
LEAD = 0.3;                 // chamfer at the mouth of rows B, C and D
PITCH = 11;
LABEL = 8;                  // width of the margin for the row letters and the column numbers
EDGE = 2;                   // plate beyond the bosses
TEXT_DEPTH = 0.6;
// For the drawing only: a printed hole is about this much smaller than the model, on the diameter.
SHRINK = 0.15;
STEP = 0.001;               // length of the step at the floor of a counterbore

// A hole is a list of [depth below the mouth, diameter], from the mouth to the floor.
function cone(depth) = [[0, MOUTH_D], [depth, HOLE_D], [HOLE_DEPTH, HOLE_D]];
function bore(d, depth) =
    [[0, d + 2 * LEAD], [LEAD, d], [depth, d], [depth + STEP, HOLE_D], [HOLE_DEPTH, HOLE_D]];
function taper_d(grip, z) = INSERT_D[1] - grip - (INSERT_D[1] - INSERT_D[0]) * z / INSERT_L;
function taper(grip) =
    [[0, taper_d(grip, LEAD) + 2 * LEAD], [LEAD, taper_d(grip, LEAD)],
     [INSERT_L, taper_d(grip, INSERT_L)], [HOLE_DEPTH, taper_d(grip, INSERT_L)]];

ROWS = [
    ["A", [cone(0.6), cone(1.0), cone(1.5), cone(2.0)]],
    ["B", [bore(4.6, 0.75), bore(4.6, 1.0), bore(4.6, 1.25), bore(4.6, 1.5)]],
    ["C", [bore(4.8, 1.0), bore(4.8, 1.5), bore(4.8, 2.0), bore(4.8, 2.5)]],
    ["D", [taper(0.5), taper(0.4), taper(0.3), taper(0.2)]],
];
NR = len(ROWS);
NC = len(ROWS[0][1]);

// Half section of a hole: x is the radius, y is 0 at the mouth and negative into the part.
function half(p, over = 0) =
    concat([[0, over], [p[0][1] / 2, over]], [for (q = p) [q[1] / 2, -q[0]]], [[0, -HOLE_DEPTH]]);

// How far the cold insert goes into a printed hole, to 0.02 mm: its narrow end is at this depth.
function insert_d(up) = INSERT_D[0] + (INSERT_D[1] - INSERT_D[0]) * up / INSERT_L;
function fits(p, z, s = 0) =
    s > z ? true : lookup(s, p) - SHRINK < insert_d(z - s) ? false : fits(p, z, s + 0.02);
function rest(p, z = 0) = (z + 0.02 > INSERT_L || !fits(p, z + 0.02)) ? z : rest(p, z + 0.02);

function cell_xy(r, c) = [c * PITCH, (NR - 1 - r) * PITCH];   // row A at the back

module hole(p) {
    rotate_extrude() polygon(half(p, 0.01));
}

module label(s) {
    text(s, size = 5, font = "Liberation Sans:style=Bold", halign = "center", valign = "center");
}

module part() {
    x0 = -BOSS_D / 2 - EDGE - LABEL;
    x1 = (NC - 1) * PITCH + BOSS_D / 2 + EDGE;
    y0 = -BOSS_D / 2 - EDGE - LABEL;
    y1 = (NR - 1) * PITCH + BOSS_D / 2 + EDGE;
    difference() {
        union() {
            translate([(x0 + x1) / 2, (y0 + y1) / 2, 0])
                offset_sweep(rect([x1 - x0, y1 - y0], rounding = 2), height = PLATE_T,
                             bottom = os_chamfer(width = 0.5), top = os_circle(r = 0.5));
            // the bosses have sharp edges, as on the bottom part
            for (r = [0 : NR - 1], c = [0 : NC - 1])
                translate(concat(cell_xy(r, c), [PLATE_T - 0.01])) cylinder(d = BOSS_D, h = BOSS_H + 0.01);
        }
        for (r = [0 : NR - 1], c = [0 : NC - 1])
            translate(concat(cell_xy(r, c), [PLATE_T + BOSS_H])) hole(ROWS[r][1][c]);
        up(PLATE_T - TEXT_DEPTH) linear_extrude(TEXT_DEPTH + 1) {
            for (r = [0 : NR - 1])
                translate([-BOSS_D / 2 - LABEL / 2, cell_xy(r, 0)[1]]) label(ROWS[r][0]);
            for (c = [0 : NC - 1])
                translate([cell_xy(0, c)[0], -BOSS_D / 2 - LABEL / 2]) label(str(c + 1));
        }
    }
}

// The 16 sections, each with the cold insert where it comes to rest in a printed hole.
module sheet() {
    for (r = [0 : NR - 1], c = [0 : NC - 1]) {
        p = ROWS[r][1][c];
        z = rest(p);
        translate([c * 13, -r * 18]) {
            color("dimgray") difference() {
                union() {
                    translate([-BOSS_D / 2, -BOSS_H]) square([BOSS_D, BOSS_H]);
                    translate([-5.5, -BOSS_H - PLATE_T]) square([11, PLATE_T]);
                }
                polygon(half(p, 0.01));
                mirror([1, 0]) polygon(half(p, 0.01));
            }
            color("goldenrod") translate([0, -z])
                polygon([[-INSERT_D[0] / 2, 0], [INSERT_D[0] / 2, 0],
                         [INSERT_D[1] / 2, INSERT_L], [-INSERT_D[1] / 2, INSERT_L]]);
            color("black") {
                translate([0, 5.6]) text(str(ROWS[r][0], c + 1), size = 1.6,
                                         font = "Liberation Sans:style=Bold", halign = "center");
                translate([0, -7.6]) text(str("in ", round(z * 20) / 20, " mm"), size = 1.1,
                                          font = "Liberation Sans", halign = "center");
            }
        }
    }
}

if (MODE == "sheet") sheet(); else part();
