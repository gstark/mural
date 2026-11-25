# /// script
# requires-python = ">=3.10"
# dependencies = ["matplotlib", "numpy"]
# ///
"""Charts from the result tables of hang_sim.py.   uv run plots.py"""
import os

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

HERE = os.path.dirname(os.path.abspath(__file__))
GREEN, PURPLE, GREY = "#1b7f5a", "#7b3fa0", "0.35"


def table(name):
    rows = []
    lines = open(os.path.join(HERE, "results", name)).read().splitlines()
    cols = lines[0].split("    ")[0].split("\t")[2:]
    for line in lines[1:]:
        f = line.split("\t")
        if len(f) < len(cols) + 2:
            continue
        row = {k: float(v) for k, v in (a.split("=") for a in f[1].split())}
        row.update({c: float(v) for c, v in zip(cols, f[2:])})
        row["name"] = f[0]
        rows.append(row)
    return rows


def center_of_mass():
    rows = [r for r in table("center_of_mass.txt") if r["name"].startswith("mid")]
    fig, ax = plt.subplots(figsize=(9.5, 5.8), dpi=130)
    ax.axhspan(8, 11, color="#f2c14e", alpha=0.45, lw=0)
    ax.text(34.15, 9.5, "measured:\n8 to 11 mm", fontsize=9.5, va="center", color="#7a5a00")
    ax.axvspan(39, 42, color="#9db4d6", alpha=0.45, lw=0)
    ax.text(40.5, 33.5, "center of mass\nfrom the weights:\n39 to 42 mm", fontsize=9.5, ha="center", va="top", color="#2c4a75")
    for ei, col, mk, lab in ((1e-5, GREY, "^", "belt as a string (no edge stiffness)"), (0.03, GREEN, "o", "belt edge stiffness 0.03 N·m²"),
                             (0.10, PURPLE, "s", "belt edge stiffness 0.10 N·m²")):
        pts = sorted((r["com_y"] * 1000, max(r["bottom_left"], 0)) for r in rows if abs(r["EI_edge"] - ei) < 1e-9)
        ax.plot(*zip(*pts), color=col, marker=mk, ms=5, lw=2, label=lab)
    ax.set_xlim(33.8, 42.2); ax.set_ylim(-0.8, 35)
    ax.set_xlabel("center of mass, distance from the wall (mm)   [belt at the pulley: 41 mm, hooks at the wall]")
    ax.set_ylabel("gap at the bottom edge of the bot (mm)")
    ax.set_title("Bot midway between the hooks, 400 mm down")
    ax.grid(True, lw=0.3); ax.legend(loc="upper center", fontsize=9, bbox_to_anchor=(0.42, 0.98))
    fig.savefig(os.path.join(HERE, "gap_by_center_of_mass.png"), bbox_inches="tight")


def pulley_distance():
    rows = table("pulley_distance.txt")
    fig, ax = plt.subplots(figsize=(9.5, 5.6), dpi=130)
    ax.axvspan(25, 28, color="#8fd19e", alpha=0.5, lw=0)
    ax.text(26.5, 7.6, "flat in\nall 4 cases", fontsize=9.5, ha="center", va="top", color="#1d5c2c")
    for drop, ls in ((0.4, "-"), (1.0, "--")):
        for ei, col, mk in ((0.03, GREEN, "o"), (0.10, PURPLE, "s")):
            pts = sorted((r["pulley_y"] * 1000, max(r["pen_gap"], 0)) for r in rows
                         if abs(r["drop"] - drop) < 1e-9 and abs(r["EI_edge"] - ei) < 1e-9)
            ax.plot(*zip(*pts), color=col, ls=ls, marker=mk, ms=5, lw=2,
                    label=f"{drop * 1000:.0f} mm below the hooks, belt edge stiffness {ei:.2f}")
    ax.set_xlim(8, 42); ax.set_ylim(-0.3, 8.6)
    ax.set_xlabel("distance of the belt at the pulley from the wall (mm). The motors move with the pulleys.")
    ax.set_ylabel("gap between the plate and the wall at the pen (mm)")
    ax.set_title("Where must the pulleys be?")
    ax.grid(True, lw=0.3); ax.legend(loc="upper center", bbox_to_anchor=(0.5, -0.14), ncol=2, fontsize=8.5)
    fig.savefig(os.path.join(HERE, "pen_gap_by_pulley_distance.png"), bbox_inches="tight")


