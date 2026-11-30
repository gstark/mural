# Hang simulation: why the Mural tilts on the wall, and the fix

This folder holds a physics model of the Mural on the wall, its results, and the analysis that led to the change [Motors closer to the wall](../../README.md#motors-closer-to-the-wall).

## Summary

- The first print hung with its top edge on the wall and its bottom edge 8 mm (left) and 11 mm (right) away.
- The weight is not the cause. The center of mass is on the belt line.
- The belt is the cause. A timing belt does not bend over its edge. It left the pulley 41 mm from the wall and reached the hook at the wall, so it ran at an angle to the wall and turned the Mural.
- With the belt 25 to 28 mm from the wall, the model hangs flat. The design now has 28 mm.
- With the motors right on the bottom plate (belt at 9 mm), the top edge falls away. Closer is not always better.
- The model is not checked on the wall with the new parts yet.

## The test that started this

| Item | Value |
|---|---|
| Date | 2026-11-23 |
| Distance between the wall hooks | 1219 mm |
| Position | Left motor below the left hook, about 400 mm down |
| Belt loops at the hooks | Against the wall |
| Pen | None |
| Result | Top edge on the wall. Bottom edge 8 mm from the wall on the left and 11 mm on the right. |

## The model

`hang_sim.py` uses [MuJoCo](https://mujoco.org), a rigid body physics engine.

- **Bot.** One rigid body. The body hangs below the pulleys: the top edge is 29 mm above the pulley axis and the bottom edge is 125 mm below it. The pen is at the height of the pulleys.
- **Wall.** A contact surface with friction 0.3.
- **Belts.** Each belt is a chain of 20 to 60 rigid links from its pulley to its hook. A link joint is soft for bending over the flat side and for twist. It has a stiffness for bending over the edge.
- **Ends of a belt.** At the pulley, the belt can turn around the pulley axis only. At the hook, it turns freely.
- **Motors.** They hold, so each belt has a fixed length.
- **Run.** The hooks start at the same distance from the wall as the pulleys, and move to the wall in 3 seconds. Then the model settles for 6 seconds or more.

World axes: X along the wall, Y out of the wall, Z up. In the STEP frame of `enclosure.py`, +z is down the wall.

### Inputs

| Input | Value | Source |
|---|---|---|
| Bot without belts, cable, pen and servo | 485 g | Kitchen scale |
| Top-less PLA build (2026-11-29): motors, board, servo and pen carrier, without belts, cable and pen | 550 g | The user |
| Pen | about 10 g | The user |
| One motor unit: motor, carrier, pulley, cable | 147 g | Kitchen scale |
| Belt at the pulley, distance from the wall | 41 mm | Ruler, on the first print |
| Hooks | At the wall, 1219 mm apart | The user |
| Center of mass, distance from the wall | 39 to 42 mm | The 2 weights and the part positions in the CAD model (`mass_model.py`) |
| Center of mass, below the pulley axis | 21 mm | The same |
| Slack loop of the belt on the pulleys | 20 g | Estimate |
| Belt edge stiffness | 0.03 to 0.10 N·m² | Estimate, see below |

### Belt edge stiffness

The belt is a Zeelo GT2 belt, 6 mm wide, rubber with fiberglass cords. No data sheet gives its stiffness. Three sources bound the stretch stiffness. The edge stiffness follows from it as stretch stiffness × width² / 12.

| Source | Stretch stiffness | Edge stiffness |
|---|---|---|
| Generic GT2 data sheet (Handson Technology): breaking strength 56 kg, and glass cords break at 3 to 4.5% strain | 12 to 18 kN | 0.03 to 0.05 N·m² |
| The firmware constant `belt_elongation_coefficient`, 5e-5 per N | 20 kN | 0.04 to 0.06 N·m² |
| Gates table for a 2 mm pitch belt, scaled to 6 mm | 24 kN | 0.05 to 0.07 N·m² |

All 3 are inside the simulated range. They point to its lower half.

## Result 1: the belt is the cause

Case list `center_of_mass.txt`. The bot is midway between the hooks, 400 mm down, with the belt at 41 mm.

![Gap at the bottom edge by center of mass](gap_by_center_of_mass.png)

| Belt model | Gap at the bottom edge, center of mass at 39 / 40 / 41 / 42 mm |
|---|---|
| String, no edge stiffness | 6.9 / 1.6 / 0 / 0 mm |
| Edge stiffness 0.03 N·m² | 12.2 / 10.3 / 8.3 / 6.4 mm |
| Edge stiffness 0.10 N·m² | 12.3 / 11.0 / 9.8 / 8.6 mm |

- With the belt as a string and the center of mass at 41 mm, the bot hangs flat.
- With a belt that is stiff over its edge, the model gives a gap of 6 to 12 mm for the measured center of mass. The measurement was 8 and 11 mm.

For the position of the test (case list `user_position.txt`), the model gives 7.1 mm on the left and 9.8 mm on the right for an edge stiffness of 0.03. In that position, the model also rolls about 50° in the plane of the wall, because the right belt cannot carry half of the weight there. The real belt lengths of the test are not known, so this roll is not validated.

Three other causes are ruled out in the model: a hanging cable of 60 g or 120 g does not tilt the bot, and wall friction of 0.3 to 1.0 does not hold a bot that starts tilted by 4° or 8°.

## Result 2: where the pulleys must be

Case list `pulley_distance.txt`. The motors are 59% of the weight, so the center of mass moves 0.59 mm for each mm that the pulleys move.

![Gap at the pen by pulley distance](pen_gap_by_pulley_distance.png)

| Belt at the pulley | 400 mm below the hooks | 1000 mm below the hooks |
|---|---|---|
| 41 mm (first print) | Bottom edge 8.3 to 9.8 mm off, pen 1.6 to 1.9 mm | Bottom edge 4.0 to 4.9 mm off, pen 0.8 to 0.9 mm |
| 31 mm | Flat to 3.2 mm at the bottom edge | Flat to 0.7 mm |
| 28 mm | Flat to 0.7 mm at the bottom edge, pen 0 to 0.1 mm | Flat |
| 25 mm | Flat | Flat to 0.7 mm at the top edge, pen 0 to 0.6 mm |
| 20 mm | Flat | Top edge 1.1 to 3.6 mm off, pen 0.9 to 2.9 mm |
| 9 mm (motors on the bottom plate) | Top edge 4.9 to 9.1 mm off, pen 4.0 to 7.3 mm | Top edge 5.6 to 9.9 mm off, pen 4.5 to 8.0 mm |

Each range is for the edge stiffness 0.03 and 0.10.

- Too far from the wall, the belt turns the bottom away.
- Too close to the wall, the belt holds the bot closer to the wall than its weight is, and the top falls away. The body cannot follow the motors to the wall, because the board and the cover have their own thickness.
- The range 25 to 28 mm is flat, or within 0.7 mm, in all 4 cases.

Other fixes were tested in `fixes.txt`, with the belt at 41 mm:

| Change | Gap at the bottom edge |
|---|---|
| None | 8.3 to 9.8 mm |
| Spacer at the hooks, belt 20 mm from the wall there | 3.1 to 4.7 mm |
| Spacer at the hooks, belt 41 mm from the wall there | 0 mm, but no force holds the bot on the wall |
| Trim weight that moves the center of mass to 44 mm | 2.1 to 6.6 mm |
| Trim weight that moves it to 47 mm | 0 to 4.0 mm |
| Trim weight that moves it to 50 mm | 0 mm |

## The design change

The belt is now at 28 mm. The motors, with their pulleys, are 13 mm closer to the wall. One more mm puts the belt 0.5 mm above the pen switch.

![Side view through the right motor, before and now](side_view_before_after.png)

The carrier plates did not move, because the pen mechanism is under the right one. The motor posts are 6 mm tall, not 19 mm, and the belt runs under the carrier plate through slots in the bottom part. The variant README has the details.

## Result 3: the design as built

Case list `design_28mm.txt`. Only the motors, the pulleys and the bolts moved, 250 g of 498 g. So the center of mass moved 6.5 mm, to 34.5 mm, with limits of 32.5 and 35.5 mm.

| Case | Result |
|---|---|
| Center of mass 34.5 mm, midway between the hooks, 400, 700 and 1000 mm down, edge stiffness 0.03, 0.06 and 0.10 | Flat in all 9 cases |
| The same, 300 mm from the left hook | Flat in all 9 cases |
| Center of mass 32.5 mm, edge stiffness 0.10, 400 mm down | Bottom edge 1.7 mm off, pen 0.3 mm |
| Center of mass 35.5 mm, edge stiffness 0.03, 1000 mm down | Top edge 0.9 mm off, pen 0.7 mm |
| The 6 other cases at the limits | Flat |

## Result 4: the whole drawing area

Case list `drawing_area.txt`. The firmware keeps a margin of 20% at each side and 25% at the top. For hooks 1219 mm apart, the drawing area starts 244 mm from each hook and 305 mm below the hooks. The grid has 7 columns and 6 rows, down to 1305 mm. The left half is simulated, and the right half is its mirror.

![Maps over the drawing area](drawing_area.png)

| | Before, belt at 41 mm | Now, belt at 28 mm |
|---|---|---|
| Gap at the pen | 0.6 to 2.2 mm in every cell. Largest at the top. | 0 in every cell for an edge stiffness of 0.06 and 0.10. For 0.03: 0 down to 905 mm, up to 0.4 mm at 1105 mm and up to 1.0 mm at 1305 mm. |
| Largest gap at an edge | 3.4 to 11.5 mm | 0 to 1.2 mm |
| Force on the wall at the top of the area | 0.76 to 0.82 N | 0.49 to 0.58 N |
| Force on the wall at the bottom of the area | 0.16 N | 0.11 to 0.12 N |

- The new design lies flat over the drawing area, except for a soft belt far down the wall, where the top edge lifts by about 1 mm.
- The force that holds the bot on the wall is about 30% lower than before. It is small in both designs at the bottom of the area. That force must also carry the push of the pen.

## Limits

- **Belt stiffness.** It is an estimate. A direct test: clamp 200 mm of belt on its edge as a beam, hang a small weight on the end, and measure the sag.
- **Belt ends.** The model holds the belt square on the pulley and lets it turn freely at the hook. A real pulley and a real hook are between free and fixed.
- **Roll.** Away from the middle, the model rolls in the plane of the wall by 19° to 27° at 300 mm from a hook. The firmware has its own tilt model. This is not compared with the real bot.
- **Pen.** The model has no pen force. A pen that pushes on the wall takes a part of the force in the last table.
- **Wall test.** The new parts are not printed. The test on the wall is the proof: measure the gap at the bottom edge and at the top edge at 2 heights.

## Files

```mermaid
flowchart LR
    A[cases/*.txt] --> B[hang_sim.py]
    B --> C[results/*.txt]
    C --> D[plots.py]
    D --> E[charts *.png]
    F[enclosure.py] --> G[mass_model.py]
    G --> H[center of mass input]
    H --> A
```

| File | Purpose |
|---|---|
| `hang_sim.py` | The model. Its header lists the parameters. |
| `cases/center_of_mass.txt` | Result 1: center of mass from 34 to 42 mm, for 3 belt models, at 2 positions |
| `cases/user_position.txt` | The position of the first test, with and without hook spacers |
| `cases/fixes.txt` | Hook spacers, trim weights and pulley positions |
| `cases/pulley_distance.txt` | Result 2: belt from 9 to 41 mm |
| `cases/design_28mm.txt` | Result 3: the design as built, with the limits of the center of mass |
| `cases/drawing_area.txt` | Result 4: the grid over the drawing area |
| `results/` | One table for each case list |
| `plots.py` | The charts |
| `mass_model.py` | The volume and the center of each printed part |

## Run it

```sh
cd variants/mks-dlc32-v2.1/experiments/hang_sim
uv run hang_sim.py cases/drawing_area.txt     # one case list, about 10 minutes on 10 cores
uv run hang_sim.py test pulley_y=0.028 com_y=0.0345 drop=0.7     # one case
uv run plots.py                               # the charts
```

Parameters are in SI units: metres and kilograms. A result table has the gap at each corner of the bottom plate and at the pen in mm, the pitch and the roll in degrees, and the force on the wall at the top and the bottom half of the plate in N.
