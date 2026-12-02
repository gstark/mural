# Experiments for the MKS DLC32 V2.1 variant

This folder holds the test prints, test rigs, simulations and helper scripts of the [MKS DLC32 V2.1 variant](../README.md). Nothing here is necessary to build the Mural. Each folder holds its scripts and what they made: STLs, a 3MF, renders, or case lists with result tables. The scripts import `enclosure.py`, `pen_lift.py` and `make_3mf.py` from the variant folder, so a test part uses the same geometry and print settings as the build.

- `pen_lift/`: the test rig for the new [pen mechanism](../README.md#pen-mechanism) (below).
- `belt_loop_test/`: a belt loop test array for M3 thumb screws (OpenSCAD).
- `belt_feed_sim/`: the [belt feed simulation](#belt-feed-simulation) (below).
- `insert_pocket_test/`: 16 bosses with different holes for the M3 heat-set inserts (OpenSCAD), to find the hole that holds an insert upright while the iron pushes it in. `profiles.png` shows the 16 sections. Printed on 2026-11-26: hole D4 worked best, and the build now uses it (see [Heat-set inserts](../README.md#heat-set-inserts)).
- `hang_sim/`: the [hang simulation](#hang-simulation) (below).
- `print_check/`: the [print path check](#print-path-check) (below).
- `calibration_pen/`: a copy of the Crayola broad line marker (barrel 14.67 mm, 115 mm long) with a mm scale on 4 sides of the barrel. The scale gives the distance from the nib tip. The pen prints in one color with 4 dovetail slots. The scale is on 4 flat strips that print beside it, with the marks inlaid in their top 3 layers, so the plate has only 4 filament changes. `make_3mf.py [petg|pla]` builds the plate.
- `belt_41mm/`: spacers that lift both motor carriers 13 mm, so the belt leaves the pulley 41 mm from the wall, as upstream. This tests if the low force toward the wall (weight × belt distance / depth below the hooks) makes the pen lose the wall at the lower corners. 8 carrier spacers (8 × 13 mm, one under each of the 6 carrier screws, 3 for each carrier, and 2 spares; the post at the pen axis is not under a carrier) and 2 homing spacers (14 × 13 mm, one under each thumb screw: wider than the 11.8 mm hole of the belt loop, so the loop rests on top at the new belt height). `uv run make_spacers.py` builds `spacers.3mf`.
- `guide_test/`: more shapes for the [OUT channel part](#swappable-out-shapes) of the motor carriers (below).

## Hang simulation

`hang_sim/` holds a MuJoCo model of the Mural on the wall. It answers why the first print hung with its top edge on the wall and its bottom edge 8 to 11 mm away, and where the pulleys must be. The full analysis, with all charts and tables, is in [hang_sim/README.md](hang_sim/README.md).

- `hang_sim.py` is the model. The bot is one rigid body, the wall is a contact surface, and each belt is a chain of links that bends easily over its flat side and is stiff over its edge. Its header lists the measured and the estimated inputs.
- `cases/` holds the case lists and `results/` the result tables. `uv run hang_sim.py cases/pulley_distance.txt` runs one list again.
- `plots.py` makes the charts from the tables.
- `mass_model.py` prints the volume and the centre of each printed part, for the centre of mass.

Results:

- The weight is not the cause. The centre of mass is 39 to 42 mm from the wall, and the belt is at 41 mm. With the belt as a string, the model hangs flat.
- The belt is the cause. It is stiff over its edge. It leaves the pulley 41 mm from the wall and reaches the hook at the wall, so it runs at an angle and turns the Mural. With an edge stiffness of 0.03 to 0.10 N·m², the model gives a gap of 6 to 12 mm at the bottom edge. The measurement was 8 and 11 mm.
- With the belt 25 to 28 mm from the wall, the model hangs flat at 400 mm and at 1000 mm below the hooks. With the motors on the bottom plate (9 mm), the top edge falls away by 5 to 10 mm.

![Gap at the bottom edge by centre of mass](hang_sim/gap_by_center_of_mass.png)

![Gap at the pen by pulley distance](hang_sim/pen_gap_by_pulley_distance.png)

The case list `drawing_area.txt` covers the drawing area for hooks 1219 mm apart, from 305 to 1305 mm below the hooks, and `design_28mm.txt` has the design as built, with the centre of mass that follows from the parts that moved. With the belt at 28 mm, the gap at the pen is 0 over the whole area for an edge stiffness of 0.06 and 0.10 N·m², and at most 1.0 mm at the lowest row for 0.03. With the belt at 41 mm, it is 0.6 to 2.2 mm everywhere. The force on the wall is about 30% lower than before: 0.5 N at the top of the area and 0.11 N at the bottom.

![Maps over the drawing area](hang_sim/drawing_area.png)

Limits: the edge stiffness of the belt is an estimate, and the model is not checked on the wall with the new parts.

The belt is a Zeelo GT2 belt, 6 mm wide, rubber with fiberglass cords. No data sheet gives its stiffness. Three sources bound the stretch stiffness, and the edge stiffness follows from it as stretch stiffness × width² / 12:

| Source | Stretch stiffness | Edge stiffness |
|---|---|---|
| Generic GT2 data sheet (Handson Technology): breaking strength 56 kg, and glass cords break at 3 to 4.5% strain | 12 to 18 kN | 0.03 to 0.05 N·m² |
| The firmware's `belt_elongation_coefficient`, 5e-5 per N | 20 kN | 0.04 to 0.06 N·m² |
| Gates table for a 2 mm pitch belt, scaled to 6 mm | 24 kN | 0.05 to 0.07 N·m² |

All 3 are inside the simulated range of 0.03 to 0.10 N·m². The pulleys have 16 teeth (10.2 mm pitch diameter).

## Belt feed simulation

`belt_feed_sim/` holds a MuJoCo model of a new belt that is fed through the guides of a motor carrier. It answers why the end of the belt stopped between the 2 idler bearings on the carriers of 2026-11-26, and which guide shape leads it around the pulley.

- `belt_feed_sim.py` is the model: the section of the guides at the belt. The belt is a chain of links with a bending stiffness, with teeth and a square end. The pulley and the bearings turn freely, and the walls have friction. Its header lists the estimated inputs.
- `cases/both_ways.txt` is the first case list and `results/both_ways.txt` its result table. `cases/tunnel_ramp.txt` and `results/tunnel_ramp.txt` are for the [tunnel mouth](#tunnel-mouth) (below). `uv run belt_feed_sim.py cases/both_ways.txt` runs the list again (about 15 minutes). `uv run belt_feed_sim.py NAME key=value ...` runs one case and writes its picture.

Each design gets 160 cases: 2 feed directions (from the slack tunnel, from the slot in the top rim), 2 ways to move the belt (pushed from behind, pulled in by the pulley), friction 0.4 and 1.2, bending stiffness 10 and 40 N·mm², 5 values of curl, and an end cut on a tooth or between 2 teeth. A case passes when the end comes out through the other guide with a push of less than 10 N.

| Design | Cases that pass | Mean push in those cases |
|---|---|---|
| Carriers of 2026-11-26 | 41 of 160 | 9.0 N |
| Shoe at 6.6 mm, 0.4 mm to the bearings, funnel | 154 of 160 | 5.7 N |

The table is from 2026-11-26, when the bearings were 0.38 mm from the back of the belt. They are now 0.2 mm from it, and the same design passes 141 of 160 cases (see [Tunnel mouth](#tunnel-mouth)).

![Belt feed before and after](belt_feed_sim/feed_before_after.png)

The pictures show the right carrier from the plate side, with the default belt. The slack tunnel is at the top right and the hook channel at the bottom left. The thin lines are the belt during the feed, and the thick line is the belt at the end.

Results:

- On the carriers of 2026-11-26, the end of the belt leaves the first bearing on a straight line, because nothing bends it. It meets the short piece of curved wall, then the side of the second bearing, and stops there. This is the same place as in the video of 2026-11-26. It happens in both feed directions.
- The radius of the shoe has a best value. At 6.0 to 6.4 mm, a belt end that rides on a bearing meets the edge of the shoe. At 6.8 mm and more, the belt end meets the next bearing too steeply. A shoe that is wider at its ends was worse than a shoe with one radius.
- The 6 cases that still fail all have the stiffest belt with a curl away from its teeth. With no curl, or a curl toward the teeth, 96 of 96 cases pass. So bend the end of the belt straight, or toward the teeth, before the feed.

Limits: the bending stiffness, the friction and the curl of the belt are estimates. The model has 2 dimensions, so it does not show a belt that moves between the flanges. The new carriers are not printed or tested.

## Pen mechanism test rig

`pen_lift/pen_lift.3mf` holds the corner of the bottom part with the servo posts, the pen guide and the switch mount (72 × 70 × 36 mm), and the new pen holder. Print it to try the mechanism without printing the whole bottom. It uses `pen_lift.py`, the same code as the build.

The test must show these points:

- The holder slides with no filing, in PETG and in PLA.
- The holder follows 100 up and down cycles and travels at least 12 mm.
- The servo is quiet at pen down, and the holder stays up for 10 minutes with the servo unplugged.

The file also holds a **stand** for the rig (84 × 68 × 55 mm, `rig_stand.py`). It holds the rig upright, as the Mural hangs on a wall, with the top rim up and the pen axis horizontal. The back wall of the stand is the wall for the pen. Print it with its base on the bed, with no supports. Slide the rig in from the top, with its wall face on the back wall, until it rests on the base. Test on the stand: a rig that lies on the desk lets gravity lower the pen holder, and the Mural on the wall has no such help.

To build the parts again after a change, run these 3 scripts in `variants/mks-dlc32-v2.1/experiments/pen_lift/` with `uv run`: `pen_lift_rig.py`, `rig_stand.py`, then `make_pen_lift_3mf.py`.

![Pen mechanism rig](pen_lift/check_iso.png)

### Tunnel mouth

On the carriers of 2026-11-27, a belt that the pulley fed from the top rim often missed the slack tunnel. The carriers now have a lip and a ramp on the teeth side of the tunnel mouth (`lip_r=6.6 ramp=1`, see **Tunnel mouth** in the [guide](../README.md#motors-closer-to-the-wall)). `cases/tunnel_ramp.txt` runs the 160 belts for the carrier of 2026-11-27 (`base`) and for the carrier with the lip and the ramp (`ramp`).

| Design | Cases that pass | Mean push in those cases |
|---|---|---|
| Carriers of 2026-11-27 | 141 of 160 | 6.6 N |
| With the lip and the ramp | 139 of 160 | 6.6 N |

- The model does not show the fault of the print. A belt that the pulley feeds from the top rim passes in 37 of 40 cases with both designs, and the 3 cases that fail stop before the tunnel. On the pulley of the model the teeth of the belt touch nothing, so the model has no belt end that stays in the grooves. The ramp is from the geometry, not from this model.
- The ramp has a cost in the other direction. In 3 of 40 cases, a belt that is pushed in by hand through the slack tunnel goes up the ramp and passes between the pulley and the tip of the ramp, so it turns the wrong way round the pulley. All 3 have the strongest curl toward the teeth and an end cut on a tooth. A belt that the pulley pulls in through the tunnel is not changed (37 of 40).
- So feed a new belt from the top rim, or straighten its end before a feed through the slack tunnel.

### Guide search

`belt_feed_sim/optimize.py` compares guide shapes for a belt that the pulley feeds from the top rim. For this, the model has a pulley with grooves and a motor (`drive=1`). It has 2 goals, with a list of shapes for each:

- **Input.** The belt must meet the pulley where the straight strand meets it, and along its surface, and it must not go to the inner side of the carrier before the pulley. `uv run optimize.py input` runs 14 shapes with 32 belts each and writes `results/optimize_input.txt`.
- **Output.** The belt end must find the slack tunnel and go through all of it. `uv run optimize.py output` runs 17 shapes with 24 belts each, with the tunnel 0, 0.5 and 1.0 mm out of place, and writes `results/optimize_output.txt`.

Results of 2026-11-27:

- **Input.** A longer wall on the teeth side of the hook channel (`fin_lip=1`), up to the shoe circle between the flanges, is the best shape. The belt first touches the pulley 19° before the meeting place, not 26°, at 30° to the surface, not 40°. It goes 0.67 mm to the inner side on average, not 0.94 mm, and 1.77 mm at most, not 2.36 mm. A throat behind the back of the belt adds nothing, and a throat with 0.2 mm of room is worse than no throat.
- **Output.** The model does not separate the shapes. The carrier of 2026-11-27, the lip and all 9 ramps pass the same 21 of 24 cases. A stripper inside the flange of the pulley (5.3 mm) passes no case when the tunnel is 1.0 mm out of place, because its face is 0.3 mm from the teeth of the strand. So the model gives no reason for a stripper, and it does not show the fault of the print.

## Print path check

`print_check/print_check.py` finds the places where the printer puts a line on nothing. It slices the plate with the Bambu Studio command line (about 20 seconds), follows each line of each layer, and measures how far the line is from the plastic of the layer below. It reports, for each part: loops and lines with no support, lines that end in the air, lines that curve between 2 supports, and bridges longer than 30 mm. A straight bridge with both ends on plastic is not a problem. Run it after `make_3mf.py`:

```sh
uv run variants/mks-dlc32-v2.1/experiments/print_check/print_check.py --png /tmp/print_check
```

With `--png`, it writes one picture of each place. It also reads a sliced file that Bambu Studio exported (`.gcode.3mf`). The script reports each place, and you must decide if it matters. For example, the seat of each carrier screw head is a ring that starts 1.3 mm from the layer below: the script reports it, and it is a known overhang. On 2026-11-27 it reports 15 places. The largest are 2 tabs of the cover that start 9.8 mm from the layer below (layer 152). The pocket of the motor boss without its bridge steps was the worst place of a carrier (4 loops in the air and 497 mm of line, up to 3.7 mm from the layer below). With the steps, 25 mm of line is left, at the thin part of the pocket wall.

## Removed experiments

The test rig and the 9 test pen holders for the upstream gear and rack were removed on 2026-11-24, because the build has no gear now. They are in the git history, under `experiments/servo_rig/` and `experiments/pen_holder_test/`. Their results that still apply are the 21.3 mm pen guide bore and the 1.6 mm servo pilot holes.

The roller pocket test piece (`experiments/roller_pocket/`, one pocket of the bottom part in a 22 mm block) was removed on 2026-11-27. Two pieces were printed on 2026-11-25, and the second, with the cone seat, held the roller well. It is in the git history, in commit 14ca436.

The test card (`experiments/test_card/`, a 240 × 180 mm drawing to judge the line quality) was removed on 2026-11-27. No Mural drew it. It is in the git history, in commit 14ca436.

## Swappable OUT shapes

`guide_test/` holds OUT channel parts with other shapes, for the carriers with swappable channels (2026-11-29 to 2026-12-01). The carriers of the build are one piece again (see **Channels in one piece** in [Motors closer to the wall](../README.md#motors-closer-to-the-wall)), so these parts do not fit them, and `guide_test.py` runs only at commit 4cbeb2c.

- `guide_test.py` makes the parts with the code of `enclosure.py` (`guide_module`) and checks them against the pulley, the bearings, the bolt heads and the carrier. `make_guide_test_3mf.py` puts them on one plate for each side.
- The shapes: `no_floor`, `fin_ramp`, `fin_ramp_no_floor`, `tongue`, `tall` and `fin_ramp_tall`. The docstring of the script says what each one is for.
- `tongue` is the design that a review by 3 models (Claude Fable, Claude Opus, GPT Sol) agreed on, on 2026-11-29. The face of the fin goes on to a tip 5.35 mm from the motor axis, between the flanges of the pulley, so it lifts a belt end that stays on the pulley. Their simulations: 6 of 32, 4 of 24 and 2 of 16 belts with a curled end come out of the channel of the build, and 30 of 32, 23 of 24 and 16 of 16 come out with the tongue. To fit it, hold the part 1.4 mm off the plate and 2 mm down the channel, move it toward the pulley, and put it down on its collars. The tip must be 4.84 to 5.47 mm from the axis: check with a 0.4 mm feeler between the tip and the teeth of the pulley.

Bench result of 2026-11-29, with the carrier guide side up: the channel of the build fed the belt out in 9 of 10 feeds on video, and in many more by hand. The bracket of 2026-11-27 fed well on that day too, after one feed that stopped at the mouth of the hook channel in the morning. In the one feed that failed, the belt end stayed on the pulley, passed the mouth and went on round. So the shapes of the build stay, and these parts are here for the day the fault comes back.

Limits:

- `printed_parts_left.jpg` and `plate_map_left.png` show the parts printed on 2026-11-29. They are for the first test carrier, with 2 mounts in other places: they do not fit a carrier of the build. The parts with the mounts of the build are not printed.
- The bench runs had the guides up. In the bot on its back the guides are down, and the belt lies on the floor of the channel. The floor face of the build is 0.9 mm above the lower flange of a pulley that stands 1.0 mm off the motor boss. Not tested.
- Every OUT part has one bridge line with a free end in the ceiling of its second counterbore (print path check). The counterbore is 2 layers deeper than its collar for this.
