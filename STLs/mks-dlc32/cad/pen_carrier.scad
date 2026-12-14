// Mural v2 (MKS DLC32) Parametric Pen Carrier & 76.0 mm Depth Verification Jig
//
// Fits directly into the stock MKS DLC32 pusher pen tube (no changes to Mural):
//   - Tube bore:          16.8 mm (PEN_BORE_R = 8.4 mm)
//   - Tube OD:            20.6 mm (PEN_TUBE_R = 10.3 mm)
//   - Tube length:        68.0 mm (WALL_FACE_Y = -6.0 -> PEN_TUBE_TOP_Y = 62.0 mm)
//   - Pen projection:      8.0 mm past wall face (PEN_OUT = 8.0 mm)
//   - Master datum:       76.0 mm from tube top rim to pen tip
//   - Thumbscrew axis:     6.5 mm below tube top rim (-Y side here)
//   - V-groove keyway:     0.8 mm deep, 60 deg half-angle (+Y side here)
//
// Print orientation:
//   - Carriers: print UPSIDE DOWN with the flat label flange on the build plate (Z = 0).
//               0.2 mm layer height, 3 walls, 15-20% gyroid infill, NO supports.
//   - Jig:      print upright with the flat base on the build plate (Z = 0), NO supports.
//
// Coordinates (carrier, as printed):
//   Z = 0            : Outer face of top flange (faces away from wall when installed)
//   Z = flange_h     : Underside of flange (seats flush on Mural pen tube rim y = 62.0 mm)
//   +Z               : Extends down into Mural's pen tube toward the wall
//   +Y               : V-groove key rib & label pull-tab (away from thumbscrew)
//   -Y               : Thumbscrew locking dimple (faces top of Mural bot)

/* [Export Mode] */
// "carrier", "jig", "cutaway", or "assembly" (carrier seated in jig cutaway for visual check)
export_mode = "carrier";

/* [Pen Geometry (mm) — defaults measured from Staedtler 322-TB10A6] */
// Nominal pen barrel outer diameter (measured 9.95 mm -> 10.0 mm nominal)
pen_barrel_d    = 10.0;
// Grip neck diameter in front of the barrel shoulder (measured 8.2 mm)
pen_neck_d      = 8.2;
// Distance from barrel shoulder step to drawing tip apex:
//   38.0 mm for Staedtler 322 0.5 mm Fine tip
//   40.8 mm for Staedtler 322 3.0 mm Broad tip
// Set to 0 for a pass-through carrier (no internal stop; set depth using the 76 mm jig).
shoulder_to_tip = 38.0;
// Clearance added to barrel bore before grip ribs (positive = looser)
pen_grip_adjust = 0.0;

/* [Carrier Label (debossed into Z=0 top face)] */
label_line1     = "322 FINE";
label_line2     = "0.5mm";
label_font      = "Helvetica:style=Bold";
label_depth     = 0.6;

/* [Mural Tube Interface (mm — matched to make_parts.py)] */
mural_datum_h   = 76.0;    // Tube top rim -> pen tip
tube_bore_d     = 16.8;    // 2 * PEN_BORE_R
tube_od         = 20.6;    // 2 * PEN_TUBE_R
tube_screw_drop = 6.5;     // PEN_TUBE_TOP_Y (62.0) - PEN_SCREW_Y (55.5)
vgroove_depth   = 0.8;     // PEN_GROOVE depth
vgroove_half_a  = 60.0;    // PEN_GROOVE half-angle [deg]

/* [Carrier Dimensions (mm)] */
sleeve_od       = 16.3;    // 0.25 mm radial slip clearance inside 16.8 mm bore
flange_d        = 21.0;    // Matches 20.6 mm tube OD nicely
flange_h        = 3.2;     // Robust stop flange & label plaque thickness
pass_through_l  = 36.0;    // Sleeve length when shoulder_to_tip == 0
stop_lip_h      = 1.2;     // Thin axial stop lip so cap still seats deeply on neck
tab_width       = 28.0;    // Label wing width (X) — generous margin for 9-char labels like "322 BROAD"
tab_reach_y     = 23.0;    // Label wing reach from pen axis (+Y, away from thumbscrew)
tab_corner_r    = 3.0;