def drawing_area():
    """Maps over the drawing area for hooks 1219 mm apart. The left half is simulated and mirrored."""
    import numpy as np
    rows = table("drawing_area.txt")
    span = 1.219
    configs = [("old EI0.06", "Before: belt 41 mm\nedge stiffness 0.06"), ("new EI0.03", "Now: belt 28 mm\nedge stiffness 0.03"),
               ("new EI0.06", "Now: belt 28 mm\nedge stiffness 0.06"), ("new EI0.10", "Now: belt 28 mm\nedge stiffness 0.10")]
    xs = sorted({r["bot_x"] for r in rows}); ys = sorted({r["drop"] for r in rows})
    full_x = xs + [span - x for x in reversed(xs[:-1])]
    fig, axs = plt.subplots(3, 4, figsize=(15, 12.5), dpi=120)
    kinds = [("pen_gap", "Gap between the plate and the wall at the pen (mm)", "Reds", 0, 2.0, "{:.1f}"),
             ("edge", "Largest gap at an edge of the bot (mm)", "Oranges", 0, 10.0, "{:.1f}"),
             ("force", "Force of the bot on the wall (N)", "Greens", 0, 0.6, "{:.2f}")]
    for j, (key, label) in enumerate(configs):
        sel = {(r["bot_x"], r["drop"]): r for r in rows if r["name"].startswith(key)}
        for i, (kind, title, cmap, v0, v1, fmt) in enumerate(kinds):
            grid = np.full((len(ys), len(full_x)), np.nan)
            for a, y in enumerate(ys):
                for b, x in enumerate(full_x):
                    r = sel.get((min(x, span - x) if abs(min(x, span - x) - x) > 1e-9 else x, y)) or sel.get((round(span - x, 4), y))
                    if r is None:
                        continue
                    if kind == "pen_gap":
                        grid[a, b] = max(r["pen_gap"], 0)
                    elif kind == "edge":
                        grid[a, b] = max(r["bottom_left"], r["bottom_right"], r["top_left"], r["top_right"], 0)
                    else:
                        grid[a, b] = r["wall_top_N"] + r["wall_bottom_N"]
            ax = axs[i, j]
            ax.imshow(grid, cmap=cmap, vmin=v0, vmax=v1, aspect="auto")
            for a in range(len(ys)):
                for b in range(len(full_x)):
                    if not np.isnan(grid[a, b]):
                        dark = (grid[a, b] - v0) / (v1 - v0) > 0.6
                        ax.text(b, a, fmt.format(grid[a, b]), ha="center", va="center", fontsize=8.5, color="white" if dark else "black")
            ax.set_xticks(range(len(full_x))); ax.set_xticklabels([f"{x * 1000:.0f}" for x in full_x], fontsize=8)
            ax.set_yticks(range(len(ys))); ax.set_yticklabels([f"{y * 1000:.0f}" for y in ys], fontsize=8)
            if i == 0:
                ax.set_title(label, fontsize=11)
            if j == 0:
                ax.set_ylabel(title + "\n\nmm below the hooks", fontsize=9.5)
            if i == 2:
                ax.set_xlabel("pen position, mm from the left hook", fontsize=9)
    fig.suptitle("Simulation over the drawing area, hooks 1219 mm apart", fontsize=13)
    fig.tight_layout()
    fig.savefig(os.path.join(HERE, "drawing_area.png"), bbox_inches="tight")


if __name__ == "__main__":
    center_of_mass()
    pulley_distance()
    if os.path.exists(os.path.join(HERE, "results", "drawing_area.txt")):
        drawing_area()
    print("wrote the charts")
