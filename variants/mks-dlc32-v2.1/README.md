# Mural with the MKS DLC32 V2.1 or V2.2

This variant uses the Makerbase **MKS DLC32 V2.1 or V2.2** controller in place of the TMC2209 Pen/Laser FluidNC controller. Everything else follows the main build at [getmural.me](https://getmural.me), including the OLED.

The main build is not changed. Its firmware target (`esp32dev`), its parts in `STLs/` and its BOM still work as before. Pick one setup and use only its parts and firmware.

> **Status:** the enclosure is printed, and the firmware runs on a **V2.2** board with A4988 drivers. The SD card, WiFi, the pen servo, both motors and homing work. A full drawing is not tested yet. The OLED on J2 replaced the MKS TS24 screen on 2026-11-24 and is not tested on the board yet.

## V2.1 and V2.2

The V2.2 has the same connectors, silkscreen and GPIO pins as the V2.1 for everything Mural uses. Makerbase publishes drawings only up to V2.1_003. The positions in this guide and in the enclosure model come from the V2.1 board model.

## What is different

| Main build | This variant |
|---|---|
| TMC2209 Pen/Laser FluidNC controller | MKS DLC32 V2.1 or V2.2 and **2 stepstick drivers** (TMC2209 or A4988) with heatsinks |
| OLED wired to the controller | The same OLED, wired to the board's I2C header **J2** with 4 jumper wires. The OLED end is soldered (see [OLED](#oled)). |
| `bottom`, `cover`, `Spur Gear (20 teeth)` and both motor carriers from `STLs/` (the bottom comes from upstream's `mks-dlc32` branch) | `stl/bottom.stl`, `stl/cover.stl`, `stl/spur_gear.stl`, `stl/left_motor_carrier.stl` and `stl/right_motor_carrier.stl` from this folder |
| PETG HF, upstream print settings | PETG HF with 4 walls, 25% gyroid infill and 4 bottom layers (see [Printed parts](#printed-parts)) |
| — | 4 more M3 heat-set inserts for the board, the same as the main build's (4.2 mm holes in the bottom's standoffs) |
| — | A **5.5 × 2.1 mm male DC barrel pigtail**, center positive, 18–22 AWG (search for "5.5x2.1mm male DC pigtail"), or the plug cut from an old power supply that fits the jack. Its bare leads go into the VCC and GND screw terminals of the PD trigger, and the plug goes into the board's DC-007B jack. A 5.5 × 2.5 mm plug fits loosely on the 2.0 mm pin and makes a bad contact. |

Print all the other parts from the upstream 3MF files in `STLs/`.

## Assembly notes

These points apply to the main guide's steps, and they were easy to get wrong.

- **Motors to carriers (step 14).** The pulley side of the motor goes against the carrier, with the pulley through the large center hole. The label side faces away. The M3 × 25 bolts go in **from the pulley side**, with a washer under each head, and screw into the threaded holes in the motor's front face. The back of the motor has no threads: bolts put in from the label side only bite plastic, the motor floats loose, and the bolt heads strip. If a bolt stops hard while the motor still moves, it bottoms out in the shallow thread: add a washer or use M3 × 22.
- **Homing bolts (step 21).** The 2 M3 × 6 homing bolts are on the Mural, not in the wall. See [Homing](#homing).

## Board setup

Do not plug or unplug drivers or motors while the power is on. A stepstick that is plugged in backwards or one pin off burns out at power-on.

### Drivers

Put the drivers in the **X** and **Z** sockets, as upstream's `mks-dlc32` guide does. Leave the Y socket empty.

Each socket is a black pin row and a green pin row. The driver sits over the capacitor and the red DIP switch. Turn each driver so that:

- its chip and potentiometer face up,
- its **EN** pin goes in the **green** row, at the end nearest the motor connectors,
- its **VMOT** pin goes in the **black** row, at the same end.

The potentiometer then ends up at the DIP switch end.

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
4. Turn the potentiometer a little at a time with a plastic or ceramic screwdriver. Do not let the probe slip onto the chip pins.

The A4988 drivers we used read 0.58 V from the factory (about 0.73 A peak). That is enough to test the motors. Without heatsinks, stay at about 0.6 V. With heatsinks, set 0.80 V.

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
2. Build with `build_flags = -DBOARD_MKS_DLC32 -DPEN_SERVO_PIN=32`.

The board's red laser LED then flickers with the servo signal. That is expected.

### Motor plugs

The motor connectors are labeled **2B 2A 1A 1B**. Each motor coil must be on one adjacent pair: 2B and 2A for one coil, 1A and 1B for the other. With a coil split across the pairs, the motor buzzes and does not turn.

Wire colors do not tell you the coils. Measure them with the motor unplugged and the multimeter on the 200 Ω range. The two wires of one coil read a few ohms. Wires of different coils read open.

On the pancake motors we used, the coils are **red + green** and **blue + black**. Their cables came in the order red, blue, green, black, which splits both coils. Swap the **blue** and **green** pins in the plug housing, so the order is:

| Pin | 2B | 2A | 1A | 1B |
|---|---|---|---|---|
| Wire | black | blue | green | red |

The motor plugs have no key. Turning a plug around reverses the motor. It does not damage anything. The left motor is mounted mirrored, so it must turn the other way from the right motor. The firmware does not invert either channel, so the plug orientation sets the direction. Check each motor as in [Testing the motors](#testing-the-motors), and turn a plug around if its belt moves the wrong way.

## Testing the motors

Use the PD supply for every motor test. The board's USB port does not power the motors.

### In the web UI

The **Tools** dialog has a speed choice (**Slow**, **Medium**, **Fast**: 650, 1200 and 2000 steps/s) and a slider per motor: **-1** retracts (winds the belt in), **0** stops and **1** extends. The motor keeps turning until you move the slider back to 0. Open Tools with the ⚙ gear in the top-right corner of the first screen, the one that asks for the top distance. The gear is only on that screen. If the web UI is already past it, press reset on the board: the firmware always starts on the top distance screen.

### From a terminal

The same moves work over the network, which is handy for repeatable tests. The board accepts them on the top distance screen and on the Retract Belts screen. In other phases it answers 400 and logs `Rejected /command`.

```sh
B=http://192.168.0.156                                   # or http://mural.local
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

The firmware does not invert either channel (`LEFT_DIR_INVERTED` and `RIGHT_DIR_INVERTED` in `src/pins.h`). The left motor is mounted mirrored, so its plug orientation reverses it. If a belt moves the wrong way, turn that plug around with the power off, or change its `*_DIR_INVERTED` value.

### Pen servo

In Tools, **Park Servo** moves the servo to 0°. From a terminal: `curl -X POST -d angle=70 $B/setServo`. If the servo does not move, push its plug fully onto the Probe connector: a Dupont housing on JST-XH pins can sit too high. `/setServo` works only on the top distance and pen calibration screens.

90° is pen up, and a smaller angle moves the pen down. In the rig, 60° lowered the pen holder about 3 to 4 mm. Fit the gear with the servo at 90° and the pen holder at the top of its travel.

## Homing

The firmware learns the belt lengths by pulling each belt loop against a **homing bolt on the Mural**, then letting out the belt for the home position. The position only exists while the board has power and the motors hold the belts. A power cut or a reset loses it, and the firmware starts again at the top distance screen.

Do the homing **next to the wall** where the Mural will draw, with the power cable connected, and keep the power on until the drawing is finished:

1. Enter the **top distance** (between the two wall tacks).
2. On "What are you drawing?", press **Retract and home now**. You can also choose the image first: then the Mural homes after the upload.
3. **Retract Belts:** put the belt loops on the homing bolts. Pick a speed (**Slow** 650, **Medium** 1200 or **Fast** 2000 steps/s, about 13, 24 and 40 mm/s) and run each motor in with its toggle until the loop is close. Then use **In 5 mm** until the motor stalls on the bolt, and **Out 5 mm** if a loop went too far. Do not let a motor stall for long.
4. **Extend to home:** the firmware sets the origin and lets out both belts to the home position (about 400 mm at a 300 mm top distance).
5. Hang the belt loops on the wall tacks. Do not pull belt through the pulleys while you do this.
6. Choose and upload the image. A homed Mural goes straight to **pen calibration**.

## Debugging

The firmware logs what it does: every UI request with its parameters and phase, phase changes, every move with its targets and speeds, the end position of every move, homing, uploads and drawing progress. While a drawing runs, the per-move lines are off, so the log cannot slow the stepping.

- **Web UI:** the **Debug** button (bottom right, on every screen) opens a drawer with the board's phase, uptime and free memory, a live table of both motors (position, target, speed), and the log. Board lines are `fw`, the UI's own API calls are `ui`. It turns red when the board stops answering.
- **Browser console:** every log line also appears there, as `[mural fw]` or `[mural ui]`.
- **Serial:** 115200 baud, `pio device monitor -e mks_dlc32`. The boot ROM uses the same speed.
- **HTTP:** `curl "$B/debug?since=0"` returns the last 100 lines and the motion snapshot as JSON.

The web server stops while a drawing runs. During a drawing, only serial shows the log.

## Firmware

The firmware is in the main repository. Every build also builds the web UI and its drawing worker, so install their packages once:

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

The partition table (`partitions.csv`) has two app slots for these updates. A board flashed before that table must get one USB flash of `upload` and `uploadfs`. That flash can clear the saved top distance and pulley diameter, so write them down first.

The board uses a CH340 USB bridge (`/dev/cu.usbserial-*`). If USB drops during a flash, the board can be left with half a firmware: it then reboots in a loop (`rst:0x3 (SW_RESET)` on serial) and never joins WiFi. The bootloader survives, so reconnect and flash again. Plug the board directly into the computer, and do not touch the cable while it flashes.

## Printed parts

Print **`mural-dlc32-v2.1.3mf`**. This Bambu Studio project holds every part for this variant on one plate for a Bambu Lab P1S (256 x 256 mm bed):

- cover, bottom, Spur Gear (20 teeth), left motor carrier and right motor carrier, each marked "DLC32 V2.1" (this variant)
- PD clamp, pen, screen holder
- left belt loop, right belt loop, pulley spacer

All parts print with filament slot 1 (Bambu PETG HF), as upstream: about 206 g and about 5 h 53 min. Every part lies on the same bed face as in the upstream plates.

The print settings differ from the upstream plates: 4 walls, 25% gyroid infill and 4 bottom layers (`PRINT_SETTINGS` in `make_3mf.py`). The pen guide bore, the gear bore and the servo pilot holes were tested with exactly this material and these settings (see [Pen-lift test rig](#pen-lift-test-rig)). Do not print in PLA: PLA prints holes about 0.2 mm larger than PETG, so the gear can slip on the servo.

If you use another slicer, print the 5 STLs in `stl/` (`cover`, `bottom`, `spur_gear`, `left_motor_carrier`, `right_motor_carrier`) in PETG with the settings above, and take the other parts from the upstream plates in `STLs/`.

`make_3mf.py` builds the project with [bambu3mf](https://github.com/gstark/bambu3mf). It takes the new cover, bottom, spur gear and motor carriers from `stl/`, and it takes the other parts and their bed orientation from the upstream plates, which it only reads. The plate layout is in `LAYOUT` in the script. The Bambu Studio settings are in `bambu_project_settings.config`, and `PRINT_SETTINGS` changes some of them. The parts nest on the plate, so an automatic arrange cannot fit them on one P1S plate. Run the script again after you regenerate the parts:

```sh
uv run variants/mks-dlc32-v2.1/make_3mf.py
```

The STLs in `stl/` replace the upstream parts:

- **Bottom.** This is the bottom from upstream's `mks-dlc32` branch (Nik Ivanov, commit e5c6674), stored in `upstream/bottom_mks-dlc32.stl`. Its bay is 18 mm wider than the main build's, and its 4 standoffs are on the board's 82 x 62 mm hole pattern, with the board turned so its 90 mm side runs across the Mural. Two of our changes are added to it. The pen guide bore is 21.3 mm and its slot is 0.3 mm wider, so the pen holder slides freely. The servo pilot holes are 1.6 mm with a lead-in, and the left one is 3.75 mm deep (see [Pen-lift test rig](#pen-lift-test-rig)).
- **Spur gear.** The spline bore is 4.85 mm, so the servo spline cuts its own teeth into it and the gear does not slip. Push it onto the spline with your thumb, then put in the horn screw.
- **Cover.** Upstream has no cover for the `mks-dlc32` bottom yet, so this one is made from the main build's cover. It is 9 mm wider on each side and 1.8 mm shorter at the top. Its 4 screw tubes stand on the new bottom's corner screws, and the tubes are notched where they would touch the board's edge. The old port window in the left wall is closed. The top wall has a notch at the DC/USB edge of the board, for the barrel plug and a USB cable. The OLED window and the screen holder bosses are as upstream. Print the cover with its outer face on the bed, as upstream.
- **Motor carriers.** The belt comes in through a closed tunnel, wraps the pulley, and leaves along one wall only, so it can walk off the pulley. Each carrier has a second wall and a cap on the output side, from below the pulley to the edge of the plate. The output channel has the same 3.1 mm gap and the same cap height as the input tunnel (`OUTPUT_CHANNEL` in `enclosure.py`).

![Cover from outside](check/preview_cover_top.png)

![Board in the bottom](check/preview_top_no_cover.png)

![Top end with the DC/USB notch](check/preview_top_end.png)

### Experiments

Test prints live in `experiments/`, one folder per test, apart from the parts of the build. Each folder holds its script, its STLs, its 3MF and its render. The scripts import `enclosure.py` and `make_3mf.py` from this folder, so a test part uses the same geometry and print settings as the build.

- `experiments/servo_rig/`: the pen-lift test rig (below).
- `experiments/pen_holder_test/`: 9 pen holders with different tube diameters (D/E/F) and rack offsets (1/2/3), to find the fit in the pen guide. Each is engraved with its label.
- `experiments/belt_loop_test/`: a belt loop test array for M3 thumb screws (OpenSCAD).

### Pen-lift test rig

`experiments/servo_rig/servo_rig.3mf` (`servo_rig.stl` in the same folder) is the corner of the bottom part that holds the servo and the pen guide, 72 × 69 × 36 mm: 39 g and about 1 h 21 min. Print it to test the servo mounting, the gear mesh and the pen holder without printing the whole bottom. It is cut from `stl/bottom.stl`, with the same material and print settings, so a fix that works on the rig works on the case. Fit the servo, `stl/spur_gear.stl` and the pen holder.

The rig tests of 2026-11-22 and 2026-11-23 (PETG HF on a P1S, an MG90S servo) set these values. All three are now in `enclosure.py` and in the full build.

- **Pen guide bore: 21.3 mm** (`PEN_GUIDE_GROW`). Upstream leaves 0.1 mm per side between the guide bore (21.0 mm) and the pen holder (20.8 mm). That is too little for a printer that prints holes small. Measured on our prints, both holders were 20.61 mm. The bore was 20.83 mm in PLA, where the holder slid, and 20.61 mm in PETG, where it stuck. With a 21.3 mm bore and a slot 0.3 mm wider, the PETG holder slides freely and drops under its own weight. You do not need to print the holder again.
- **Servo pilot holes: 1.6 mm** (`SERVO_POSTS`). Upstream, the servo screws go into 1.0 mm pilot holes that run parallel to the print layers, so a 2 mm self-tapping screw wedges the layers apart and splits the post. The left hole also ends about 0.6 mm from the pen guide bore. Both holes are now 1.6 mm with a 0.3 mm lead-in chamfer. The left hole is 3.75 mm deep, which keeps at least 2 mm of plastic to the bore. Use a 2 mm self-tapping screw no longer than the servo ear plus 3.75 mm.
- **Gear spline bore: 4.85 mm** (`GEAR_BORE_D`). The upstream gear has a round 4.9 mm bore and is held only by the horn screw. It slipped on the spline even with the screw in. The MG90S spline measured 4.75 mm across the teeth, and PETG bores print about 0.35 mm under the design size. Test gears with 4.5, 4.6 and 4.7 mm bores printed at 4.19 to 4.34 mm and were too tight to push on by hand. At 4.95 and 5.05 mm the gear slipped. At 4.85 mm the gear went on with thumb pressure, and the pen holder followed every 90° → 60° → 90° command.

If you make another set of test parts, mark them so that they are easy to tell apart. The 1.4 mm dots on the bed face of the test gears were too small to see against the infill.

To build the rig again after a change, run `uv run variants/mks-dlc32-v2.1/experiments/servo_rig/servo_rig.py`, then `uv run variants/mks-dlc32-v2.1/experiments/servo_rig/make_rig_3mf.py`.

![Servo rig with the servo, gear and pen parts](experiments/servo_rig/servo_rig_iso.png)

## Enclosure generator

`enclosure.py` generates the cover, the spur gear and the motor carriers from the upstream `STLs/Mural v2.step`, so every upstream feature is kept. It sews the `mks-dlc32` bottom mesh into a solid and adds our changes to it. It is based on the DLC32 MAX generator by [michalrobertgora](https://github.com/michalrobertgora/mural/tree/dlc32-max).

```sh
uv run variants/mks-dlc32-v2.1/enclosure.py
```

The first run downloads the board STEP model from [makerbase-mks/MKS-DLC32](https://github.com/makerbase-mks/MKS-DLC32) and parses the 40 MB upstream STEP. Both are cached in `.cache/`. A run takes about 4 minutes. It writes:

- `stl/`: the parts to print.
- `check/`: renders, `report.txt` with the PASS/FAIL result, and the envelope models used by the check. The envelope models are not committed.

### Board placement

The board lies flat with its 90 mm side running across the Mural, as on upstream's `mks-dlc32` bottom. The DC/USB/SD edge faces the top wall, and the motor connectors face the motors. When you face the hanging Mural, the ESP32 end is on your left. This is the only placement on that bottom with the DC/USB edge at a wall that is not a mirror image.

The DC jack and the USB port face the top wall, next to the PD trigger. The notch in the top wall is 31 mm wide and 20 mm high. The barrel plug goes into the jack through the notch, and its body stays outside the case.

### Interference check

The check takes the board model and adds the drivers with heatsinks and the plug and cable keep-outs, including the OLED jumpers on J2. Then it tests all of them against the new parts and every upstream component near the bay, including the OLED and its holder. It also checks the belt output channels against the enclosure and the other upstream parts. Each pair must have no overlap and at least 0.5 mm of clearance.

For each pair, the check first cuts the target down to the piece's bounding box, grown by the clearance. If no target material is in that box, the clearance is met. Otherwise it tests overlap and distance on the cut-down target only. This keeps the check fast with the bottom, which is a mesh with about 11,000 faces, and it avoids the false zero gaps that the distance query reports on some small SMD solids in the board model.

### Adjusting

Every dimension is a constant at the top of `enclosure.py`:

- `BOARD_X0` and `BOARD_Z0` set the board position.
- `COVER_WIDEN_*`, `COVER_SHORTEN_*` and `CORNER_SCREWS` make the cover fit the `mks-dlc32` bottom.
- `POWER_USB_OPENING_*` and `TOP_WALL_Z` set the top-wall notch.
- `USED_SOCKETS`, `KEEP_OUTS` and the `HEATSINK` values hold the driver and plug sizes.
- `OUTPUT_CHANNEL`, `CHANNEL_WALL_Y` and `CHANNEL_CAP_Y` set the belt output channel on the motor carriers.
