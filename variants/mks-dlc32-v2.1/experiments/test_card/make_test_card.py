# /// script
# requires-python = ">=3.10"
# dependencies = ["matplotlib", "numpy"]
# ///
"""Test card for the first drawings of a Mural: one SVG that shows how clean the bot draws.

    uv run variants/mks-dlc32-v2.1/experiments/test_card/make_test_card.py [hook distance in mm]

Out: test_card.svg and test_card.png (a preview), beside this script.

The web UI makes every SVG as wide as the drawing area, which is 60% of the hook distance. The SVG
here has that width, so 1 unit is 1 mm on the wall and the rulers on the card are true. For another
hook distance, build the file again with that distance.

The file is made for the SVG pipeline of the UI (worker/src/toCommands.ts):
  * Only lines are drawn. There is no text and no fill: the numbers are strokes.
  * The worker flattens curves with a tolerance of 0.5 mm. So each curve here is a polyline with
    points at most 0.05 mm from the true curve, and the worker has nothing to flatten.
  * The worker rounds to 0.1 mm and puts the paths in its own order.
"""
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SAFE_FRACTION = 0.6            # the drawing area is this part of the hook distance (firmware: 20% margin each side)
CARD_W, CARD_H = 240.0, 180.0
MARGIN = 10.0                  # card to the top of the drawing area
CURVE_ERROR = 0.05

paths = []                     # (points, closed, group)


def add(points, closed=False, group=""):
    paths.append(([(round(x, 1), round(y, 1)) for x, y in points], closed, group))


def line(x0, y0, x1, y1, group=""):
    add([(x0, y0), (x1, y1)], group=group)


def arc(cx, cy, r, a0=0.0, a1=360.0):
    n = max(8, math.ceil(math.radians(abs(a1 - a0)) / (2 * math.acos(1 - CURVE_ERROR / r))))
    return [(cx + r * math.cos(math.radians(a0 + (a1 - a0) * i / n)), cy + r * math.sin(math.radians(a0 + (a1 - a0) * i / n)))
            for i in range(n + 1)]


def circle(cx, cy, r, group=""):
    add(arc(cx, cy, r)[:-1], closed=True, group=group)


# Digits as strokes on a 7-segment cell, 0.55 wide and 1 high. Each digit is one or 2 polylines.
A, B, C, D, E, F = (0, 0), (0.55, 0), (0.55, 0.5), (0.55, 1), (0, 1), (0, 0.5)
DIGITS = {"0": [[A, B, D, E, A]], "1": [[B, D]], "2": [[A, B, C, F, E, D]], "3": [[A, B, D, E], [F, C]], "4": [[A, F, C], [B, D]],
          "5": [[B, A, F, C, D, E]], "6": [[B, A, E, D, C, F]], "7": [[A, B, D]], "8": [[A, B, D, E, A], [F, C]], "9": [[C, F, A, B, D, E]]}


def number(text, x, y, h, group="numbers"):
    """Digits of height h with the top left corner at x, y."""
    for i, ch in enumerate(text):
        for stroke in DIGITS[ch]:
            add([(x + i * h * 0.85 + px * h, y + py * h) for px, py in stroke], group=group)


