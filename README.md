# [getmural.me](https://getmural.me)

Please find the main documentation on https://getmural.me. 

Discord: https://discord.gg/J3ZautHMTw

## Controller variants

The main build uses the TMC2209 Pen/Laser FluidNC controller, with the parts in `STLs/` and the BOM in `BOM.md`. If you cannot get that board, the [MKS DLC32 V2.1 variant](variants/mks-dlc32-v2.1/README.md) uses a Makerbase MKS DLC32 V2.1 instead. That variant has its own printed bottom and cover, and its own firmware build target.

The firmware in `src/` is shared by all variants. Each variant has a folder in `variants/` with a header `mural_variant.h`, which selects the board and sets the values that its printed parts change. `variants/tmc2209-fluidnc/` is the main build (`pio run -e esp32dev`), and `variants/mks-dlc32-v2.1/` is the MKS DLC32 V2.1 variant (`pio run -e mks_dlc32`).

# Additional Information

## Positioning of the Drawing on the Wall

Here's how the image is prepared and drawn:

- The user defines the pin distance as part of the setup in the UI. For example 1 meter (or 1000mm). (This is d_pins in the image below.)
- The top margin is 25% of that distance, so the top of the image will be 250mm below the line between the two pins.
- Each side also has a 20% margin, so you'll get total of 60% of the horizontal distance, or 600mm.
- Now that we have the max width (600mm). The SVG is resized so its width is 600 and the height gets resized proportionally.
- Then a processing step is performed on the SVG to figure out what to actually draw, with each SVG unit being treated as millimeter.
- Finally it's converted into a simple format for Mural to draw, containing mostly its coordinate movement commands and pen up/down. This file is then uploaded to the microcontroller and executed line by line.

![image_positioning](/images/doc/muralbot_image_positioning.svg)

## Mural's Kinematic Model

Please find the kinematic model [here](KinematicModel.md).
