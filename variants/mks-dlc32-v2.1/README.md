# Mural with the MKS DLC32 V2.1 or V2.2

This variant uses the Makerbase **MKS DLC32 V2.1 or V2.2** controller in place of the TMC2209 Pen/Laser FluidNC controller. Everything else follows the main build at [getmural.me](https://getmural.me), including the OLED.

The parts of the main build in `STLs/` and its BOM are not changed. Its firmware target (`esp32dev`) builds from the same shared code, so this branch also changes the main build: a new partition table (one flash over USB is necessary), over-the-air updates, a serial speed of 115200, and new setup steps in the web UI. Pick one setup and use only its parts and firmware.

> **Status:** the enclosure is printed, and the firmware runs on a **V2.2** board with A4988 drivers. The SD card, WiFi, the pen servo, both motors and homing work. A full drawing is not tested yet. On 2026-11-26 the A4988 drivers were replaced with BIGTREETECH TMC2209 V1.3 drivers. With the motors on the desk, both make 1/8 steps and turn the correct way. Homing and drawing are not tested with them yet. The OLED on J2 replaced the MKS TS24 screen on 2026-11-24 and is not tested on the board yet. The [pen mechanism](#pen-mechanism) changed on 2026-11-24. Its test rig was printed and tested on 2026-11-25: the servo moves the pen holder over the full travel, and it jams only when it pushes the holder into its lowest position. The firmware for the mechanism moved the pen holder up and down in 20 of 20 cycles on the test rig with the rig flat on the desk, and in 30 of 30 cycles with the rig upright. On 2026-11-25 the motors moved 13 mm closer to the wall in the model (see [Motors closer to the wall](#motors-closer-to-the-wall)): the carriers were printed on 2026-11-27, and a wall test of the new bottom and carriers is not recorded yet. Homing worked on the old homing ears. The bottom with the new ears is not printed yet.

## V2.1 and V2.2

The V2.2 has the same connectors, silkscreen and GPIO pins as the V2.1 for everything Mural uses. Makerbase publishes drawings only up to V2.1_003. The positions in this guide and in the enclosure model come from the V2.1 board model.

## What is different

| Main build | This variant |
|---|---|
| TMC2209 Pen/Laser FluidNC controller | MKS DLC32 V2.1 or V2.2 and **2 stepstick drivers** (TMC2209 or A4988) with heatsinks |
| OLED wired to the controller | The same OLED, wired to the board's I2C header **J2** with 4 jumper wires. The OLED end is soldered (see [OLED](#oled)). |
| `bottom`, `cover`, `pen`, both motor carriers and both belt loops from `STLs/` | `output/stl/bottom.stl`, `output/stl/cover.stl`, `output/stl/pen_holder.stl`, `output/stl/screen_holder.stl`, `output/stl/servo_clamp.stl`, `output/stl/left_motor_carrier.stl`, `output/stl/right_motor_carrier.stl`, the 4 belt guides `output/stl/left_belt_guide_in.stl`, `left_belt_guide_out.stl`, `right_belt_guide_in.stl` and `right_belt_guide_out.stl`, `output/stl/left_belt_loop.stl`, `output/stl/right_belt_loop.stl`, and `output/stl/pd_adapter.stl` from this folder (the bottom starts from the bottom of upstream's `mks-dlc32` branch) |
| The belts leave the Mural 41 mm from the wall | The belts leave **28 mm** from the bottom plate, so the Mural hangs flat. The motors lie with their face on the carrier plate, which is 6 mm thick and has a pocket for the round boss of the motor. The motor bolts are **M3 × 8**. The belt guides and the idler bearings are under the carrier plate. See [Motors closer to the wall](#motors-closer-to-the-wall). |
| 2 623ZZ ball bearings, one for each motor carrier. Each bolt cuts its thread in the plastic. | **4** 623ZZ ball bearings, two for each motor carrier, 2 more M3 × 10 bolts for them, **4 M3 washers**, and **4 more M3 heat-set inserts**: each bearing bolt goes into an insert, with a washer under its head. Without the washer the end of the bolt reaches the end of its hole (0.1 mm too far) before the bearing is tight |
| The belt guides are one piece with each motor carrier | The 2 belt channels of each carrier are **separate printed parts**: the tunnel of the slack strand (IN) and the channel of the strand to the hook (OUT). Each has 2 **M3 × 8** screws in 2 M3 heat-set inserts of the carrier: **8 more inserts and 8 more screws**. A channel shape can then change with a print of one small part. See **Swappable channels** in [Motors closer to the wall](#motors-closer-to-the-wall). |
| A printed `Spur Gear (20 teeth)` on the servo drives a rack on the pen holder | The **stock servo horn** drives the pen holder. No printed gear. See [Pen mechanism](#pen-mechanism). |
| PETG HF, upstream print settings | PETG HF with 4 walls, 25% gyroid infill and 4 bottom layers (see [Printed parts](#printed-parts)) |
| — | 4 more M3 heat-set inserts for the board, the same as the main build's |
| 2 M3 × 6 homing bolts, each in a plain hole of an ear | 2 **M3 thumb screws** as the homing stops, each in an M3 heat-set insert. The ears are new and 5 mm longer. See [Homing](#homing). |
| 4.2 mm holes for the heat-set inserts, with a 0.6 mm chamfer | **Tapered pockets** for all 35 inserts (19 in the bottom, 12 in the carriers, 4 in the cover for the PD clamp and OLED screen holder). A cold insert goes in about 2 mm and stands upright. See [Heat-set inserts](#heat-set-inserts). |
| USB-C Power Delivery trigger module (the purple board with a 3-way switch and screw terminals), in a pocket of the cover | The same module, or a **PDC004-PD** 15 V module in the printed **PD adapter**. See [PD adapter](#pd-adapter). |
| — | A **5.5 × 2.1 mm male DC barrel pigtail**, center positive, 18–22 AWG (search for "5.5x2.1mm male DC pigtail"), or the plug cut from an old power supply that fits the jack. Its bare leads go into the VCC and GND screw terminals of the PD trigger, and the plug goes into the board's DC-007B jack. A 5.5 × 2.5 mm plug fits loosely on the 2.0 mm pin and makes a bad contact. |

Print all the other parts from the upstream 3MF files in `STLs/`.

## Assembly notes

These points apply to the main guide's steps, and they were easy to get wrong.

- **Motors to carriers (step 14).** The pulley side of the motor goes against the carrier, with the pulley through the large center hole and the round boss of the motor in the pocket of the plate. The motor face must lie flat on the plate, with no gap, before you fit the bolts. The label side faces away. The bolts are **M3 × 8** in this variant, not M3 × 25. They go in **from the pulley side**, each head in its recess, and screw into the threaded holes in the motor's front face. They have 3 mm of thread in the motor, and the motor thread is at least 3 mm deep. Do not use longer bolts: a bolt that bottoms out in the thread leaves the motor loose. The back of the motor has no threads: bolts put in from the label side only bite plastic. This variant does not use spacer rings under the motor, and it does not use the upstream pulley spacer.
- **Homing stops (step 21).** The homing stops are on the Mural, not in the wall. In this variant they are 2 M3 thumb screws, not M3 × 6 bolts. See [Homing](#homing).

## Pen mechanism

This variant does not use the upstream gear and rack. Three printed fits decided if that drive worked: the pen guide bore, the gear bore on the servo spline, and the rack mesh. The new mechanism has none of them.

> **Tested on a rig only.** The mechanism worked on a test rig (see [How the firmware moves the pen](#how-the-firmware-moves-the-pen)). It is not tested in the Mural yet.

### How it works

- The **stock horn** of the MG90S is on the servo spline. No printed part touches the spline.
- The pen holder has a **slot with a roof and a floor**. The horn arm turns in the slot. The roof and the floor each have a round lip at their outer end. The side of the arm pushes the roof lip to lift the pen and the floor lip to lower it. The end of the arm touches nothing.
- The end of the holder tube is a **cone**, and the bottom of the pen guide has a cone seat. The cone centres the holder only on the stop pad, 0.3 mm above the seat. At pen down (1.8 mm above the seat) and at load (2.3 mm) the tube end is out of the cone, and it has 0.85 mm of side play (`check/report.txt`).
- The tube is 19.6 mm in the 21.3 mm guide bore. A print error of 0.3 mm on both parts cannot bind it.
- The slot is 6.9 mm high between the crests of the lips (`SLOT_H`). The arm is 4.4 to 5.6 mm high there, so the holder follows the arm with 1.5 to 2.5 mm of play.
- The mechanism has no spring.

![Pen up](images/pen_lift_arm_up.png)

![Pen down](images/pen_lift_arm_down.png)

The pictures show a cut through the horn arm, seen along the wall from above. The wall is at the bottom.

### Parts

| Part | Notes |
|---|---|
| Horn of the MG90S, with its screw | From the servo bag. The model uses a horn that is 15.0 mm from the shaft centre to the arm end, 4.0 mm wide at the end and 2.15 mm thick. Measure yours. For another size, change the `HORN_*` values in `pen_lift.py` and build again. |
| `output/stl/pen_holder.stl` | It replaces the upstream `pen` part. The upstream `Spur Gear (20 teeth)` is not used. |
| Optional: KW12-3 roller lever switch, 2 M2 × 12 screws, 2 M2 nuts | The bottom has a mount wall for it beside the servo. The firmware does not read it yet, so you can leave it out. |

### Prepare the horn

A double-arm horn must lose one arm: at pen up, the second arm would hit the bottom plate. Cut it off flush with the round hub, with side cutters.

### Fit the servo, the horn and the pen holder

Do these steps before you mount the motor carriers. The board must run with the `mks_dlc32` firmware.

The exact tooth of the horn on the shaft is not important. The firmware finds the stop of the holder afterwards (see [Find the stop](#find-the-stop)). The horn must only go on near the fitting position, so that the whole travel is inside the range of the servo.

1. Screw the servo to its 2 posts, as in the main guide. Use 2 mm self-tapping screws no longer than the servo ear plus 3.75 mm. Stop when the servo is snug: a screw that is too tight can split a post.
2. Connect the servo (see [Wiring](#wiring)) and power the board. In the web UI, open the **Pen** step and press **Horn fitting position**. The servo goes to 45°.
3. Put the arm of the horn into the slot of the key, and put the pen holder into the pen guide from above, with its key toward the servo.
4. Push the holder down to its stop, toward the wall.
5. Push the horn onto the shaft at the tooth that fits. Do not turn the shaft.
6. Put in the horn screw through the hole in the top rim of the bottom part. The hole is in line with the servo shaft. Do this before you fit the optional switch, which is in that line.
7. Do [Find the stop](#find-the-stop).

The stop is then at about 45°, within one tooth (17°) and the play of the slot. Pen up is 72° above the stop and the arm leaves the lips 90° above it (the firmware stops at 88°), so the travel is around the centre of the servo (90°).

To take the holder out, jog the arm up until it leaves the slot: about 90° above the stop.

Then mount the motor carriers, as in the main guide. The key of the holder is wider than the opening between the carriers, so the holder cannot come out after that. To take it out, remove a carrier.

### How the firmware moves the pen

The rig tests on 2026-11-25 (blue rig, white PLA holder) gave these results:

- Pen down worked in every cycle.
- The servo must not push the holder down inside the cone seat, which is the last 1.5 mm of the travel. After such a push, the arm cannot lift the holder again. The arm pushes 15 mm beside the tube, and that tilts and jams a holder that cannot go lower. A hand on the tube frees it at once.
- With the first holder, pen up was not reliable. In 1 of 4 to 1 of 2 moves, the holder stopped about 6 mm above the seat, and the servo could not lift it further. The speed of the move made no difference. The arm then pointed straight at the pen.
- That holder had flat faces on its roof and floor. Below that arm position the sharp end edge of the roof rode on the side of the arm, and above it the roof rode on the round end of the arm. The contact jumped 2.8 mm at the place where the holder stuck. The travel below that position passed 20 of 20 cycles.
- The holder now has the round lips, so the contact has no jump. With this holder, pen up and pen down worked in 20 of 20 cycles with the rig flat on the desk (wall side down), and in 30 of 30 cycles with the rig upright in its stand, as on a wall. Upright, with the servo scale below, the travel from pen down to pen up was 10.8 mm. The design value is 10.7 mm.
- Upright and with no pen, the pen-down position changed by up to 1.6 mm between cycles. The arm pushes the holder to pen down, and the holder can then slide on toward the wall through the play of the slot. With a pen and its tip on the back wall of the stand, pen down was within 0.2 mm in each run (135 cycles in 2 sessions, none stuck).
- In that test the pen was clamped 1.2 mm too deep. At pen down the holder was 1.0 mm above its stop, and the arm pushes it only to 1.7 mm. So the arm did not press the tip on the wall. The load position was then on the floor lip, and the push on the pen moved the holder off the arm. The load position is now under the roof lip, 18° above the stop. This is not tested yet.
- In a run of 68 cycles with no pause (4.5 minutes, pen fitted), pen down stayed within 0.2 mm. Pen up was 0.3 to 0.4 mm lower in the first 5 cycles after a rest, and then stayed within 0.2 mm.
- The MG90S of the rig turns 1.29° for each degree of the default pulse range of the ESP32Servo library (544 to 2400 µs): 8.0 µs for each degree of the arm. The camera measured the lift of the holder at 26 servo angles, and the model gave the arm angle for each lift. The firmware now sends 780 to 2220 µs for 0° to 180°, so one degree in the firmware is one degree of the arm. A first value, 1.46, was wrong: the video frames are 18% more zoomed than the still pictures that gave the scale. With that value, pen up was 2 mm too low. A different servo type can have a different scale. After a servo change, measure the pen-up height.
- The firmware now uses a 16-bit timer for the servo. With the default 10 bits, one step was 19.5 µs, which is 2.4° of the arm.
- The first holder was tested before the scale was known. Its pen-up move turned the arm about 89°, not 69°. So the cause of its fault is not certain.

So the `mks_dlc32` firmware never pushes into the stop:

- You find the **stop** one time: the servo angle where the arm holds the holder on its lowest position, so the holder has no play on the arm. The board saves it.
- Every position is a fixed number of degrees above the stop. The numbers come from `pen_lift.py`: a run of `enclosure.py` writes them to `check/report.txt`.

| Position | Degrees above the stop | Holder above its cone seat |
|---|---|---|
| Pen down | 6 | 1.8 mm |
| Load | 18 | 2.3 mm, with the roof lip on the arm |
| Pen up | 72 | 12.5 mm |

- After each move, the servo gets no pulses, so it does not hum or heat. There are two exceptions. At the load position the servo holds, because you push the holder on the arm. During a drawing the servo holds pen up and pen down until the drawing ends: with no pulses, the bumps of a textured wall pushed the pen back through the gears, and the line became faint. Otherwise the gears of the servo hold the position. The firmware sets the pulse width to 0 for this and keeps the servo attached. A detach and a new attach for each move made the servo go to a wrong angle on the rig.
- The bottom part has a **stop pad** under the key of the holder. The key lands on it 0.3 mm above the cone seat, in line with the arm. So a command that goes too low pushes on the pad and cannot tilt the holder.

The main build (`esp32dev`) keeps the angle slider of the gear and rack.

### Find the stop

Do this one time, and again after you take the horn off the shaft. The spline has steps of 17°, so the stop angle is different for each fit of the horn.

1. Take the pen out of the holder.
2. Open the **Pen** step of the web UI. It shows **Find the stop of the pen holder**.
3. Move the pen holder along the pen by hand. It has a little play on the arm of the servo, and you feel 2 soft stops. If it has no play, press **Raise 1°** until it has. The first step can make a larger move.
4. Press **Lower 1°**, and feel the play again. Do this until the play is gone. One degree changes the play by 0.2 mm.
5. Do not go lower when the play is gone. Press **The holder has no play**. The arm moves up to pen down.

The stop does not need to be exact, because you clamp the pen at the load position after it. An error of 2° moves all positions by 0.4 mm. This method is not tested by hand yet. On the rig, a camera fit gave the stop.

### Set the pen

1. Press **Load position**. The servo holds this position with power.
2. Push the pen holder toward the wall until it stops on the arm.
3. Put the pen in the holder. Push it until its tip touches the wall, and tighten the bolt.
4. Press **Pen down** and **Pen up** to try it. Pen down must make a mark, and pen up must clear the wall. **Raise Mural** and **Lower Mural** move the Mural 100 mm for a test on another part of the wall.
5. Press **The pen is set**.

After a restart, the pen step offers **The pen is set** at once, because the stop is saved.

In **Tools**, the buttons **Up**, **Load** and **Down** move the holder to the same positions.

### Check the travel from a terminal

`/setServo` sends a raw angle, with no limit, on the top distance and pen screens. The other 3 routes work when the Mural does not move.

```sh
B=http://mural.local
curl -X POST -d delta=-1 $B/penJog          # 1 degree toward the wall, answers with the angle
curl -X POST $B/penStop                     # the holder is at its stop now
curl -X POST -d position=load $B/penTo      # up, load, down or fit
curl -X POST -d angle=90 $B/setServo        # raw angle
```

With the horn on the tooth of the model, the stop is at about 21° and pen up is at 90°. On the blue test rig the stop is at 26°. Above 90° over the stop, the arm leaves the lips.

### Optional switch

The switch closes when the pen holder is more than about 6.5 mm above its seat. A ramp on the key of the holder pushes its roller. The firmware does not read the switch yet.

1. Fit the switch after the pen holder is in, with the holder down.
2. Put the switch against the mount wall beside the servo, on the side of the wall toward the servo. Its lever points at the pen holder, and its roller is at the end away from the bottom plate.
3. Push 2 M2 × 12 screws through the switch and the wall. Put the 2 M2 nuts into the hexagon pockets on the back of the wall.
4. Lift the pen holder by hand. The switch must click at about 6.5 mm.

## Motors closer to the wall

The first print hung with its top edge on the wall and its bottom edge 8 to 11 mm away. The cause is the belt, not the weight: a belt does not bend over its edge, and it ran from the pulley, 41 mm from the wall, to a hook at the wall. A rigid-body hang simulation reproduces this 8 to 11 mm tilt for belt edge stiffness 0.03 to 0.10 N·m², and gives a flat Mural with the belt 25 to 28 mm from the wall.

So this variant puts the belt at **28 mm**. The motors, with their pulleys, are 13 mm closer to the wall.

What changed in the parts:

- **Motor carriers.** The underside of the plate is where it was, because the pen mechanism is under the right carrier. The plate is 6 mm thick, not 3 mm: it is 3 mm higher on the motor side. The motor lies with its face on the plate, and the round boss around its shaft (22 mm wide, 2 mm high) sits in a pocket of 22.3 × 2.6 mm. The pocket centres the motor, so the distance from the pulley to the idler bearings does not depend on the play of the motor bolts. The first carriers held the motor on 3 loose rings of 6 mm. A motor that was fitted with no rings lay with its boss on the plate, and the 3 motor bolts bent the plate toward the motor (2026-11-27). The idler bearings stand on that plate, so the belt jumped teeth: in a pull test with a luggage scale it jumped at 0.26 kg with the pulley held. The carriers with the 6 mm plate were printed in PLA on 2026-11-27: they sat flat on the motor, and the belt held much more than 0.26 kg (no scale reading). A pulley that touched the boss of the motor rubbed on it, so the pulley must stand a little off the boss. With the pulley 1.0 mm from the boss, the belt ran well in a test run on that day. Less than 1.3 mm is sufficient. The belt guides of the upstream carrier are now under the plate, where the belt is.
- **Belt guides.** Each carrier has these guides under its plate. The 2 channels are separate parts on the plate (see **Swappable channels** below). The strand to the wall hook runs in a closed channel from the top rim to the pulley. A curved wall goes around the pulley, 1 mm outside its flanges. Two idler bearings hold the back of the belt near the pulley, one at each end of the quarter turn. Between the bearings, a shoe leads the end of a new belt around the pulley (see **Belt feed** below). The shoe stands on a post of about 3 × 3 mm between the 2 bearings, which was brittle on the print of 2026-11-27. A rib now stands behind the post, away from the pulley: it is narrow between the bearings, 12 mm wide behind them, and it ends before the head of the motor bolt (`POST_RIB`). The slack strand runs in a closed tunnel from the pulley to the side wall. The mouth of the tunnel has a lip and a ramp on the teeth side (see **Tunnel mouth** below). The belt has only a quarter turn on the pulley, and the slack strand has no tension, so these guides keep the belt on the teeth.
- **Idler bearings.** Each 623ZZ bearing sits on a boss under the plate, 0.58 mm from the pitch circle of the pulley. That leaves 0.2 mm between the bearing and the back of the belt (`IDLER_BELT_GAP`), a quarter of a tooth: the teeth are 0.75 mm high. The upstream carrier leaves 0.38 mm. The pocket for the boss of the motor keeps this distance, because it centres the motor. A smaller room makes the feed of a new belt worse: in the belt feed simulation 4% of the cases jam at 0.38 mm and 20% at 0.1 mm. Carriers with 0.2 mm were printed in PLA on 2026-11-27: the belt held much more than the 0.26 kg of the first carriers (no scale reading). A drawing on the wall with them is not done yet.
- **Why 2 bearings.** A carrier with only the first bearing was tested on 2026-11-26 (left motor). A belt under tension moved correctly. A belt without tension did not always move with the pulley. The walls leave the back of the belt 2 mm of room, so a slack belt came off the teeth at the hook end of the quarter turn. The carriers with 2 bearings were printed on 2026-11-26.
- **Belt feed.** On the carriers of 2026-11-26, the end of a new belt did not turn around the pulley: it stopped between the 2 bearings. The curved wall was 2 mm from the back of the belt there, and the bearings left only a short piece of it. The carriers now have 3 changes. A **shoe** between the bearings is 1.1 mm from the back of the belt (radius 6.6 mm). It is only as high as the gap between the flanges of the pulley (flange radius 6.5 mm), so the pulley still goes in from above. The walls come to 0.4 mm from the bearings, not 0.8 mm. The tunnel wall at the back of the belt goes on to the first bearing, with a **funnel** mouth. A 2D belt-feed simulation over 160 curl, friction and stiffness cases gave these shapes (raising pass rate from 41 to 154 of 160 before the tighter bearing gap, and 141 of 160 after it). The carriers of 2026-11-27 have them. On those carriers the belt end often missed the tunnel (see **Tunnel mouth** below).
- **Tunnel mouth.** On the carriers of 2026-11-27, a belt that the pulley fed from the top rim often missed the tunnel. The belt end stopped on the end of the tunnel wall on the teeth side, or it stayed on the pulley and went into the gap behind that wall end. That wall ended 7.5 mm from the motor axis, with a square corner 0.55 mm from the tooth tips of the strand. The wall now has 2 changes (`TUNNEL_RAMP`). A **lip** between the flanges of the pulley brings the wall end to 6.6 mm, the radius of the shoe. A **ramp** goes from the tip of the lip to the normal wall face, at 15°, over 9.5 mm. A straight belt end that points up to 25° toward the pulley meets the ramp and slides into the tunnel. Before, 5° was the limit. The wall is 2 mm thicker behind the ramp. The lip cannot come nearer to the pulley, because the flange of the pulley must pass it when the motor goes in. So it does not peel off a belt end that stays fully on the teeth: the back of that belt is 1.1 mm inside the lip. Not printed or tested yet.
- **Belt path.** The pulley hangs through the opening of the carrier plate, and the belt runs under the plate, 22 to 28 mm above the bottom plate. The bottom part has 2 slots for each belt, 3.1 mm wide and 9 mm high, with round mouths. The strand to the wall hook leaves on the inner side of the pulley, through the slot in the top rim. The slack strand leaves below the pulley, through the slot in the side wall.
- **Swappable channels.** The tunnel of the slack strand (IN: a new belt goes in there) and the channel of the strand to the hook (OUT) are 2 printed parts on each carrier, `*_belt_guide_in.stl` and `*_belt_guide_out.stl`. The carrier keeps its plate, the bosses of the 2 bearings, and the shoe with its post. Each channel part lies with its flat face on the plate, on 2 round collars of the carrier. Each collar holds an M3 heat-set insert, and an **M3 × 8** screw goes in from the guide side. The part has a round counterbore on its first collar and a slot on the second, so it goes back to the same place after a swap. The shapes of the channels are those of the carrier of 2026-11-28. A part adds only a roof of 0.8 mm over its channel, where the plate was, and the pads for its screws.
  - The reason: on 2026-11-29 the end of a new belt stopped at the mouth of the hook channel in the carrier of 2026-11-27. A review by 3 models agreed on a new OUT shape with a tongue between the flanges of the pulley. Then the belt fed well on the bench in both carriers (9 of 10 feeds on video with the shape of 2026-11-28, and many more by hand), so the build keeps its shapes. One feed failed: the belt end stayed on the pulley and went on round it. A new OUT shape can now be tried with a print of one small part. [experiments/guide_test](experiments/README.md#swappable-out-shapes) has 6 of them, with the tongue.
  - A part that goes on after the pulley can reach inside the radius of the pulley flanges (6.5 mm). No part of the carrier can, because the pulley goes in through the plate.
  - The pads stay 0.5 mm or more from the bottom part, and from the pen holder at pen up, which comes over the left end of the right carrier. The mounts are (u, v) in `GUIDE_MOUNTS`, from the axis of the right motor.
  - The parts with these mounts are not printed yet. The test parts of 2026-11-29 have 2 other mounts and do not fit.
- **Homing ears.** Both ears are 13 mm lower than upstream, at the height of the belt. They are new parts of the bottom, not the upstream ears: each holds an M3 heat-set insert for a thumb screw, 8.5 mm from the side wall (see [Homing](#homing)). The belt loop now goes from the slot in the top rim around the corner of the bottom part to the thumb screw. That path is 86.2 mm from the pulley to the far side of the screw head, not 40 mm, so `HOMED_STEP_OFFSET_MM` is 86.2 in `mural_variant.h` of this variant. The value is calculated from the model: measure it on the printed parts before the first drawing.
- **Pen switch.** The channel of the right carrier passes over it. The switch is 0.5 mm closer to the plate than before, so it stands on the plate and closes at a lift of 6.5 mm, not 7 mm. The top of its mount wall is 0.6 mm lower under the channel. The floor of the channel is 0.5 mm above the body of a fitted switch.
- **Motor bolts.** M3 × 8, not M3 × 25. The head of each bolt sits in a recess of 1 mm on the guide side.

What changed for the build:

1. Push the pulley down on the motor shaft, with its set screws toward the motor, until it is **1.0 mm** from the round boss of the motor. This gap is necessary: a pulley that touches the boss rubs on the motor (2026-11-27). The test run that worked had 1.0 mm. Keep the gap below 1.3 mm: more is not necessary, the teeth of the pulley are 7 mm long for the 6 mm belt, and the shoe is 1.2 mm from the hub. Tighten both set screws fully, one of them on the flat of the shaft. Then turn the shaft by hand: it must turn freely. With the motor face on the carrier plate, the teeth of the pulley are then at the belt. The upstream model shows 3 mm between its motor and its pulley, set with the upstream pulley spacer. Do not do that here: the plate of this carrier is 3 mm thicker for that reason. The set screws are not an adjustment: a pulley that is not tight turns on its shaft under load.
2. Set the 2 heat-set inserts in the bearing bosses of each carrier, flush with the face of the boss, and the 4 inserts in the collars for the channel parts, flush with the face of the collar (see [Heat-set inserts](#heat-set-inserts)). Then fit the motor with its pulley and the 2 idler bearings to the carrier. Then put the IN part and the OUT part on their collars and fasten each with 2 M3 × 8 screws. Turn the pulley by hand: it must turn with no rub.
3. Put the belt on before the carrier goes on Mural. Feed it from the side: push the end into the tunnel of the slack strand, which is the channel that ends at the slot in the side wall. Cut the end square. Keep the teeth toward the pulley. Push the end in until the pulley catches it, then turn the pulley. The guides lead the end around the pulley and out through the channel of the hook strand. Turn the pulley by hand: it must turn with the belt and with no hard spot. Lead the 2 ends of the belt out through their slots, the end for the wall hook through the top rim and the loose end through the side wall, and screw the carrier down.
4. Flash the firmware for this variant, the `mks_dlc32` build. Its header `mural_variant.h` sets `MID_PULLEY_TO_WALL_MM` to 29.5 (see [Ball rollers](#ball-rollers)) and `HOMED_STEP_OFFSET_MM` to 86.2. The main build has 41 mm and 40 mm.

Not tested on a wall yet. The carriers were printed on 2026-11-27 (see **Idler bearings** above). On the wall, check the gap at the bottom edge at 2 heights. The hang model also says that the force toward the wall is about 30% lower than before, 0.49 to 0.58 N at the top of the drawing area and 0.11 to 0.12 N at its bottom. That force must also carry the push of the pen.

## Ball rollers

The Mural rolls on 4 nylon balls, and its bottom plate does not touch the wall or the fresh ink. The balls stand 1.5 mm out of the wall face of the plate.

The rollers are nylon ball transfer units with a 1/3 inch ball (Amazon B0D1772H57, 20 in a pack). The sizes in `enclosure.py` come from the drawing in the listing: body 12.7 mm, flange 14.7 mm × 1.1 mm, 6.9 mm of body behind the flange, and the ball 2.5 mm above the flange.

- **Pockets.** Each roller goes into a pocket from the wall side, and the wall pushes it onto the seat of its flange. The pocket is 13.1 mm wide and has 3 crush ribs that leave 12.4 mm, so the fit does not depend on the exact size of the print. A 3 mm hole at the end of each pocket lets you push the roller out from inside.
- **No supports.** The pocket prints with its opening on the bed. Its seat and its end are 45° cones, so nothing prints in the air. The first test piece had a flat seat ring and a flat end, and both came out as loose strings.
- **Places.** A pocket needs a boss 13 mm high inside the case, and there are only 6 mm under the board. So 2 rollers are under the motors, and 2 are on a strip of plate below the cover.
- **Longer base.** That strip makes the bottom part 24 mm longer at its lower end: 178 mm, not 154 mm, leaving ~6.5 mm between the cover wall and the roller bosses so the cover drops on easily. The cover is the same. The power and USB plugs come out over the strip.
- **Firmware.** The pulleys are now 29.5 mm from the wall: 28 mm to the plate and 1.5 mm for the balls. `MID_PULLEY_TO_WALL_MM` is 29.5 in `mural_variant.h` of this variant.

In the hang model, the force on the wall is only 0.11 to 0.58 N, so the rollers do not change the drag much. They need a pair near the lower edge: with all rollers in the upper half, the Mural rocks on the lower pair and the pen distance changes by 0.6 mm. With the 4 rollers as built, the pen distance stays within 0.02 mm in the 6 cases, and the Mural is flat in 5 of them.

Tested: 2 test pieces in PLA (2026-11-25). The first held a roller with a good fit, but its flat faces printed as strings. The second, with the cones, printed clean and holds the roller well. Not tested yet: the 4 pockets in a bottom part, and the Mural on its rollers on a wall.

## Board setup

Do not plug or unplug drivers or motors while the power is on. A stepstick that is plugged in backwards or one pin off burns out at power-on.

### Drivers

Put the drivers in the **X** and **Z** sockets, as upstream's `mks-dlc32` guide does. Leave the Y socket empty.

Each socket is a black pin row and a green pin row. The driver sits over the capacitor and the red DIP switch. Turn each driver so that:

- its potentiometer faces up,
- its **EN** pin goes in the **green** row, at the end nearest the motor connectors,
- its **VMOT** pin goes in the **black** row, at the same end.

Use the **EN** label to turn the driver, not the potentiometer. On an A4988, the potentiometer then ends up at the DIP switch end. On a BIGTREETECH TMC2209 V1.3, the potentiometer is beside the EN pin, so it ends up at the end nearest the motor connectors. The chip of that TMC2209 is on the underside, and the heatsink goes on the top.

### Microstepping

The firmware expects **1/8 microstepping**. Set the DIP switches under the X and Z sockets before you put in the drivers, because the drivers cover them. Switch 1 is MS1, switch 2 is MS2 and switch 3 is MS3. ON connects the pin to +5 V.

| Driver | Switch 1 | Switch 2 | Switch 3 |
|---|---|---|---|
| TMC2209 | OFF | OFF | OFF |
| A4988 | **ON** | **ON** | OFF |

Check the driver chip before you set the switches. A4988 clones look like TMC2209 sticks. On the underside, an A4988 has the labels MS3, RESET and SLEEP.

A wrong setting does not damage anything, but it is easy to misread. Check the switches under **both** drivers.

- **All off with an A4988 (full step):** every move is 8 times faster and longer. The motor stalls at the start of fast moves, hums, and jerks back and forth, so it looks like a random direction or a weak motor. Homing fails on that side.
- **All on with an A4988 (1/16):** moves are half as long. The motor runs smoothly, so you only see it in the distance check.

The pulse and e-steps checks in [Testing the motors](#testing-the-motors) find both: a 5 mm pulse must move the belt about 5 mm.

### Motor current

The drivers run standalone, so the firmware cannot set the current. Set it with the potentiometer on each driver. The main build runs the pancake motors at about 0.7 A RMS, which is 1.0 A peak.

| Driver | Formula | Vref for the main build's current |
|---|---|---|
| TMC2209, 0.11 Ω sense resistors | Irms ≈ 0.71 × Vref | **1.0 V** |
| A4988, R10 (0.10 Ω) sense resistors | Vref = 8 × I_peak × Rs | **0.80 V** |

The sense resistors are the two small resistors next to the chip. Their marking (for example `R10`, `R100` or `R200`) gives Rs. Use the value printed on your drivers.

To measure Vref:

1. Connect the PD supply. **USB alone gives 0 V.** The drivers get their logic supply (VDD) from the board's +5 V rail, and USB does not power that rail.
2. Set the multimeter to DC volts.
3. Put the black lead on the driver's GND pin and the red lead on the metal center of the potentiometer.
4. Disconnect the power. Turn the potentiometer a little with a plastic or ceramic screwdriver.
5. Connect the power again and measure. Do steps 4 and 5 again until Vref is correct. Do not let the probe slip onto the chip pins.

The A4988 drivers we used read 0.58 V from the factory (about 0.73 A peak). That is enough to test the motors. Without heatsinks, stay at about 0.6 V. With heatsinks, set 0.80 V.

The BIGTREETECH TMC2209 V1.3 drivers we used read 1.25 V and 1.28 V from the factory (about 0.9 A RMS). We set them to 0.90 V and 0.96 V. On this driver:

- Clockwise lowers Vref. The full range of 0.2 V to 2.2 V is about three quarters of a turn, so 30° changes Vref by about 0.3 V.
- The potentiometer has no end stops. A turn that is too large goes through the lowest value into a dead zone, where Vref reads almost 0 V.
- The potentiometer is beside the VM pin, which has the motor supply. Disconnect the power before you turn the potentiometer, then connect it again to measure. One of our drivers read 0 V at every position after an adjustment with the power on, and we replaced it.

## Wiring

| What | Where on the DLC32 | Notes |
|---|---|---|
| Left motor | **X-MOTOR** (X socket) | See [Motor plugs](#motor-plugs). |
| Right motor | **Z-MOTOR** (Z socket) | See [Motor plugs](#motor-plugs). |
| Servo | **Probe** connector (J12): **5** = red, **G** = brown, **S** (IO22) = yellow/orange | One 3-pin JST-XH plug. The order differs from the servo plug, so re-pin it. If the pen jitters, see [Servo signal on J18](#servo-signal-on-j18). |
| OLED | I2C header **J2**: pin 1 = 3V3, 2 = GND, 3 = SDA (IO0), 4 = SCL (IO4) | 4 single dupont jumpers at the board end. Most 0.91" OLEDs are pinned GND, VCC, SCL, SDA, so match each wire by its label, not by position. |
| Power | USB-C PD trigger → barrel lead → **DC jack** | The barrel lead leaves the case through the notch in the cover's top wall, and the plug goes into the jack from outside. The board's USB port does not power the motors. |
| WiFi antenna | the antenna socket on the ESP32 module | The ESP32-WROOM-32U has no antenna on its PCB. Without the antenna, WiFi is weak or does not connect. |
| SD card | on-board slot | FAT32. The firmware offers to format a card that it cannot mount. |

Do not connect power or anything else to these:

- **Laser/spindle screw terminal J7.** Its negative terminal is a MOSFET switch, not ground. Feeding power into it can damage the board.
- **Fan headers J6 and J13** as a power input. Back-feeding them bypasses the board's fuse.
- **The V pin of the TTL header J18.** It carries the 12–24V input and destroys a servo.

### OLED

The OLED's 4 header pins point at the board. They end above the endstop and probe headers J10–J12, where the servo plugs in. Dupont plugs on the OLED pins would hit the servo plug, so do not use them at the OLED end:

1. Cut 4 female-to-female dupont jumpers in half, or use 4 wires with a female dupont plug on one end.
2. Solder the bare ends to the OLED pins: VCC, GND, SDA and SCL.
3. Cut the OLED pins flush with their black plastic spacer.
4. Plug the dupont ends onto J2 by their labels: VCC to pin 1 (3V3), GND to pin 2, SDA to pin 3, SCL to pin 4.

SDA is on IO0, a boot strapping pin. The OLED's pull-up resistors hold it high, which is the normal boot level, so the board boots with the OLED connected.

### Servo signal on J18

The S pin of the Probe connector J12 (IO22) has an RC filter and a pull-up resistor on it, so the servo signal there is weaker. Upstream's DLC32 guide uses IO32, the **S** pin of the laser TTL header J18, which has a 5 V level shifter. If the pen jitters:

1. Move only the servo's signal wire to J18's **S** pin. Keep red and brown on J12.
2. Change `PEN_SERVO_PIN` from 22 to 32 in `mural_variant.h` in this folder, and build again.

The board's red laser LED then flickers with the servo signal. That is expected.

### Motor plugs

The motor connectors are labeled **2B 2A 1A 1B**. Each motor coil must be on one adjacent pair: 2B and 2A for one coil, 1A and 1B for the other. With a coil split across the pairs, the motor buzzes and does not turn.

Wire colors do not tell you the coils. Measure them with the motor unplugged and the multimeter on the 200 Ω range. The two wires of one coil read a few ohms. Wires of different coils read open.

On the pancake motors we used, the coils are **red + green** and **blue + black**. Their cables came in the order red, blue, green, black, which splits both coils. Swap the **blue** and **green** pins in the plug housing, so the order is:

| Pin | 2B | 2A | 1A | 1B |
|---|---|---|---|---|
| Wire | black | blue | green | red |

The motor plugs have no key. Turning a plug around reverses the motor. It does not damage anything. The left motor is mounted mirrored, so it must turn the other way from the right motor. The firmware does not invert either channel, so the plug orientation sets the direction. Check each motor as in [Testing the motors](#testing-the-motors), and turn a plug around if its belt moves the wrong way.

### PD adapter

The cover has a pocket for the PD trigger of the main build, a board of 20 × 30.35 mm. The printed PD clamp holds that board with 2 screws. `output/stl/pd_adapter.stl` is a frame that holds a smaller **PDC004-PD** module (15 V, sold in packs, for example Amazon B09GVN9RZ3) in the same pocket, under the same clamp. The cover does not change.

Sizes of the PDC004-PD module, measured on 2026-11-26. The listings give 17.6 × 10.2 × 4.2 mm, which is not correct for these boards:

| Item | Size |
|---|---|
| PCB width | 10.66 mm |
| PCB thickness | 1.61 mm |
| Length with the socket | 20.0 mm |
| The socket past the edge of the PCB | about 1.1 mm (from a photo) |

The PCB is as thick as the PCB of the old module, and its socket also sits on top of the PCB. So the socket is at the height of the opening in the top wall, and the clamp presses on it as before. The frame only fills the pocket around the PCB:

- The frame is 20.1 × 30.45 × 4.5 mm. Its rails end 0.3 mm under the clamp, so the clamp also keeps the frame in the pocket.
- The front edge of the PCB lies against the inside of the top wall and takes the pull of the USB plug. The end of the slot takes the push.
- A channel behind the PCB holds the 2 wires, with 2 slots and a groove for a small cable tie (2.5 mm wide). The tie keeps the pull of the wires off the solder pads.

Assembly:

1. Solder the 2 leads of the barrel pigtail to the pads **+** and **−** of the module, from the socket face. Keep the back face of the PCB flat: cut the wire ends flush there.
2. Put the frame into the pocket, with the slot toward the top wall and the groove toward the cover.
3. Put the module into the slot, with the socket face toward you. Push the socket into the opening of the top wall first, then lay the PCB down.
4. Lay the 2 wires in the channel and fasten them with the cable tie.
5. Fit the PD clamp over the socket with its 2 screws.

Not tested yet: the adapter is not printed. The socket reaches about 1.1 mm into the top wall, which is 2.0 mm thick, so it stays 0.9 mm behind the outside of the cover. Check that the USB plug goes in fully and that the board gets 15 V.

## Testing the motors

Use the PD supply for every motor test. The board's USB port does not power the motors.

### In the web UI

The **Tools** dialog has a speed choice (**Slow**, **Medium**, **Fast**: 650, 1200 and 2000 steps/s) and a slider per motor: **-1** retracts (winds the belt in), **0** stops and **1** extends. The motor keeps turning until you move the slider back to 0. Open Tools with the ⚙ gear in the top-right corner of the first screen, the one that asks for the top distance. The gear is only on that screen. If the web UI is already past it, press reset on the board: the firmware always starts on the top distance screen.

### From a terminal

The same moves work over the network, which is handy for repeatable tests. The board accepts them on the top distance screen and on the Retract Belts screen. In other phases it answers 400 and logs `Rejected /command`.

```sh
B=http://mural.local                                     # or the address of your Mural
curl -X POST -d command=l-pulse-ext $B/command           # left belt 5 mm out, then stop
curl -X POST -d command=l-pulse-ret $B/command           # left belt 5 mm in
curl -X POST -d command=l-ext -d speed=800 $B/command    # run until stopped (speed optional, 50-3000 steps/s, default 650)
curl -X POST -d command=l-0 $B/command                   # stop
curl -X POST -d command=b-ext -d speed=2000 $B/command   # both motors together, like homing
curl -X POST -d command=b-0 $B/command
```

Use `r-` for the right motor. Wait about 0.6 s between pulses: a new pulse replaces one that is still running. A small helper for timed runs:

```sh
jog() { curl -s -X POST -d command=$1 -d speed=$2 $B/command >/dev/null; sleep 2; curl -s -X POST -d command=${1%%-*}-0 $B/command >/dev/null; }
jog l-ext 1200; jog r-ext 1200; jog b-ext 2000
```

### Checks

1. **Rotation.** Without the belts, run each motor for a second. It must turn smoothly in one direction. A buzz or a shake in place means a coil is split across the pairs (see [Motor plugs](#motor-plugs)).
2. **Distance and direction.** Send `l-pulse-ext` and `r-pulse-ext` 3 or 4 times each. Every pulse must move that belt **out about 5 mm, the same way every time**. A belt that moves much more, or jumps in and out at random, has the wrong DIP setting (see [Microstepping](#microstepping)). A belt that reliably comes in on `-ext` runs backwards: turn its plug around.
3. **Speed.** `jog b-ext 2000` must run both motors smoothly. Homing and pen-up moves use 2000 steps/s.
4. **Direction under load.** With the belts on and a little load on them, retract the left motor. The left side must rise. Do the same for the right motor.
5. **Heat.** After a few minutes, touch each driver chip briefly. Warm is normal. If you cannot keep a finger on it, lower Vref or fit heatsinks. An A4988 that overheats switches its motor off without a sound until it cools down.

The firmware does not invert either channel (`LEFT_DIR_INVERTED` and `RIGHT_DIR_INVERTED` in `mural_variant.h` in this folder). The left motor is mounted mirrored, so its plug orientation reverses it. If a belt moves the wrong way, turn that plug around with the power off, or change its `*_DIR_INVERTED` value.

### Pen servo

In Tools, **Up**, **Load** and **Down** move the pen holder, after the stop is found. From a terminal: `curl -X POST -d angle=70 $B/setServo` sends a raw angle. Use a JST-XH plug on the Probe connector. Dupont housings on JST-XH pins sit too high and lose contact: on 2026-11-24 they caused a servo that moved for some commands and not for others. `/setServo` works only on the top distance and pen calibration screens.

A smaller angle moves the pen toward the wall. See [Pen mechanism](#pen-mechanism) for the angles and their limits.

## Homing

The homing stops are on the 2 ears at the sides of the bottom part. In this variant the ears are 13 mm lower than upstream, at the height of the belt (see [Motors closer to the wall](#motors-closer-to-the-wall)).

Each homing stop is an **M3 thumb screw** in a heat-set insert. The belt loop goes over the head of the screw (11.1 mm on our screws), so the loop cannot come off while the motor pulls. The upstream ear has a plain M3 hole 3.8 mm from the side wall, and a thumb screw head does not fit there. The new ears:

- The screw is 8.5 mm from the side wall. The 15 mm ring of the belt loop then has 0.5 mm to the wall.
- The pad is 13 mm long from the wall (upstream 8 mm), 5 mm thick at its outer end, on a 45° rib. It prints with no supports.
- The insert goes in from the top of the pad (see [Heat-set inserts](#heat-set-inserts)). Below it, a 3.4 mm hole goes through the rib, so a thumb screw of any length fits.
- The belt loop must have a hole for the screw head. The upstream loop has an 11.0 mm hole, which is too small for an 11.1 mm head. The loops of this variant (`belt_loop.scad`, `output/stl/left_belt_loop.stl` and `right_belt_loop.stl`) have an 11.8 mm hole and a 2.0 mm ring, chosen from a test array of 11.4 to 12.4 mm holes printed around the thumb screw head.

The new ears are not printed or tested yet.

The firmware learns the belt lengths by pulling each belt loop against a **homing stop on the Mural**, then letting out the belt for the home position. The position only exists while the board has power and the motors hold the belts. A power cut or a reset loses it, and the firmware starts again at the top distance screen.

Do the homing **next to the wall** where the Mural will draw, with the power cable connected, and keep the power on until the drawing is finished:

1. Enter the **top distance** (between the two wall tacks). The web UI then goes to the belts.
2. **Retract Belts:** put the belt loops on the homing stops. Pick a speed (**Slow** 650, **Medium** 1200 or **Fast** 2000 steps/s, about 13, 24 and 40 mm/s) and run each motor in with its toggle until the loop is close. Then use **In 5 mm** until the motor stalls on the stop, and **Out 5 mm** if a loop went too far. Do not let a motor stall for long.
3. **Extend to home:** the firmware sets the origin and lets out both belts to the home position (about 400 mm at a 300 mm top distance).
4. Hang the belt loops on the wall tacks. Do not pull belt through the pulleys while you do this.
5. Choose and upload the image. A homed Mural goes straight to **pen calibration**.

## Drawing library

Every uploaded drawing is saved on the SD card under `/library/<id>/` (checked by default on the preview screen, with an opt-out toggle). This applies to both the `mks_dlc32` and `esp32dev` builds.

Each entry keeps the original SVG or raster file (`source.<ext>`), a preview thumbnail (`thumb.png`), and `meta.json` with its name, date, renderer, settings and placement transform. Pen commands are not stored: picking an entry from the **Library** gallery loads the original file and re-renders it in the browser for the current wall size. From the gallery you can filter by name, rename, delete, download the original, or open an entry to adjust or draw it again.

## Debugging

The firmware logs what it does: every UI request with its parameters and phase, phase changes, every move with its targets and speeds, the end position of every move, homing, uploads and drawing progress. While a drawing runs, the per-move lines are off, so the log cannot slow the stepping.

- **Web UI:** the **Debug** button (bottom right, on every screen) opens a drawer with the board's phase, uptime and free memory, a live table of both motors (position, target, speed), and the log. Board lines are `fw`, the UI's own API calls are `ui`. It turns red when the board stops answering.
- **Connection:** the web UI shows **Connected** at the bottom left of every screen. It asks the board (`GET /ping`) every 3 seconds when no other request got an answer. After 2 pings with no answer, about 5 seconds, a red **Connection lost** screen covers the page, and the page tries again every 2 seconds. When the board is back, the page reads the board state again and goes to the step of the board.
- **Drawing status:** while Mural draws, its web server reports, and it takes pause, resume and stop. The board gives each drawing an ID at `/run`, and every status event, `done` event and `/getState` answer carries it. The board sends the progress in percent, the pen position and the pen state (up or down) to every open page, about twice each second (server-sent events on `GET /events`). The Draw step follows one drawing ID and shows them with a map of the lines so far. Any device can open the page in the middle of a drawing. During a drawing the board answers 409 to every `POST` except `/pauseDrawing`, `/resumeDrawing` and `/stopDrawing` (which take `id` and answer 409 for another drawing, so an old page cannot stop someone else's drawing), and to every request that reads the SD card (`/lib/`, `/libraryList`, `/placesList`, `/downloadCommands`), because the runner reads the drawing from the SD card. From a terminal: `curl -N $B/events`.
- **Pause and stop:** the Draw step has **Pause**, **Resume** and **Stop**. The runner acts on them between two moves of at most 1 mm. Pause lifts the pen and holds the motors. Resume lowers the pen again if it was down. Stop lifts the pen and goes home. A move that Mural cannot make, such as a point outside the drawing area, also stops the drawing that way.
- **End of a drawing:** Mural goes back to its home position and keeps it. The board sends `done` with `stopped`, `atHome` and, after a move that Mural could not make, `error`. Then it goes back to the drawing step. The next drawing needs no new homing. `GET /getState` has the same values in `lastDrawing`, so a page that missed `done` still shows how the drawing ended.
- **Browser console:** every log line also appears there, as `[mural fw]` or `[mural ui]`.
- **Serial:** 115200 baud, `pio device monitor -e mks_dlc32`. The boot ROM uses the same speed.
- **HTTP:** `curl "$B/debug?since=0"` returns the last 100 lines and the motion snapshot as JSON.

## Firmware

The firmware in `src/` is shared by all variants. The file `mural_variant.h` in this folder tells it what this variant is: the board (`MURAL_BOARD_MKS_DLC32`), the pen mechanism (`PEN_HORN_LIFT`), and the 2 lengths that the printed parts set (`MID_PULLEY_TO_WALL_MM`, `HOMED_STEP_OFFSET_MM`). The `mks_dlc32` target in `platformio.ini` puts this folder on the include path. The main build has the same file in `variants/tmc2209-fluidnc/`.

Every build also builds the web UI and its drawing worker, so install their packages once:

```sh
(cd worker && npm install) && (cd ui && npm install)
```

The build stops if the worker or the UI fails to build. Before that check, a missing `worker/node_modules` produced a web UI without its worker, and every render failed with `Render failed: Event`.

Build and flash with the `mks_dlc32` target:

```sh
pio run -e mks_dlc32 -t upload      # firmware
pio run -e mks_dlc32 -t uploadfs    # web UI
pio run -e mks_dlc32 -t mergebin    # one image for 0x0: .pio/build/mks_dlc32/firmware-merged.bin
```

Flash both `upload` and `uploadfs` after a change to the UI, and reload the page with Cmd+Shift+R. Flashing resets the board, which loses the homing.

After the first USB flash, you can flash over WiFi with the `mks_dlc32_ota` target. Your computer must be on the same network as Mural:

```sh
pio run -e mks_dlc32_ota -t upload      # firmware
pio run -e mks_dlc32_ota -t uploadfs    # web UI
```

Mural accepts an update only while its motors are stopped. If the upload reports "No response from device", wait until Mural stops and try again. Anyone on the network can send an update, because the updates have no password.

To use a changed page with no flash and no restart, serve it from your computer. The dev server sends each request that is not a file of the page to the board:

```sh
(cd worker && npm run build) && (cd ui && MURAL_BOARD=http://mural.local npx vite)
```

Open the address that Vite prints. The board keeps its own page, and it keeps its homing. Without `MURAL_BOARD`, the dev server shows the page with no board (demo).

The partition table (`partitions.csv`) has two app slots for these updates. A board flashed before that table must get one USB flash of `upload` and `uploadfs`. That flash can clear the saved top distance and pulley diameter, so write them down first.

The board uses a CH340 USB bridge (`/dev/cu.usbserial-*`). If USB drops during a flash, the board can be left with half a firmware: it then reboots in a loop (`rst:0x3 (SW_RESET)` on serial) and never joins WiFi. The bootloader survives, so reconnect and flash again. Plug the board directly into the computer, and do not touch the cable while it flashes.

## Printed parts

Print **`output/3mf/mural-dlc32-v2.1.3mf`**. This Bambu Studio project holds every part for this variant on 2 plates for a Bambu Lab P1S (256 x 256 mm bed). Plate 1 has the bottom alone, because it is 178 mm long with the strip for the ball rollers. Plate 2 has all other parts. The project holds:

- cover, bottom, pen (the new pen holder), screen holder, servo clamp, left motor carrier and right motor carrier, each marked "DLC32 V2.1" (this variant)
- PD clamp
- left belt loop, right belt loop, each with an 11.8 mm hole for the thumb screw (this variant, from `belt_loop.scad`)
- PD adapter: only for a PDC004-PD module (this variant). See [PD adapter](#pd-adapter).

All parts print with filament slot 1 (Bambu PETG HF), as upstream. Bambu Studio slices plate 1 in 3 h 15 min with 116 g, and plate 2 in 3 h 44 min with 118 g (2026-11-28). No part needs supports. Every part lies on the same bed face as in the upstream plates, but not the motor carriers: they lie with the top of their plate on the bed, so the belt guides print upward and need no supports. The 3 screw holes of each carrier then have their head recess on the bed side, so each screw-head seat starts with 2 bridge steps of one layer (a slot, then a square, `CARRIER_SCREW_BRIDGE_HALF`). The pocket for the boss of the motor also opens on the bed, so its floor prints as a ceiling with the pulley hole in it. That ceiling starts with 4 bridge steps, each one layer of 0.2 mm high: a slot across the pocket, a step that closes the thin side of the pocket wall, a square, then an octagon, and the round hole starts on the octagon (`PRINT_LAYER`, `BOSS_BRIDGE_HALF`). So every line of these layers is a straight bridge with both ends on plastic. Print the carriers with a layer height of 0.2 mm: with another layer height the steps do not fall on the layers. The pen holder stands on its wall end.

The print settings differ from the upstream plates: 4 walls, 25% gyroid infill and 4 bottom layers (`PRINT_SETTINGS` in `make_3mf.py`).

PLA is not tested. The fits of the pen mechanism are loose on purpose, so the material does not change them. The motor carriers hold warm motors under belt tension, and PLA softens at about 55 to 60 °C, so print the carriers in PETG.

If you use another slicer, print the STLs in `output/stl/` (`cover`, `bottom`, `pen_holder`, `screen_holder`, `servo_clamp`, `left_motor_carrier`, `right_motor_carrier`, `left_belt_guide_in`, `left_belt_guide_out`, `right_belt_guide_in`, `right_belt_guide_out`, `left_belt_loop`, `right_belt_loop`, and `pd_adapter` for a PDC004-PD module) in PETG with the settings above, and take the PD clamp from the upstream plates in `STLs/`. Do not print the upstream `pen`, `screen holder`, `Spur Gear (20 teeth)` and belt loops: the upstream loops do not go over the head of the thumb screw, and the upstream screen holder does not match the M3 heat-set insert bosses.

`make_3mf.py` builds the project with [bambu3mf](https://github.com/gstark/bambu3mf). It takes the new cover, bottom, pen holder, screen holder, servo clamp, motor carriers, belt loops and PD adapter from `output/stl/`, and it takes the PD clamp and bed orientations from the upstream plates, which it only reads. The plate layout is in `LAYOUT` in the script. The Bambu Studio settings are in `bambu_project_settings.config`, and `PRINT_SETTINGS` changes some of them. The parts nest on the plate, so an automatic arrange cannot fit them on one P1S plate. Run the script again after you regenerate the parts:

```sh
uv run variants/mks-dlc32-v2.1/make_3mf.py
```

The STLs in `output/stl/` replace the upstream parts:

- **Bottom.** This is the bottom from upstream's `mks-dlc32` branch (Nik Ivanov, commit e5c6674), stored in this folder as `bottom_base.stl`, the shape that `enclosure.py` starts from. Its bay is 18 mm wider than the main build's, and its 4 standoffs are on the board's 82 x 62 mm hole pattern, with the board turned so its 90 mm side runs across the Mural. Our changes are added to it. The base is 10 mm longer between the board and the servo (`BASE_STRETCH` in `enclosure.py`), so the servo and its cable have room below the motor connectors of the board. Before this change, the servo was 4.8 mm below the plug of the Z motor connector. The pen guide bore is 21.3 mm and its slot is 0.3 mm wider. The old horizontal 1.0 mm servo pilot holes are filled solid so both ear posts act as front ear stops (`EAR_FACE_Z`), the y 3.4 servo bed extends under the full MG90S body, and two vertical M3 heat-set insert bosses (`r = 4.1 mm`, `SERVO_CLAMP_SCREWS`) straddle the servo outside its mounting ears so it slides straight forward into place and is clamped from above by `servo_clamp.stl` (no horizontal self-tapping servo screws). For the [pen mechanism](#pen-mechanism), it has a cone seat at the bottom of the pen guide and a mount wall for the switch beside the servo. Wires under the board were pinched, because the upstream standoffs left only 3 mm under it. So each standoff is now an 8 mm cylinder up to 6 mm above the plate (`BOSS_TOP_Y`). A cable channel 10 mm wide and 2 mm deep runs along the centre line of the board, from 5 mm past its motor edge to the top wall (`CABLE_CHANNEL`). Under the channel, the plate is 1 mm thick.
- **Servo clamp.** Top-down clamp (`output/stl/servo_clamp.stl`) that bolts straight down into the bottom's two vertical servo M3 heat-set insert bosses (accepts M3 × 6, M3 × 8, or M3 × 9 screws). Its bridge presses the MG90S body flat onto the extended y 3.4 cradle bed, two downward side cheeks register the body in X (stopping clear of the servo wire exit), and a forward tab drops behind the right mounting ear (`z = -87.15`) to lock it against the front ear stops. Prints upside-down on its flat top face with no supports.
- **Pen holder.** It replaces the upstream `pen`. The tube is 19.6 mm in the guide and ends in a cone. The key on the servo side has the slot for the horn arm and a ramp for the switch. The pen bore has 2 ribs opposite the clamp bolt, so the bolt centres pens of different diameters. At the wall end, the bore has a lip that narrows it to 14 mm, so the first print layer of the tube is 1.8 mm wide. Without the lip it was 0.4 mm wide, and the slicer left it out: the tube started above the bed and the end came out as loose loops (PLA print, 2026-11-25).
- **Cover.** Upstream has no cover for the `mks-dlc32` bottom yet, so this one is made from the main build's cover. It is 9 mm wider on each side and 1.8 mm shorter at the top. It is 10 mm longer between the board and the servo, at the same plane as the bottom. Its 4 screw tubes stand on the new bottom's corner screws, and the tubes are notched where they would touch the board's edge. The old port window in the left wall is closed, and the wedge above it on the inner face of the wall is cut away. The old place of each lower screw tube is cut out from the end of the tube at y 0, with a radius 0.1 mm larger than the tube. A smaller cut left a skin 0.15 mm thick and thin walls there, and the base stretch made them 10 mm longer. The top wall has a notch at the DC/USB edge of the board, for the barrel plug and a USB cable. The OLED window and its 4 corner alignment studs are shifted 12.0 mm down toward the power connector (`OLED_SHIFT_Z`), leaving ~1.1 mm between the lower OLED boss and the PD pocket rim while keeping the upstream PD pocket and `pd_adapter.stl` unchanged. Both the PD clamp bosses and the 2 new cylindrical OLED bosses (`r = 4.1 mm`) sit 3.0 mm proud of the inner plate (6.0 mm to the outer cover face) and take tapered M3 heat-set insert pockets (`CORNER_INSERT_DEPTH = 4.8 mm`, leaving 1.2 mm of outer wall). The cover is 10 mm taller than upstream (`COVER_RAISE`), because the heatsinks of the TMC2209 drivers did not fit under its plate. The board is 3 mm higher, so the heatsinks have 7 mm more room than before. The PD trigger, its clamp and the OLED move up with the plate. The cover screws are the same length, because the screw head seats at the bottom of each tube. The plate has 12 vent slots of 14 × 2 mm (`VENT_*`): 2 lower inlet groups of 3 slots flanking the PD pocket symmetrically (`x = 16.2` and `73.8`, `z = -11..-1`), and 2 upper outlet groups of 3 slots above each driver heatsink. On the wall, air comes in at the lower slots, rises past the heatsinks and goes out at the upper slots. The slots are only in plain plate, and `add_cover_vents` stops the run if a slot would also cut a rib or a tube. Print the cover with its outer face on the bed, as upstream. The slots then go through the first layers and need no supports.
- **Screen holder.** Replaces the upstream `screen holder` to match the cover's 2 taller, wider-spaced M3 heat-set insert bosses (`OLED_SCREWS`). It has 3.5 mm M3 clearance holes (use M3 × 6 screws), an open centre over the OLED's back-side SMD components, and two 0.43 mm pads that clamp the flat rails of the OLED PCB against the cover. Prints flat on its back face with no supports.
- **Belt loops.** The upstream loops, with a ring 2.0 mm thick, not 1.0 mm, and an 11.8 mm hole for the 11.1 mm head of the thumb screw (`belt_loop.scad`). Only the ring is thicker: the belt slot of the tab keeps its full 6 mm depth.
- **Motor carriers.** The plate is 3 mm thicker than upstream on the motor side, with a pocket for the round boss of the motor and a recess of 1 mm for the head of each motor bolt (`CARRIER_PLATE_EXTRA`, `BOSS_POCKET`, `MOTOR_BOLT_HEAD`). The upstream hole for the bolt of the bearing is filled, because it was half outside the pocket wall. Nothing else is on top of it. The belt guides and the bosses for the 2 idler bearings are under the plate, because the belt now runs there. See [Motors closer to the wall](#motors-closer-to-the-wall).

### Heat-set inserts

The inserts are M3 tapered brass inserts: 5.0 mm at the wide end, 4.2 mm at the narrow end and 4.0 mm long. The upstream hole is 4.2 mm with a 0.6 mm chamfer. A cold insert goes only 0.5 mm into it, rests on a cone and can lean while the iron pushes it in.

All insert holes of this variant are tapered pockets (hole **D4** from a 16-pocket test print). The pocket has the taper of the insert along its 4 mm, 0.2 mm smaller on the diameter, with a 0.3 mm chamfer at the mouth. Most pockets are 5.4 mm deep, so the displaced plastic has room below the insert; the 4 corner pads of the bottom and the 4 bosses of the cover are 4.8 mm deep (`CORNER_INSERT_DEPTH`), leaving 1.2 mm to the outer face and 0.8 mm below the insert; the 2 servo clamp bosses are 7.5 mm deep (`SERVO_INSERT_DEPTH`), leaving 3.5 mm below the insert so M3 × 6, M3 × 8, or M3 × 9 screws all fit without bottoming out. A cold insert goes in about 2 mm and stands upright.

| Part | Inserts | Where |
|---|---|---|
| Bottom | 7 | the posts for the carrier screws |
| Bottom | 4 | the corner pads for the cover screws |
| Bottom | 4 | the standoffs for the board |
| Bottom | 2 | the homing ears, for the thumb screws |
| Bottom | 2 | the vertical servo clamp bosses (use M3 × 6, M3 × 8, or M3 × 9 screws) |
| Motor carriers | 2 each | the bosses for the idler bearings |
| Motor carriers | 4 each | the collars for the 2 channel parts (use M3 × 8 screws: a longer screw reaches the end of the pocket) |
| Cover | 2 | the PD clamp bosses (USB-C power port; use M3 × 8 screws) |
| Cover | 2 | the OLED screen holder bosses (use M3 × 6 screws) |

`enclosure.py` fills each upstream hole of the bottom and cuts the pocket (`insert_holes`), adds the 2 vertical servo clamp bosses (`modify_bottom`), and does the same on the cover's PD clamp and OLED bosses (`modify_cover`). The 2 homing ears are new shapes with their own pockets (`homing_ear`). The 2 corner pads at the top end stand half on the base extension for the ball rollers. Before this change, the extension closed half of each of those 2 holes below 3 mm. The pockets are now cut after the extension, so they have their full depth.

Set each insert **flush** with the face around it. This matters most on the bearing bosses: the inner ring of the bearing must rest on the insert. An insert below the face lets the ring go into the mouth of the pocket, and then the boss can touch the shield of the bearing. Press a hot insert flush with a flat piece of metal.

### Experiments

Test prints, test rigs, simulations and helper scripts are in `experiments/`, apart from the parts of the build. [experiments/README.md](experiments/README.md) lists them with their results. Nothing in `experiments/` is necessary to build the Mural.

## Enclosure generator

`enclosure.py` generates the cover, the pen holder and the motor carriers from the upstream `STLs/Mural v2.step`, so every upstream feature is kept. It sews the `mks-dlc32` bottom mesh into a solid and adds our changes to it. The pen mechanism is in `pen_lift.py`, which `enclosure.py` and the test rig both use. It is based on the DLC32 MAX generator by [michalrobertgora](https://github.com/michalrobertgora/mural/tree/dlc32-max).

```sh
uv run variants/mks-dlc32-v2.1/enclosure.py
```

The first run downloads the board STEP model from [makerbase-mks/MKS-DLC32](https://github.com/makerbase-mks/MKS-DLC32) and parses the 40 MB upstream STEP. Both are cached in `.cache/`. A run takes about 4 minutes. It writes:

- `output/stl/`: the parts to print. `make_3mf.py` puts them into the print project in `output/3mf/`.
- `images/`: the pictures in this guide.
- `check/`: `report.txt` with the PASS/FAIL results for the board bay and for the pen mechanism, and the envelope model used by the check. This folder is not committed.

### Board placement

The board lies flat with its 90 mm side running across the Mural, as on upstream's `mks-dlc32` bottom. The DC/USB/SD edge faces the top wall, and the motor connectors face the motors. When you face the hanging Mural, the ESP32 end is on your left. This is the only placement on that bottom with the DC/USB edge at a wall that is not a mirror image.

The DC jack and the USB port face the top wall, next to the PD trigger. The notch in the top wall is 31 mm wide and 23 mm high. The barrel plug goes into the jack through the notch, and its body stays outside the case.

### Interference check

The check takes the board model and adds the drivers with heatsinks and the plug and cable keep-outs, including the OLED jumpers on J2. Then it tests all of them against the new parts and every upstream component near the bay, including the OLED and its holder. It also checks the belt output channels against the enclosure and the other upstream parts. Each pair must have no overlap and at least 0.5 mm of clearance.

For each pair, the check first cuts the target down to the piece's bounding box, grown by the clearance. If no target material is in that box, the clearance is met. Otherwise it tests overlap and distance on the cut-down target only. This keeps the check fast with the bottom, which is a mesh with about 11,000 faces, and it avoids the false zero gaps that the distance query reports on some small SMD solids in the board model.

### Adjusting

Every dimension is a constant at the top of `enclosure.py`:

- `BOARD_X0` and `BOARD_Z0` set the board position.
- `COVER_WIDEN_*`, `COVER_SHORTEN_*` and `CORNER_SCREWS` make the cover fit the `mks-dlc32` bottom.
- `POWER_USB_OPENING_*` and `TOP_WALL_Z` set the top-wall notch.
- `PD_PCB` holds the size of the PDC004-PD module, and the other `PD_*` values set the PD adapter (`pd_adapter`). The build stops if the adapter overlaps the cover or the PD clamp.
- `BASE_STRETCH_Z` and `BASE_STRETCH` set the plane and the added length of the base. The board bay values above are for the base before the stretch: the build moves the bay up by `BASE_STRETCH` at the end.
- `USED_SOCKETS`, `KEEP_OUTS` and the `HEATSINK` values hold the driver and plug sizes.
- `MOTOR_DROP` sets how far the motors come toward the wall. `BELT_SLOT_W`, `BELT_SLOT_Y`, `TOP_RIM_Z` and `SIDE_WALL_X` set the belt slots in the bottom part, and `HOMING_EAR` finds the upstream homing ears, which `homing_ears` replaces (`HOMING_STOP_XZ`, `HOMING_EAR_*`).

`MOTOR_DROP` moves the motors toward the wall. The belt slots (`BELT_SLOT_*`, `TOP_RIM_Z`, `SIDE_WALL_X`) and the homing ears (`HOMING_EAR_TOP_Y`) follow it. The check tests the lowered motors, shafts and pulleys and both belt strands against the bottom, the cover and the other upstream parts.

The pen mechanism has its own constants at the top of `pen_lift.py`: the horn sizes (`HORN_*`), the travel (`LIFT_*`), the slot (`ROOF_Y`, `SLOT_H`), the cone seat (`SEAT_*`) and the switch (`SW_*`). Its check moves the holder and the horn through 6 positions and tests them against the bottom, the servo, the switch and both motor carriers. `check/report.txt` also lists the pen lift for each servo angle.
