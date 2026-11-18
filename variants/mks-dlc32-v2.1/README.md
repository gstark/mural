# Mural with the MKS DLC32 V2.1

This variant uses the Makerbase **MKS DLC32 V2.1** controller and its **TS24** screen, in place of the TMC2209 Pen/Laser FluidNC controller and the OLED. Everything else follows the main build at [getmural.me](https://getmural.me).

The main build is not changed. Its firmware target (`esp32dev`), its parts in `STLs/` and its BOM still work as before. Pick one setup and use only its parts and firmware.

> **Status:** the firmware compiles and the enclosure passes the interference check. Nobody has run this setup on hardware or printed it yet.

## What is different

| Main build | This variant |
|---|---|
| TMC2209 Pen/Laser FluidNC controller | MKS DLC32 V2.1 and **2 TMC2209 stepstick drivers** with heatsinks |
| 128x32 SSD1306 OLED | MKS TS24 screen and its 2 EXP ribbon cables |
| `bottom` and `cover` from `STLs/` | `stl/bottom.stl` and `stl/cover.stl` from this folder |
| OLED screen holder | Not used |
| — | 4 M3 heat-set inserts for the board (same as the main build's bosses) |
| — | 3 M3 spacers, 5 mm long, and 3 M3 pan-head screws for the TS24 |
| — | A short DC barrel lead from the PD trigger to the board's DC-007B jack (check the plug size on your board) |

Print all the other parts from the upstream 3MF files in `STLs/`.

## Board setup

### Drivers

Put the TMC2209 drivers in the **Y** and **Z** sockets. Leave the X socket empty: in the enclosure, it sits under the PD trigger. Line up each driver's EN pin with the "EN" mark on the board. Do not plug or unplug drivers or motors while the power is on.

### Microstepping

The firmware expects **1/8 microstepping**. For a TMC2209, that means MS1 and MS2 are low. Set all 3 DIP switches under each used socket to off.

### Motor current

The drivers run standalone, so the firmware cannot set the current. Set it with the potentiometer on each driver. Measure the voltage between the potentiometer and GND:

- The main build runs the pancake motors at about 0.7 A RMS.
- On drivers with 0.11 Ω sense resistors, Irms ≈ 0.71 × Vref. So set **Vref ≈ 1.0 V**.

## Wiring

| What | Where on the DLC32 V2.1 | Notes |
|---|---|---|
| Left motor | **Y1-MOTOR** (Y socket) | Y1 and Y2 are in parallel. Use one of them. |
| Right motor | **Z-MOTOR** (Z socket) | |
| Servo signal | **TTL** header (J18), pin **IO32** | Goes through a 3.3 V to 5 V level shifter. |
| Servo GND | TTL header, pin **GND** | |
| Servo +5 V | **5V** pin of the **Probe** header | **Do not use the 12/24V pin of the TTL header.** It carries the input voltage and destroys the servo. |
| TS24 | **EXP1** to EXP1, **EXP2** to EXP2 | Use the ribbon cables that come with the TS24. |
| Power | USB-C PD trigger → barrel lead → **DC jack** | The board's USB port does not power the motors. |
| SD card | on-board slot | FAT32. The firmware offers to format a card that it cannot mount. |

## Firmware

The firmware is in the main repository. Build it with the `mks_dlc32` target:

```sh
pio run -e mks_dlc32 -t upload      # firmware
pio run -e mks_dlc32 -t uploadfs    # web UI
pio run -e mks_dlc32 -t mergebin    # one image for 0x0: .pio/build/mks_dlc32/firmware-merged.bin
```

Notes about the TS24:

- Makerbase does not say which controller chip the TS24 has. The default driver is ILI9341. If the screen stays blank, add `-DTS24_ST7789` to `build_flags` of `[env:mks_dlc32]` in `platformio.ini`.
- At boot, the serial log (9600 baud) shows `TS24 RDDID`. An ST7789 answers `85 85 52`.
- If the text is upside down, change `setRotation(1)` to `setRotation(3)` in `src/display.cpp`.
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
- **Cover.** The cover is 22 mm longer. It has a notch in the right wall for the DC plug and USB. The OLED window is filled, and the cover has a slot for the TS24 ribbon plugs, a hole for the buzzer and 3 screw holes.
- **Printing.** Print the cover with its outer face on the bed, as upstream. All TS24 features go straight through the plate.

### Mounting the TS24

1. Put an M3 pan-head screw through each of the 3 holes from inside the cover.
2. Put a 5 mm M3 spacer on each screw, on the outside of the cover.
3. Push the ribbon plugs into the TS24 headers. Then feed the cables through the slot.
4. Put the TS24 on the spacers, with its headers along the bottom edge. Screw it on.

The bottom-right TS24 hole is not used. The EXP2 shroud leaves no room for a spacer there.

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

The board lies flat with its 90 mm side running up the wall. The motor connectors face the left wall, and the DC/USB/SD edge faces the right wall. The ESP32 and the EXP headers are at the bottom. This is the only placement with the motor connectors on the left that is not a mirror image.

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
