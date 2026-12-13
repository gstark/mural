// Mural Pin-to-Pin Filament Alignment & Measurement Jig
// Print 2x flat on the back face (Z = 0), 0.2 mm layer height, 3-4 walls, no supports.
//
// Usage:
//   1. Push 1.75 mm filament into the side entrance until it bottoms out at the
//      internal stop wall (visible through the front sight/flex slot, 5.0 mm from pin center).
//   2. Repeat on the second jig with the other end of the filament.
//   3. Pin-to-pin center distance = cut filament length + 10.0 mm (2 x 5.0 mm).
//      Pull taut between the two pins to measure spacing and establish a true level line
//      coaxial with both pin centers (Y = 0).

/* [Dimensions (mm)] */
// Vertical through-hole for a 2.0 mm pin/nail (2.15 mm CAD compensates for FDM hole shrinkage)
pin_hole_d      = 2.15;
pin_chamfer     = 0.5;

// Tapered side-entry bore for 1.75 mm filament: enters smoothly at 1.92 mm and snugs down to 1.72 mm
filament_entry_d = 1.92;
filament_snug_d  = 1.72;
funnel_entry_d   = 3.0;
funnel_len       = 2.5;

// Distance from pin center (X = 0) to the internal filament stop wall
stop_offset_x    = 5.0;
// Total length of the filament engagement channel (including lead-in funnel)
channel_len      = 17.0;

// Front flex/sight slot width (< 1.75 mm so filament stays trapped while jaws flex cleanly)
flex_slot_w      = 0.85;

// Outer body dimensions
tail_len         = 6.0;    // material behind pin center (-X)
body_width       = 10.0;   // Y height (flat top/bottom reference edges parallel to filament)
body_thickness   = 8.0;    // Z depth off wall (filament axis at Z = body_thickness / 2)
corner_r         = 2.2;    // front/back outline corner rounding
edge_chamfer     = 0.6;    // subtle chamfer on front/back perimeter

// Export mode: "single", "pair", or "cutaway" (for inspection)
export_mode      = "single";

$fn = 64;

total_x_max = stop_offset_x + channel_len;  // +22.0 mm
filament_z  = body_thickness / 2;           // 4.0 mm

module body_profile_2d(inset = 0) {
    r = max(0.4, corner_r - inset);
    x0 = -tail_len + inset;
    x1 = total_x_max - inset;
    y0 = -body_width / 2 + inset;
    y1 =  body_width / 2 - inset;
    hull() {
        // Rounded semicircle at the pin end (-X) for comfortable thumb grip
        translate([x0 + (body_width / 2 - inset), 0])
            circle(r = body_width / 2 - inset);
        // Slightly rounded square corners at the filament entry end (+X)
        translate([x1 - r, y0 + r]) circle(r = r);
        translate([x1 - r, y1 - r]) circle(r = r);
    }
}

module body_solid() {
    // Bottom chamfer (against wall / build plate)
    hull() {
        linear_extrude(height = 0.01)
            body_profile_2d(edge_chamfer);
        translate([0, 0, edge_chamfer])
            linear_extrude(height = 0.01)
                body_profile_2d(0);
    }
    // Main straight body
    translate([0, 0, edge_chamfer])
        linear_extrude(height = body_thickness - 2 * edge_chamfer)
            body_profile_2d(0);
    // Top chamfer (front face)
    hull() {
        translate([0, 0, body_thickness - edge_chamfer])
            linear_extrude(height = 0.01)
                body_profile_2d(0);
        translate([0, 0, body_thickness - 0.01])
            linear_extrude(height = 0.01)
                body_profile_2d(edge_chamfer);
    }
}

module pin_hole() {
    // Through hole along Z at (0, 0)
    translate([0, 0, -0.5])
        cylinder(d = pin_hole_d, h = body_thickness + 1.0);
    // Back (wall side) chamfer
    translate([0, 0, -0.05])
        cylinder(d1 = pin_hole_d + 2 * pin_chamfer, d2 = pin_hole_d, h = pin_chamfer + 0.05);
    // Front chamfer
    translate([0, 0, body_thickness - pin_chamfer])
        cylinder(d1 = pin_hole_d, d2 = pin_hole_d + 2 * pin_chamfer, h = pin_chamfer + 0.05);
}

module filament_channel() {
    grip_len = channel_len - funnel_len;
    // Tapered snug bore from stop_offset_x (tight) to funnel start (easy entry)
    translate([stop_offset_x, 0, filament_z])
        rotate([0, 90, 0])
            cylinder(d1 = filament_snug_d, d2 = filament_entry_d, h = grip_len + 0.02);

    // Conical lead-in funnel at the +X side entrance
    translate([stop_offset_x + grip_len, 0, filament_z])
        rotate([0, 90, 0])
            cylinder(d1 = filament_entry_d, d2 = funnel_entry_d, h = funnel_len + 0.2);

    // Front flex & sight slot (opens to +Z so there is zero overhang bridging, jaws flex
    // cleanly for a snug grip, and you can visually confirm filament is seated at X = +5 mm)
    translate([stop_offset_x, -flex_slot_w / 2, filament_z])
        cube([channel_len + 0.5, flex_slot_w, body_thickness - filament_z + 0.5]);

    // 45-degree chamfer along the front face of the flex slot for clean edges & sightline
    hull() {
        translate([stop_offset_x, -flex_slot_w / 2, body_thickness - 0.6])
            cube([channel_len + 0.5, flex_slot_w, 0.01]);
        translate([stop_offset_x - 0.4, -(flex_slot_w / 2 + 0.5), body_thickness + 0.05])
            cube([channel_len + 0.9, flex_slot_w + 1.0, 0.01]);
    }
}

module datum_markings() {
    // Crisp debossed crosshair ticks on the front face showing the pin center (X=0, Y=0)
    tick_depth = 0.4;
    tick_w     = 0.55;
    tick_len   = 2.0;

    // Top & bottom X = 0 datum ticks (align directly with the pin center)
    for (sy = [-1, 1]) {
        translate([-tick_w / 2, sy * (body_width / 2 - tick_len) - (sy > 0 ? 0 : tick_len), body_thickness - tick_depth])
            cube([tick_w, tick_len, tick_depth + 0.1]);
    }
    // Left Y = 0 tick (-X end)
    translate([-tail_len + 0.4, -tick_w / 2, body_thickness - tick_depth])
        cube([tick_len, tick_w, tick_depth + 0.1]);

    // Subtle "+5" offset indicator on the side of the body (debossed on top flat edge Y = +5)
    // reminding that each jig adds 5.0 mm from filament end to pin center (+10 mm for a pair).
    translate([stop_offset_x + 2.5, body_width / 2 - 0.35, filament_z])
        rotate([90, 0, 180])
            linear_extrude(height = 0.45)
                text("+5", size = 3.6, halign = "center", valign = "center", font = "Liberation Sans:style=Bold");
}

module pin_filament_jig() {
    difference() {
        body_solid();
        pin_hole();
        filament_channel();
        datum_markings();
    }
}

if (export_mode == "pair") {
    translate([0, -7, 0]) pin_filament_jig();
    translate([0,  7, 0]) pin_filament_jig();
} else if (export_mode == "cutaway") {
    // Longitudinal half-section along Y = 0 to inspect internal bore taper & stop wall
    difference() {
        pin_filament_jig();
        translate([-tail_len - 2, -body_width, -1])
            cube([tail_len + total_x_max + 4, body_width, body_thickness + 2]);
    }
} else {
    pin_filament_jig();
}