/* [Thumbscrew Locking Dimple] */
// Centered 0.5 mm closer to the flange than the 6.5 mm screw axis so tightening
// the thumbscrew pulls the carrier flange firmly down onto the tube rim.
dimple_drop     = 6.0;
dimple_d        = 4.6;
dimple_depth    = 1.4;

$fn = 72;

// Derived geometry
has_stop        = shoulder_to_tip > 0;
stop_z_from_rim = mural_datum_h - shoulder_to_tip;         // 38.0 mm for Fine, 35.2 mm for Broad
// Internal pen bore & 4 compliant grip ribs at +/-45, +/-135 deg
// Nominal bore clears barrel easily; 4 slim rounded ribs give inscribed CAD diameter
// pen_barrel_d + 0.05 mm (+ pen_grip_adjust), printing ~0.15 mm tighter for a snug hand-push fit.
bore_clear_d    = pen_barrel_d + 0.60 + pen_grip_adjust;
rib_inscribed_d = pen_barrel_d + 0.05 + pen_grip_adjust;
rib_r           = 0.85;
stop_bore_d     = max(pen_neck_d + 0.55, pen_barrel_d - 1.3);
// 45 deg ramp starts slightly before stop_z so a square pen_barrel_d shoulder seats RIGHT at stop_z!
stop_lead_h     = has_stop ? max(0.0, (bore_clear_d - pen_barrel_d) / 2) : 0;
stop_ramp_h     = has_stop ? max(0.4, (bore_clear_d - stop_bore_d) / 2) : 0;
sleeve_len      = has_stop ? (stop_z_from_rim + (stop_ramp_h - stop_lead_h) + stop_lip_h) : pass_through_l;
total_h         = flange_h + sleeve_len;

// Key rib profile matching PEN_GROOVE with 0.30 mm radial clearance
key_tip_r       = (tube_bore_d / 2) + vgroove_depth - 0.32;  // 8.88 mm (groove peak = 9.2 mm)
key_base_r      = sleeve_od / 2 - 0.6;

module key_rib_2d() {
    // Triangular rib on +Y side matching the 60 deg half-angle V-groove
    // Narrowed slightly by 0.25 mm per side so it glides smoothly into the printed groove
    h_tri = key_tip_r - key_base_r;
    half_w = h_tri * tan(vgroove_half_a) - 0.35;
    polygon([
        [-half_w, key_base_r],
        [ half_w, key_base_r],
        [ 0,      key_tip_r]
    ]);
}

module flange_2d(inset = 0) {
    r_f = flange_d / 2 - inset;
    r_c = max(0.5, tab_corner_r - inset);
    w2  = tab_width / 2 - inset;
    y0  = 6.5 + inset;
    y1  = tab_reach_y - inset;
    union() {
        circle(r = r_f);
        // Full-width rounded rectangle plaque so both lines of text have generous margins
        hull() {
            translate([0, 2.0]) circle(r = r_f * 0.92);
            translate([-w2 + r_c, y0 + r_c]) circle(r = r_c);
            translate([ w2 - r_c, y0 + r_c]) circle(r = r_c);
            translate([-w2 + r_c, y1 - r_c]) circle(r = r_c);
            translate([ w2 - r_c, y1 - r_c]) circle(r = r_c);
        }
    }
}

module flange_solid() {
    cham = 0.45;
    // Slight bottom chamfer on Z=0 prevents elephant's foot & feels great in fingers
    hull() {
        linear_extrude(height = 0.01) flange_2d(cham);
        translate([0, 0, cham]) linear_extrude(height = 0.01) flange_2d(0);
    }
    translate([0, 0, cham])
        linear_extrude(height = flange_h - cham)
            flange_2d(0);
}

module grip_ribs() {
    // 4 smooth axial ribs inside the bore, tapering open near Z=0 for easy pen entry
    rib_start_z = 3.5;
    rib_end_z   = has_stop ? (flange_h + stop_z_from_rim - 0.8) : (total_h - 1.5);
    rib_h       = max(4.0, rib_end_z - rib_start_z);
    rib_radial_center = rib_inscribed_d / 2 + rib_r;
    for (ang = [45, 135, 225, 315]) {
        rotate([0, 0, ang]) {
            // Entry taper ramp (2.5 mm)
            hull() {
                translate([bore_clear_d / 2 + rib_r * 0.5, 0, rib_start_z - 2.0])
                    cylinder(r = rib_r, h = 0.2, $fn = 20);
                translate([rib_radial_center, 0, rib_start_z])
                    cylinder(r = rib_r, h = 0.2, $fn = 20);
            }
            // Straight gripping section
            translate([rib_radial_center, 0, rib_start_z])
                cylinder(r = rib_r, h = rib_h, $fn = 20);
        }
    }
}