def card():
    # 1. frame: straight lines, square corners, and the size of the card (240 x 180, for a tape measure)
    add([(0, 0), (CARD_W, 0), (CARD_W, CARD_H), (0, CARD_H)], closed=True, group="frame")

    # 2. rulers: 200 mm across and 150 mm down, a tick each 10 mm
    for i in range(21):
        line(20 + 10 * i, 14, 20 + 10 * i, 14 - (6 if i % 5 == 0 else 3), "rulers")
    line(20, 14, 220, 14, "rulers")
    for i, t in enumerate(("0", "50", "100", "150", "200")):
        number(t, 21.5 + 50 * i, 3, 4)
    for i in range(16):
        line(14, 22 + 10 * i, 14 - (6 if i % 5 == 0 else 3), 22 + 10 * i, "rulers")
    line(14, 22, 14, 172, "rulers")

    # 3. square 100 with its diagonals and circles: the large circle must touch all 4 sides
    add([(24, 26), (124, 26), (124, 126), (24, 126)], closed=True, group="square and circles")
    line(24, 26, 124, 126, "square and circles")
    line(124, 26, 24, 126, "square and circles")
    for d in (100, 80, 60, 40, 20, 10, 5):
        circle(74, 76, d / 2, "square and circles")

    # 4. star: 8 lines through one point
    for i in range(8):
        a = math.radians(22.5 * i)
        line(155 - 19 * math.cos(a), 46 - 19 * math.sin(a), 155 + 19 * math.cos(a), 46 + 19 * math.sin(a), "star")

    # 5. square spiral, 3 mm between the turns: corners and parallel lines in one stroke
    pts, x0, y0, x1, y1 = [], 186.0, 28.0, 224.0, 66.0
    pts.append((x0, y0))
    while x1 - x0 > 3 and y1 - y0 > 3:
        pts += [(x1, y0), (x1, y1), (x0, y1), (x0, y0 + 3)]
        x0, y0, x1, y1 = x0 + 3, y0 + 3, x1 - 3, y1 - 3
        pts.append((x0, y0))
    add(pts, group="spiral")

    # 6. dashes: pen down and pen up. Rows with dashes of 20, 10, 5, 2 and 1 mm, and a row of dots
    y = 76.0
    for dash in (20.0, 10.0, 5.0, 2.0, 1.0, 0.3):
        gap = 3.0 if dash < 1 else dash
        x = 134.0
        while x + dash <= 226.0 + 1e-6:
            line(x, y, x + dash, y, "dashes")
            x += dash + gap
        y += 4.0

    # 7. backlash: one stroke goes left to right, then right to left, and each row has a tooth in
    #    the middle. The teeth must stand in one straight column. The same with rows up and down.
    pts = []
    for i in range(8):
        yy, xs = 104.0 + 3 * i, (134.0, 153.0, 153.0, 157.0, 157.0, 176.0)
        row = [(xs[0], yy), (xs[1], yy), (xs[2], yy - 1.5), (xs[3], yy - 1.5), (xs[4], yy), (xs[5], yy)]
        pts += row if i % 2 == 0 else row[::-1]
    add(pts, group="backlash")
    pts = []
    for i in range(14):
        xx, ys = 184.0 + 3 * i, (102.0, 112.0, 112.0, 116.0, 116.0, 126.0)
        col = [(xx, ys[0]), (xx, ys[1]), (xx + 1.5, ys[2]), (xx + 1.5, ys[3]), (xx, ys[4]), (xx, ys[5])]
        pts += col if i % 2 == 0 else col[::-1]
    add(pts, group="backlash")

    # 8. wave: a smooth curve, 5 mm up and down
    add([(24 + 0.25 * i, 142 + 5 * math.sin(2 * math.pi * 0.25 * i / 25)) for i in range(401)], group="wave")

    # 9. numbers of 8, 5 and 3 mm: small detail
    number("0123456789", 24, 152, 8)
    number("0123456789", 24, 164, 5)
    number("0123456789", 74, 165, 3)

    # 10. hatch: lines 1.5 mm apart at 45 degrees, in a 30 x 30 square
    add([(134, 136), (164, 136), (164, 166), (134, 166)], closed=True, group="hatch")
    for k in range(1, 28):
        o = 1.5 * math.sqrt(2) * k
        a = (134 + min(o, 30), 136 + max(0, o - 30))
        b = (134 + max(0, o - 30), 136 + min(o, 30))
        if math.dist(a, b) > 1:
            line(*a, *b, "hatch")

    # 11. small circles: 16, 12, 8, 5 and 3 mm
    x = 180.0
    for d in (16, 12, 8, 5, 3):
        circle(x, 151, d / 2, "small circles")
        x += d / 2 + 9


def main():
    hooks = float(sys.argv[1]) if len(sys.argv) > 1 else 1219.0
    width = round(hooks * SAFE_FRACTION, 1)
    height = CARD_H + 2 * MARGIN
    ox, oy = round((width - CARD_W) / 2, 1), MARGIN
    card()
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}mm" height="{height}mm" viewBox="0 0 {width} {height}">',
           f'<!-- Mural test card for hooks {hooks:g} mm apart. 1 unit is 1 mm. Built by make_test_card.py -->',
           '<g fill="none" stroke="black" stroke-width="0.5" stroke-linecap="round" stroke-linejoin="round">']
    ink, lifts = 0.0, 0
    for pts, closed, _ in paths:
        p = [(round(x + ox, 1), round(y + oy, 1)) for x, y in pts]
        tag = "polygon" if closed else "polyline"
        out.append(f'<{tag} points="' + " ".join(f"{x:g},{y:g}" for x, y in p) + '"/>')
        ring = p + [p[0]] if closed else p
        ink += sum(math.dist(a, b) for a, b in zip(ring, ring[1:]))
        lifts += 1
    out += ["</g>", "</svg>"]
    with open(os.path.join(HERE, "test_card.svg"), "w") as f:
        f.write("\n".join(out) + "\n")

    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    fig, ax = plt.subplots(figsize=(13, 13 * CARD_H / CARD_W))
    for pts, closed, _ in paths:
        ring = pts + [pts[0]] if closed else pts
        ax.plot([x for x, _ in ring], [y for _, y in ring], color="k", lw=0.9, solid_capstyle="round")
    ax.set_aspect("equal"); ax.set_xlim(-4, CARD_W + 4); ax.set_ylim(CARD_H + 4, -4); ax.axis("off")
    fig.savefig(os.path.join(HERE, "test_card.png"), dpi=110, bbox_inches="tight")
    print(f"test_card.svg: {width} x {height} mm, card {CARD_W:g} x {CARD_H:g} mm at x {ox}, y {oy}")
    print(f"{len(paths)} strokes, {ink / 1000:.1f} m of line")


if __name__ == "__main__":
    main()
