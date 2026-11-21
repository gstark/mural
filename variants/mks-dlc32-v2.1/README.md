# Mural with the MKS DLC32 V2.1 or V2.2

This variant uses the Makerbase **MKS DLC32 V2.1 or V2.2** controller and its **TS24** screen, in place of the TMC2209 Pen/Laser FluidNC controller and the OLED. Everything else follows the main build at [getmural.me](https://getmural.me).

The main build is not changed. Its firmware target (`esp32dev`), its parts in `STLs/` and its BOM still work as before. Pick one setup and use only its parts and firmware.

> **Status:** the enclosure is printed, and the firmware runs on a **V2.2** board with A4988 drivers. The TS24, the SD card, WiFi, the pen servo, both motors and homing work. A full drawing is not tested yet.

## V2.1 and V2.2

The V2.2 has the same connectors, silkscreen and GPIO pins as the V2.1 for everything Mural uses. Makerbase publishes drawings only up to V2.1_003. The positions in this guide and in the enclosure model come from the V2.1 board model.

## What is different

| Main build | This variant |
|---|---|
| TMC2209 Pen/Laser FluidNC controller | MKS DLC32 V2.1 or V2.2 and **2 stepstick drivers** (TMC2209 or A4988) with heatsinks |
| 128x32 SSD1306 OLED | MKS TS24 screen and its 2 EXP ribbon cables |
| `bottom` and `cover` from `STLs/` | `stl/bottom.stl` and `stl/cover.stl` from this folder |
| OLED screen holder | Not used |
| — | 4 M3 heat-set inserts for the board (same as the main build's bosses) |
| — | 3 M3 spacers, 5 mm long, and 3 M3 pan-head screws for the TS24 |
| — | A short DC barrel lead from the PD trigger to the board's DC-007B jack (check the plug size on your board) |

Print all the other parts from the upstream 3MF files in `STLs/`.

## Board setup

Do not plug or unplug drivers or motors while the power is on. A stepstick that is plugged in backwards or one pin off burns out at power-on.

### Drivers

Put the drivers in the **Y** and **Z** sockets. Leave the X socket empty: in the enclosure, it sits under the PD trigger.

Each socket is a black pin row and a green pin row. The driver sits over the capacitor and the red DIP switch. Turn each driver so that:

- its chip and potentiometer face up,
- its **EN** pin goes in the **green** row, at the end nearest the motor connectors,
- its **VMOT** pin goes in the **black** row, at the same end.

The potentiometer then ends up at the DIP switch end.

### Microstepping

The firmware expects **1/8 microstepping**. Set the DIP switches under the Y and Z sockets before you put in the drivers, because the drivers cover them. Switch 1 is MS1, switch 2 is MS2 and switch 3 is MS3. ON connects the pin to +5 V.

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
| Left motor | **Y1-MOTOR** (Y socket) | Y1 and Y2 are in parallel. Use one of them. See [Motor plugs](#motor-plugs). |
| Right motor | **Z-MOTOR** (Z socket) | See [Motor plugs](#motor-plugs). |
| Servo | **Probe** connector (J12): **5** = red, **G** = brown, **S** (IO22) = yellow/orange | One 3-pin JST-XH plug. The order differs from the servo plug, so re-pin it. **Do not use the TTL connector.** Its Vin pin carries the 12/24V input and destroys the servo. |
| TS24 | **EXP1** to EXP1, **EXP2** to EXP2 | Use the ribbon cables that come with the TS24. |
| Power | USB-C PD trigger → barrel lead → **DC jack** | The board's USB port does not power the motors. |
| SD card | on-board slot | FAT32. The firmware offers to format a card that it cannot mount. |

### Motor plugs

The motor connectors are labeled **2B 2A 1A 1B**. Each motor coil must be on one adjacent pair: 2B and 2A for one coil, 1A and 1B for the other. With a coil split across the pairs, the motor buzzes and does not turn.

Wire colors do not tell you the coils. Measure them with the motor unplugged and the multimeter on the 200 Ω range. The two wires of one coil read a few ohms. Wires of different coils read open.

On the pancake motors we used, the coils are **red + green** and **blue + black**. Their cables came in the order red, blue, green, black, which splits both coils. Swap the **blue** and **green** pins in the plug housing, so the order is:

| Pin | 2B | 2A | 1A | 1B |
|---|---|---|---|---|
| Wire | black | blue | green | red |

The motor plugs have no key. Turning a plug around reverses the motor. It does not damage anything. Put red at the same end on both motors (the end nearest the ESP32), then check the direction as in [Testing the motors](#testing-the-motors).

## Testing the motors

The motor controls are in the **Tools** dialog. Open it with the ⚙ gear in the top-right corner of the first screen, the one that asks for the top distance. The gear is only on that screen. If the web UI is already past it, press reset on the board. The firmware always starts on the top distance screen. Do not enter a top distance until the test is done.

Each motor has a slider: **-1** retracts (winds the belt in), **0** stops and **1** extends. The motor keeps turning until you move the slider back to 0. Use the PD supply. The board's USB port does not power the motors.

1. **Rotation.** Without the belts, move each slider to -1 for a second, then back to 0. Each motor must turn smoothly. A buzz or a shake in place means a coil is split across the pairs (see [Motor plugs](#motor-plugs)).
2. **Direction.** With the belts on and a little load on them, move **Left Motor** to -1. The left side must rise. Do the same for the right motor. If a side drops, turn that motor's plug around.
3. **Microstepping.** Use the e-steps calibration in Tools to extend a known length, for example 100 mm, and measure the belt that comes out. About 100 mm means 1/8 is right. About 800 mm means full step: set the DIP switches again. About 50 mm means 1/16: set switch 3 off.
4. **Heat.** After a few minutes, touch each driver chip briefly. Warm is normal. If you cannot keep a finger on it, lower Vref or fit heatsinks.

## Firmware

The firmware is in the main repository. Build it with the `mks_dlc32` target:

```sh
pio run -e mks_dlc32 -t upload      # firmware
pio run -e mks_dlc32 -t uploadfs    # web UI
pio run -e mks_dlc32 -t mergebin    # one image for 0x0: .pio/build/mks_dlc32/firmware-merged.bin
```

Notes about the TS24:

- The TS24 has an ST7789 controller. With the ILI9341 driver, the bottom fifth of the screen shows noise.
- The backlight (`LCD_EN`, GPIO 5) is active low.
- The touch chip select (GPIO 26) must stay high. If it floats, the touch chip drives the shared MISO line.
- The TS24 is mounted upside down (see [Mounting the TS24](#mounting-the-ts24)), so `src/display.cpp` uses `setRotation(3)`.
- Touch is not used.

## Printed parts

Print **`mural-dlc32-v2.1.3mf`**. This Bambu Studio project holds every part for this variant on one plate for a Bambu Lab P1S (256 x 256 mm bed):

- cover - DLC32 V2.1 and bottom - DLC32 V2.1 (this variant)
- left motor carrier - bb, right motor carrier - bb, PD clamp, pen
- left belt loop, right belt loop, pulley spacer, Spur Gear (20 teeth)

All parts print with filament slot 3 (Bambu PLA Matte), about 178 g and about 4 h 50 min. The upstream plates use PETG HF. If you print in PETG, change slot 3 to PETG or move the parts to a PETG slot. Every part lies on the same bed face as in the upstream plates. You do not need the upstream screen holder, because the TS24 replaces the OLED.

If you use another slicer, print `stl/cover.stl` and `stl/bottom.stl`, and take the other parts from the upstream plates in `STLs/`.

`make_3mf.py` builds the project with [bambu3mf](https://github.com/gstark/bambu3mf). It takes the new cover and bottom from `stl/`, and it takes the other parts and their bed orientation from the upstream plates, which it only reads. The plate layout is in `LAYOUT` in the script, and the complete Bambu Studio settings are in `bambu_project_settings.config`. The parts nest on the plate, so an automatic arrange cannot fit them on one P1S plate. Run the script again after you regenerate the parts:

```sh
uv run variants/mks-dlc32-v2.1/make_3mf.py
```

`stl/bottom.stl` and `stl/cover.stl` replace the upstream bottom and cover:

- **Bottom.** The board bay is 22 mm longer. The old controller standoffs are gone, and there are 4 M3 heat-set-insert bosses on the board's 82 x 62 mm hole pattern.
- **Cover.** The cover is 22 mm longer. It has a notch in the side wall at the DC/USB edge of the board. The OLED window is filled, and the cover has a slot for the TS24 ribbon plugs, a hole for the buzzer and 3 screw holes.
- **Printing.** Print the cover with its outer face on the bed, as upstream. All TS24 features go straight through the plate.

### Mounting the TS24

1. Put an M3 pan-head screw through each of the 3 holes from inside the cover.
2. Put a 5 mm M3 spacer on each screw, on the outside of the cover.
3. Push the ribbon plugs into the TS24 headers. Then feed the cables through the slot.
4. Put the TS24 on the spacers **upside down**: screen facing out, with its EXP headers along the **top** edge, over the slot. The buzzer goes into the round hole. Screw it on.

The TS24 hole next to the EXP2 shroud (top left when mounted) is not used. The shroud leaves no room for a spacer there.

The TS24 is upside down because, with the headers at the bottom edge, its ribbon plugs hit the Z motor plug and the servo plug inside the enclosure. The firmware turns the image the right way up.

Covers printed before this change have the TS24 features mirrored, and the screen does not fit them. Print the cover again.

![Cover from outside](check/preview_cover_top.png)

![Board in the bottom](check/preview_top_no_cover.png)

## Enclosure generator

`enclosure.py` generates the bottom and the cover from the upstream `STLs/Mural v2.step`, so every upstream feature is kept. It is based on the DLC32 MAX generator by [michalrobertgora](https://github.com/michalrobertgora/mural/tree/dlc32-max).

```sh
uv run variants/mks-dlc32-v2.1/enclosure.py
```

The first run downloads the board STEP model from [makerbase-mks/MKS-DLC32](https://github.com/makerbase-mks/MKS-DLC32) and parses the 40 MB upstream STEP. Both are cached in `.cache/`. A run takes about 4 minutes. It writes:

- `stl/`: the parts to print.
- `check/`: renders, `report.txt` with the PASS/FAIL result, and the envelope models used by the check. The envelope models are not committed.

### Board placement

The board lies flat with its 90 mm side running up the wall. When you face the hanging Mural, the motor connectors are on your right and the DC/USB/SD edge is on your left. The ESP32 and the EXP headers are at the bottom. This is the only placement with this connector layout that is not a mirror image.

### Interference check

The check takes the board model, adds the drivers with heatsinks and the plug and cable keep-outs, and adds the TS24. Then it tests all of them against the new parts and every upstream component near the bay. Each pair must have no overlap and at least 0.5 mm of clearance.

The distance query sometimes reports a false zero gap on small SMD solids in the board model. When it reports a gap under the clearance, the check also intersects the target with the solid's bounding box, grown by the clearance. If that box contains no target material, the clearance is met.

### Adjusting

Every dimension is a constant at the top of `enclosure.py`:

- `BOARD_X0` and `BOARD_Z0` set the board position.
- `STRETCH_DZ` sets how much longer the bay is.
- `USED_SOCKETS`, `KEEP_OUTS` and the `HEATSINK` values hold the driver and plug sizes.
- The `TS24_*` constants set the screen position, the spacer length and the cut-outs. I scaled the header and buzzer positions from a photo, so they are accurate to about ±2 mm. The buzzer height (10 mm) is an assumption.
- `POWER_USB_OPENING_*` sets the right-wall notch.