module carrier_label_cut() {
    // Debossed text on Z=0 face.
    // On Mural, -Y (thumbscrew) is UP (12 o'clock) and +Y (V-groove & label tab) is DOWN (6 o'clock).
    // Mirroring Y (equivalent to mirror X + rotate 180) makes the text read RIGHT-SIDE-UP and
    // LEFT-TO-RIGHT when looking straight at the bot hanging on the wall!
    y_center = 15.8;
    has_l2 = len(label_line2) > 0;
    translate([0, y_center, -0.05])
        mirror([0, 1, 0])
            linear_extrude(height = label_depth + 0.05) {
                if (has_l2) {
                    translate([0, 2.3])
                        text(label_line1, size = 3.1, font = label_font, halign = "center", valign = "center");
                    translate([0, -2.5])
                        text(label_line2, size = 3.5, font = label_font, halign = "center", valign = "center");
                } else {
                    text(label_line1, size = 3.8, font = label_font, halign = "center", valign = "center");
                }
            }
}

module pen_carrier() {
    lead_cham = 0.8;
    flange_relief = 0.4;
    stop_z = flange_h + stop_z_from_rim;
    ramp_start_z = stop_z - stop_lead_h;

    union() {
        difference() {
            union() {
                // Top stop flange + label wing
                flange_solid();

                // Main outer sleeve (with tiny flange relief + nose lead-in chamfer)
                translate([0, 0, flange_h])
                    cylinder(d1 = sleeve_od + 2 * flange_relief, d2 = sleeve_od, h = flange_relief);
                translate([0, 0, flange_h + flange_relief])
                    cylinder(d = sleeve_od, h = sleeve_len - flange_relief - lead_cham);
                translate([0, 0, total_h - lead_cham])
                    cylinder(d1 = sleeve_od, d2 = sleeve_od - 2 * lead_cham, h = lead_cham);

                // V-groove alignment key rib (+Y side), stopped short of lead chamfer
                translate([0, 0, flange_h + 0.6])
                    linear_extrude(height = sleeve_len - 0.6 - lead_cham - 0.5)
                        key_rib_2d();
            }

            // Internal pen bore (clears barrel; ribs added back below)
            if (has_stop) {
                // Main barrel bore up to ramp start
                translate([0, 0, -0.5])
                    cylinder(d = bore_clear_d, h = ramp_start_z + 0.5);
                // Support-free 45 deg inward shoulder ramp: square barrel shoulder seats right at stop_z!
                translate([0, 0, ramp_start_z - 0.01])
                    cylinder(d1 = bore_clear_d, d2 = stop_bore_d, h = stop_ramp_h + 0.02);
                // Clear neck exit bore through the stop lip
                translate([0, 0, ramp_start_z + stop_ramp_h - 0.02])
                    cylinder(d = stop_bore_d, h = total_h - (ramp_start_z + stop_ramp_h) + 1.0);
            } else {
                translate([0, 0, -0.5])
                    cylinder(d = bore_clear_d, h = total_h + 1.0);
            }

            // Smooth back-entry funnel at Z=0 so pen slides in easily
            translate([0, 0, -0.05])
                cylinder(d1 = bore_clear_d + 1.8, d2 = bore_clear_d, h = 1.6);

            // Thumbscrew locking dimple on -Y side at flange_h + dimple_drop
            // Conical pocket pulls flange tightly onto tube rim as M3 thumbscrew tightens.
            translate([0, -(sleeve_od / 2), flange_h + dimple_drop])
                rotate([90, 0, 0])
                    cylinder(d1 = dimple_d - 1.4, d2 = dimple_d + 1.4, h = dimple_depth + 1.2, center = true);

            // Debossed identification label on Z=0 face
            carrier_label_cut();
        }

