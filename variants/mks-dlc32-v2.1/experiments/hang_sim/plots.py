# /// script
# requires-python = ">=3.10"
# dependencies = ["matplotlib"]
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


if __name__ == "__main__":
    center_of_mass()
    pulley_distance()
    print("wrote 2 charts")