        // Compliant internal grip ribs (intersected with sleeve so they never protrude outside)
        intersection() {
            grip_ribs();
            translate([0, 0, 1.0])
                cylinder(d = bore_clear_d + 0.4, h = total_h - 1.2);
        }
    }
}

// ---------------------------------------------------------------------------
// 76.0 mm Desk Verification & Universal Pen-Depth Setting Jig
// Drop any carrier into the top rim (which reproduces Mural's exact tube mouth
// and V-groove keyway) and check through the viewing window that the pen tip
// gently kisses the flat floor at exactly 76.0 mm below the rim.
// ---------------------------------------------------------------------------
module depth_jig_76mm() {
    base_h      = 3.4;
    base_d      = 42.0;
    wall_t      = 3.0;
    jig_od      = tube_bore_d + 2 * wall_t;         // 22.8 mm
    rim_z       = base_h + mural_datum_h;           // 79.0 mm (floor at Z=3.0 -> rim at Z=79.0)
    win_z0      = base_h + 1.0;
    win_z1      = base_h + 36.0;                    // Wide window to inspect & seat pen tips
    v_depth     = vgroove_depth;
    v_root      = tube_bore_d / 2 - 0.4;
    v_half      = (tube_bore_d / 2 + v_depth - v_root) * tan(vgroove_half_a);

    difference() {
        union() {
            // Stable circular desk base with subtle top chamfer
            cylinder(d = base_d, h = base_h - 0.5);
            translate([0, 0, base_h - 0.5])
                cylinder(d1 = base_d, d2 = base_d - 1.0, h = 0.5);
            // Smooth gusset into tower
            translate([0, 0, base_h])
                cylinder(d1 = jig_od + 6.0, d2 = jig_od, h = 4.0);
            // Main calibration tower (top face at Z = base_h + 76.0 mm)
            translate([0, 0, base_h])
                cylinder(d = jig_od, h = mural_datum_h);
        }

        // Exact Mural 16.8 mm bore down to the flat Z = base_h tip floor
        translate([0, 0, base_h])
            cylinder(d = tube_bore_d, h = mural_datum_h + 1.0);

        // Exact 0.6 mm top rim chamfer matching Mural's tube mouth
        translate([0, 0, rim_z - 0.6])
            cylinder(d1 = tube_bore_d, d2 = tube_bore_d + 1.2, h = 0.65);

        // Exact PEN_GROOVE V-keyway along +Y (matches Mural's bore!)
        translate([0, 0, base_h + 34.0])
            linear_extrude(height = mural_datum_h - 33.0)
                polygon([
                    [-v_half, v_root],
                    [ v_half, v_root],
                    [ 0,      tube_bore_d / 2 + v_depth]
                ]);

        // Generous support-free arched viewing window at bottom so you clearly see tip contact
        // Leaves two sturdy pillars on +/-X sides supporting the upper guide ring.
        hull() {
            translate([0, 0, win_z0 + 1.0])
                cube([12.5, jig_od + 4.0, 2.0], center = true);
            translate([0, 0, win_z1 - 6.5])
                cube([12.5, jig_od + 4.0, 1.0], center = true);
            translate([0, 0, win_z1])
                cube([1.0, jig_od + 4.0, 0.5], center = true);
        }

        // Label on flat front base rim (-Y)
        translate([0, -(jig_od / 2 + 5.6), base_h - 0.5])
            linear_extrude(height = 0.6)
                text("76mm JIG", size = 3.2, font = label_font, halign = "center", valign = "center");
    }
}

// ---------------------------------------------------------------------------
// Export selector
// ---------------------------------------------------------------------------
if (export_mode == "carrier") {
    pen_carrier();
} else if (export_mode == "jig") {
    depth_jig_76mm();
} else if (export_mode == "cutaway") {
    difference() {
        pen_carrier();
        translate([0, -50, -5]) cube([50, 100, 100]);
    }
} else if (export_mode == "assembly") {
    // Carrier seated inside jig (cutaway on +X to verify exact 76 mm rim-to-floor alignment!)
    difference() {
        union() {
            color("SteelBlue") depth_jig_76mm();
            color("Coral")
                translate([0, 0, 3.4 + mural_datum_h + flange_h])
                    mirror([0, 0, 1])
                        pen_carrier();
        }
        translate([0, -50, -5]) cube([50, 100, 120]);
    }
}
