# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = [
#   "cadquery-ocp==7.7.2",
#   "numpy<2",
#   "matplotlib",
# ]
# ///
"""More shapes for the OUT channel part (the hook channel) of the motor carriers.

This script runs only at commit 4cbeb2c. After it, the carriers are one piece again and enclosure.py
has no swappable channel parts (guide_module and the mounts).

The build has swappable belt guides (enclosure.py, "Swappable channels"): each motor carrier keeps
its plate, the bosses of the 2 bearings, the shoe and its post, and the tunnel of the slack strand
(IN) and the hook channel (OUT) are separate parts on 2 collars with 2 M3 x 8 screws. This script
makes OUT parts with other shapes, for a carrier of the build. Print one, take the OUT part of the
build off and put this one on.

  * no_floor              the channel of the build with no floor (a test, not a design)
  * fin_ramp              a ramp and a lip on the teeth side of the mouth (Claude Fable, council round 1)
  * fin_ramp_no_floor
  * tongue                the design of council round 2: a tongue between the flanges of the pulley
  * tall                  the floor 3 mm farther from the plate (idea of the user)
  * fin_ramp_tall

Why: on 2026-11-29 the end of a new belt stopped at the mouth of the hook channel (slip rycqmm32).
A council of 3 models agreed on the tongue (slip ipj95fse). Then the belt fed well on the bench in
the channel of the build, and in the bracket of 2026-11-27 too, so the build keeps its shape and
these parts wait here. One feed in 10 failed in the channel of the build: the belt end stayed on
the pulley and went on round it. Only the tongue reaches such an end.

To add a shape, write a function that returns the solid of a channel in the axes of the right
carrier, and add it to module_list().

Run:  uv run variants/mks-dlc32-v2.1/experiments/guide_test/guide_test.py
Out:  left_*.stl and right_*.stl (each part with its plate face on the bed), check_*.png and
      report.txt, in this folder. Then make_guide_test_3mf.py builds guide_test.3mf.

The parts printed on 2026-11-29 (printed_parts_left.jpg, plate_map_left.png) are for the first
test carrier. Its second OUT mount and its first IN mount are not where the build has them, so
those parts do not fit a carrier of the build.
"""

import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(os.path.dirname(HERE)))   # variants/mks-dlc32-v2.1
import enclosure as E  # noqa: E402
from OCP.BRepBuilderAPI import BRepBuilderAPI_Transform  # noqa: E402
from OCP.BRepExtrema import BRepExtrema_DistShapeShape  # noqa: E402
from OCP.gp import gp_Ax1, gp_Dir, gp_Pnt, gp_Trsf  # noqa: E402

MX, MZ = E.MOTOR_XZ
UNDER = E.CARRIER_PLATE_UNDER_Y                 # the face of the plate on the guide side (y 27.3)
MOUNTS, ROOFS = E.GUIDE_MOUNTS, E.GUIDE_ROOFS
PAD_T, ROOF_T, COLLAR_H, SCREW_HEAD = E.GUIDE_PAD_T, E.GUIDE_ROOF_T, E.GUIDE_COLLAR_H, E.GUIDE_SCREW_HEAD
uv, module = E.guide_uv, E.guide_module
PLATE_TOP = E.CARRIER_PLATE_TOP_Y + E.CARRIER_PLATE_EXTRA

# Variant shapes of the OUT part (see hook_fin_ramp and hook_no_floor).
FIN_RAMP_TIP_X = -1.0                           # u of the tip of the ramp, on the circle of the shoe
FIN_RAMP_WALL = (1.0, -4.0)                     # the thick wall behind the ramp goes to this u and this v
FIN_RAMP_FLOOR_END = -7.6                       # v of the mouth edge of the floor (see hook_fin_ramp)
# The tongue (see hook_tongue). Points are (u, v).
TONGUE_TIP = (-3.44, -4.10)                     # r 5.35: 0.51 mm from the tooth tips of the pulley (r 4.84), 0.65 mm from those of the strand
TONGUE_BACK = [(-1.20, -6.80), (-0.70, -9.00)]  # the face toward the pulley, then back to the fin
TONGUE_FULL_R = 6.9                             # outside this radius the wall has its full height
TONGUE_Y = (19.9, 23.6)                         # inside it: between the flanges, for a pulley 0 to 1.3 mm off the motor boss
TONGUE_FLOOR = (-14.0, 17.0, 0.6)               # the floor starts at this v; y of its face; the length of the chamfer at its edge
PULLEY_OFF_BOSS = 1.3                           # the largest distance of the pulley from the motor boss, for the checks
PULLEY_TOOTH_R = 4.84                           # the tips of the pulley teeth
TALL = 3.0                                      # the floor of a tall channel is this much farther from the plate (see hook_tall)
TALL_SPLIT_Y = 18.8                             # between the face of the floor (18.2) and the lip (SHOE_Y[0], 19.4): the walls are prisms here


def hook_fin_ramp(hook, floor=True):
    """OUT variant, proposal of Claude Fable in the council of 2026-11-29: a ramp and a lip on the
    teeth side of the mouth of the hook channel. The fin of the build ends square, 7 mm after the
    pulley. Here the wall goes on round the pulley to a tip on the circle of the shoe (SHOE_R,
    between the flanges), and its face is straight from the tip to the start of the fin. A belt end
    that curls toward the teeth lands on that face and slides into the channel.

    The proposal has no floor in the wedge between the face of the build and the ramp. But the ramp
    takes away the fin that held the floor of the build from v -12 to v -7, and the cross-bars of
    its first layer then ended in the air (print path check). So from v -12 to v -7 the floor is
    new here: it goes on under the wedge to the ramp face, with cross-bars of the same pitch that
    end in the ramp wall. It ends at v -7.6, not at v -7.0 as in the build: the ramp wall has its
    full height only to v -7.36, where it meets the hole for the pulley, and a floor edge past that
    place had a free end. With floor=False the channel has no floor at all."""
    xo = -E.BELT_PITCH_R + E.HOOK_OUTER_FACE                            # the teeth face of the channel (-3.79)
    x1 = -E.BELT_PITCH_R + E.BELT_SLOT_W / 2 + E.GUIDE_WALL_T           # the far face of the fin (-1.54)
    v0 = E.FIN_Z[0] - MZ                                                # the start of the fin (-12.0)
    wu, wv = FIN_RAMP_WALL
    tip = (FIN_RAMP_TIP_X, -np.sqrt(E.SHOE_R ** 2 - FIN_RAMP_TIP_X ** 2))
    y0, y1 = E.GUIDE_Y0, UNDER
    wall = E.yprism([uv(xo, v0), uv(xo, wv), uv(wu, wv), uv(wu, v0 + 1.0 + (wu - x1)), uv(x1, v0 + 1.0), uv(x1, v0)], y0, y1)
    wall = E.cut(wall, E.ycyl(MX, MZ, E.PULLEY_WALL_R, y0 - 1, y1 + 1))
    lip = E.belt_shoe(xo, -(E.PULLEY_WALL_R + 1.3), wu, 0)
    ramp = E.yprism([uv(xo, v0), uv(*tip), uv(xo, 0)], y0 - 1, y1 + 1)
    v1 = E.FIN_Z[1] - MZ                                                # the end of the floor of the build (-7.0)
    ve = FIN_RAMP_FLOOR_END
    x_end = xo + (ve - v0) * (tip[0] - xo) / (tip[1] - v0)              # the ramp face at the end of the new floor
    if not floor:
        return E.cut(E.fuse_many([hook_no_floor(hook), wall, lip]), ramp)
    ui, t, layer = -E.PULLEY_WALL_R, E.HOOK_FLOOR_T, E.PRINT_LAYER      # the face of the inner wall
    old = E.box(MX + ui, y0 - 1.0, MZ + v0, MX + xo, y0 + t + 0.01, MZ + v1 + 0.1)
    area = [uv(ui - 0.1, v0), uv(xo + 0.3, v0), uv(x_end + 0.3, ve), uv(ui - 0.1, ve)]      # 0.3 mm into the ramp wall
    oz = E.HOOK_OUTER_WALL[1] - MZ
    bars = E.fuse_many([E.box(MX + ui - 1.0, y0, MZ + oz + i * 2.2, MX + 2.0, y0 + t, MZ + min(v1, oz + i * 2.2 + 1.3)) for i in range(7)])
    new = E.fuse_many([E.yprism(area, y0, y0 + t - layer), E.common(E.yprism(area, y0 + t - layer - 0.01, y0 + t), bars)])
    return E.fuse_many([E.cut(E.fuse_many([E.cut(hook, old), wall, lip]), ramp), new])


def hook_no_floor(hook):
    """OUT variant for a test, not a design: the channel of the build with no floor. The floor of the
    hook channel has its face at y 18.2 and a square edge at the mouth. With the pulley on the motor
    boss, the lower flange keeps the belt 0.1 mm above that face (HOOK_FLOOR_T). On the print the
    pulley stands about 1.0 mm off the boss (CARRIER_PLATE_EXTRA), so the edge of the belt can be up
    to 0.9 mm below the face of the floor. If a belt end that stops in the baseline module comes
    through this one, the edge of the floor is the cause."""
    xo = MX - E.BELT_PITCH_R + E.HOOK_OUTER_FACE
    floor = E.box(MX - E.PULLEY_WALL_R, E.GUIDE_Y0 - 1.0, E.HOOK_OUTER_WALL[1] - 0.1, xo, E.GUIDE_Y0 + E.HOOK_FLOOR_T + 0.01, E.FIN_Z[1] + 0.1)
    return E.cut(hook, floor)


def hook_tongue(hook):
    """OUT variant, the design of council round 2 (GPT Sol, Claude Opus and Claude Fable, 2026-11-29): a tongue
    between the flanges of the pulley. The face of the fin on the teeth side goes on straight, past
    the end of the fin, to a tip 5.35 mm from the motor axis. That is inside the flanges (6.5) and
    0.12 mm inside the back of a belt on the teeth (5.47). So the tip lifts a belt end off the
    pulley for a curl of any radius, and also an end that stays in the grooves.

      * Only a guide that goes on after the pulley can have this. To fit the module, hold it 1.4 mm
        off the plate and 2 mm down the channel, away from the pulley. Move it toward the pulley, so
        the tongue goes between the flanges, and put it down on its collars. TONGUE_Y[0] is for
        this: the lifted tongue is above the lower flange for a pulley on the boss too.
      * The module prints with its plate face on the bed, so the side of the tongue toward the plate
        is an overhang. It is a cone of 45 degrees about the motor axis, from TONGUE_FULL_R to the
        tip. The tip then has a straight face of 2.15 mm on the 6 mm of the belt.
      * No floor from the mouth to v -14: no floor edge at the mouth, and the belt end shows there.
        From v -14 the floor has its face at y 17.0, not y 18.2, and its edge has a chamfer. The
        lower flange of a pulley that stands 1.0 mm off the motor boss is at y 17.3, so the edge of
        the belt cannot be below this face. The 2 walls go down to y 16.3 there. On the right side
        of the bottom part the wall of the pen switch is under the channel to v -13.5.
      * The tip must be 4.84 to 5.47 mm from the axis, so the module must be within about 0.25 mm
        of its place. Check with a 0.4 mm feeler between the tip and the teeth of the pulley."""
    xo = -E.BELT_PITCH_R + E.HOOK_OUTER_FACE
    x1 = -E.BELT_PITCH_R + E.BELT_SLOT_W / 2 + E.GUIDE_WALL_T
    v0, v1 = E.FIN_Z[0] - MZ, E.FIN_Z[1] - MZ
    outline = [uv(xo, v0), uv(xo, v1), uv(*TONGUE_TIP)] + [uv(u, v) for u, v in TONGUE_BACK] + [uv(x1, v0)]
    wall = E.cut(E.yprism(outline, E.GUIDE_Y0, UNDER), E.ycyl(MX, MZ, TONGUE_FULL_R, E.GUIDE_Y0 - 1, UNDER + 1))
    ya, yb = TONGUE_Y
    tongue = E.common(E.yprism(outline, ya, yb), E.ycyl(MX, MZ, TONGUE_FULL_R + 0.05, ya - 1, yb + 1))
    r_tip = float(np.hypot(*TONGUE_TIP))
    drop = TONGUE_FULL_R - r_tip + 0.6                                   # the cone starts 0.6 mm inside the tip
    tongue = E.cut(tongue, E.ycone(MX, MZ, TONGUE_FULL_R - drop, TONGUE_FULL_R, yb - drop, yb))
    vf, yf, cf = TONGUE_FLOOR
    t, ui, oz = E.HOOK_FLOOR_T, -E.PULLEY_WALL_R, E.HOOK_OUTER_WALL[1] - MZ
    ot = E.HOOK_OUTER_WALL[0]
    # The first layer of the floor (its face) is cross-bars, as in the build: every line is then a
    # straight bridge from wall to wall. As one flat face, the slicer made curved lines (print path check).
    layer, bar, pitch = E.PRINT_LAYER, 1.3, 2.2
    bars = [E.box(MX + ui - 0.1, yf - layer - 0.01, MZ + max(oz, vf - cf - bar - k * pitch), MX + xo + 0.1, yf, MZ + vf - cf - k * pitch)
            for k in range(4) if vf - cf - k * pitch > oz + 0.5]
    low = E.fuse_many(bars + [
        E.box(MX + ui - 0.1, yf - t, MZ + oz, MX + xo + 0.1, yf - layer, MZ + vf),                      # the floor
        E.box(MX + ui - E.GUIDE_WALL_T, yf - t, MZ + oz, MX + ui, E.GUIDE_Y0 + 0.1, MZ + vf),            # the inner wall, down to it
        E.box(MX + xo, yf - t, MZ + oz, MX + xo + ot, E.GUIDE_Y0 + 0.1, MZ + vf)])                       # the thin outer wall, down to it
    edge = E.xprism([(yf + 0.01, MZ + vf + 0.01), (yf + 0.01, MZ + vf - cf), (yf - t - 0.01, MZ + vf + 0.01)], MX + ui, MX + xo)
    return E.fuse_many([hook_no_floor(hook), wall, tongue, E.cut(low, edge)])


def hook_tall(hook):
    """OUT variant, idea of the user (2026-11-29): a channel that is TALL higher, so the floor is that
    much farther from the plate. The face of the floor is then at y 15.2, below the lower flange of
    a pulley that stands 1.0 mm off the motor boss (y 16.3). The edge of the belt cannot be below
    the face of the floor, so it cannot meet the edge of the floor at the mouth.

    For the bench only. In the bottom part the walls of the build end 0.5 mm above the pen switch
    (GUIDE_Y0), so this floor is inside the switch there."""
    return E.stretch(hook, 1, TALL_SPLIT_Y, -TALL)


def module_list(channels):
    """(name, kind, channel solid, True for a part of the build), the IN part first."""
    return [("belt_guide_in", "in", channels["in"], True),
            ("belt_guide_out", "out", channels["out"], True),
            ("out_hook_no_floor", "out", hook_no_floor(channels["out"]), False),
            ("out_hook_fin_ramp", "out", hook_fin_ramp(channels["out"]), False),
            ("out_hook_fin_ramp_no_floor", "out", hook_fin_ramp(channels["out"], floor=False), False),
            ("out_hook_tongue", "out", hook_tongue(channels["out"]), False),
            ("out_hook_tall", "out", hook_tall(channels["out"]), False),
            ("out_hook_fin_ramp_tall", "out", hook_tall(hook_fin_ramp(channels["out"])), False)]


def gap(a, b):
    d = BRepExtrema_DistShapeShape(a, b)
    return d.Value() if d.IsDone() else float("nan")


def slot_boxes():
    """The room of the 2 belt strands of the right carrier, with the width and height of the belt slots."""
    w, (y0, y1) = E.BELT_SLOT_W, E.BELT_SLOT_Y
    xa, zb = MX - E.BELT_PITCH_R, MZ + E.BELT_PITCH_R
    return {"in": E.box(MX, y0, zb - w / 2, E.TUNNEL_X[1], y1, zb + w / 2),
            "out": E.box(xa - w / 2, y0, E.INNER_WALL_Z0, xa + w / 2, y1, MZ)}


def check(carrier, modules):
    """Checks on the parts of the right carrier. Returns (lines of the report, number of faults)."""
    lines, faults = [], 0

    def fault(text):
        nonlocal faults
        faults += 1
        lines.append("FAULT: " + text)

    # The room of the pulley for 0 to PULLEY_OFF_BOSS between the pulley and the motor boss: the lower
    # flange and the hub with r 6.5, and the tips of the teeth (r 4.84) between them. In the model
    # the flange ends at y 18.3 and the hub starts at y 25.3 (SHOE_Y).
    y0, y1 = E.PULLEY_Y
    pulley = E.fuse_many([E.ycyl(MX, MZ, E.PULLEY_FLANGE_R, y0 - PULLEY_OFF_BOSS, y0 + 1.0),
                          E.ycyl(MX, MZ, E.PULLEY_FLANGE_R, y0 + 8.0 - PULLEY_OFF_BOSS, y1),
                          E.ycyl(MX, MZ, PULLEY_TOOTH_R, y0 + 0.9, y0 + 8.1)])
    bearings = E.idlers(False)
    bolts = E.fuse_many([E.ycyl(x, z, E.MOTOR_BOLT_HEAD[0] - 0.5, UNDER - 2.0, UNDER) for x, z in E.MOTOR_BOLTS])
    for name, kind, channel, build_shape, m in modules:
        b = E.bbox(m)
        lines.append(f"{name}: {b[3] - b[0]:.1f} x {b[5] - b[2]:.1f} x {b[4] - b[1]:.1f} mm, {E.volume(m) / 1000:.2f} cm3")
        ov = E.volume(E.common(m, carrier))
        if ov > 1e-3:
            fault(f"{name} is {ov:.3f} mm3 inside the test carrier")
        for other, shape in (("pulley", pulley), ("bearings and their bolt heads", bearings), ("heads of the motor bolts", bolts)):
            ov, g = E.volume(E.common(m, shape)), gap(m, shape)
            lines.append(f"  to the {other}: {g:.2f} mm")
            if ov > 1e-3:
                fault(f"{name} is {ov:.3f} mm3 inside the {other}")
        hr, hh = SCREW_HEAD
        heads = E.fuse_many([E.ycyl(*uv(u, v), hr, UNDER - PAD_T - hh, UNDER - PAD_T) for u, v in MOUNTS[kind]])
        for other, shape in (("pulley", pulley), ("bearings and their bolt heads", bearings)):
            g = gap(heads, shape)
            lines.append(f"  screw heads to the {other}: {g:.2f} mm")
            if g < 0.3:
                fault(f"a screw head of {name} is {g:.2f} mm from the {other}")
        if not build_shape:
            continue
        # The channel of a baseline module must be the channel of the build: the same plastic in the
        # room of the belt, but for the roof.
        room = slot_boxes()[kind]
        a0, a1, b0, b1 = ROOFS[kind]
        roof = E.box(MX + a0, UNDER - ROOF_T, MZ + b0, MX + a1, UNDER, MZ + b1)
        build = E.volume(E.common(E.cut(channel, roof), room))
        here = E.volume(E.common(E.cut(m, roof), room))
        lines.append(f"  plastic in the room of the belt, without the roof: {here:.2f} mm3 (build: {build:.2f} mm3)")
        if abs(here - build) > 0.05:
            fault(f"the channel of {name} is not the channel of the build")
    ins = [(name, m) for name, kind, _c, _b, m in modules if kind == "in"]
    for name, kind, _c, _b, m in modules:
        for iname, im in ins if kind == "out" else []:
            g = gap(im, m)
            lines.append(f"{iname} to {name}: {g:.2f} mm")
            if g < 0.3:
                fault(f"{iname} and {name} touch")
    end = UNDER - COLLAR_H + E.INSERT_DEPTH
    lines.append(f"insert pockets: from y {UNDER - COLLAR_H:.2f} to y {end:.2f}, {PLATE_TOP - end:.2f} mm below the motor face")
    screw_end = UNDER - PAD_T + 8.0
    lines.append(f"M3 x 8 screw: ends at y {screw_end:.2f}, {end - screw_end:.2f} mm before the end of the pocket, {screw_end - (UNDER - COLLAR_H):.1f} mm in the collar and the plate")
    if screw_end > end:
        fault("an M3 x 8 screw is longer than the insert pocket")
    return lines, faults


def render(shapes_colors, path, title, iso=False, plate_side=False):
    """The parts from the guide side: x to the right, z up, as the user sees a carrier that lies with its
    motor on the bench after a turn of the picture."""
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.collections import PolyCollection

    ax_r, ax_u, ax_d = np.array([1.0, 0, 0]), np.array([0, 0, 1.0]), np.array([0, -1.0, 0])
    if plate_side:
        ax_r, ax_d = -ax_r, -ax_d
    if iso:
        ax_d = np.array([-0.35, -0.8, 0.5]); ax_d /= np.linalg.norm(ax_d)
        ax_r = np.cross(np.array([0, 0, 1.0]), -ax_d); ax_r /= np.linalg.norm(ax_r)
        ax_u = np.cross(-ax_d, ax_r)
    light = ax_d * 0.6 + ax_u * 0.5 + ax_r * 0.3
    light /= np.linalg.norm(light)
    polys, cols, depth = [], [], []
    for shape, rgb, alpha in shapes_colors:
        t = E.mesh_triangles(shape, 0.05)
        n = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
        n /= np.linalg.norm(n, axis=1, keepdims=True) + 1e-12
        shade = 0.35 + 0.65 * np.abs(n @ light)
        polys.append(np.stack([t @ ax_r, t @ ax_u], axis=-1))
        c = np.clip(np.outer(shade, rgb), 0, 1)
        cols.append(np.c_[c, np.full(len(c), alpha)])
        depth.append((t @ ax_d).mean(1))
    P, C, D = np.concatenate(polys), np.concatenate(cols), np.concatenate(depth)
    o = np.argsort(D)
    fig, ax = plt.subplots(figsize=(11, 10), dpi=100)
    ax.add_collection(PolyCollection(P[o], facecolors=C[o], edgecolors="none"))
    ax.autoscale()
    ax.set_aspect("equal")
    ax.set_title(title)
    ax.axis("off")
    fig.savefig(path, bbox_inches="tight")
    plt.close(fig)


def main():
    _bottom, others = E.load_sources()
    others, _moved = E.lower_motors(others)
    print("Building the parts...")
    g = E.belt_guide_parts()
    channels = {"in": g["in"], "out": g["out"]}
    carriers = E.make_carriers(*E.find_carriers(others), g["core"])
    modules = [(name, kind, channel, build_shape, module(kind, channel)) for name, kind, channel, build_shape in module_list(channels)]
    left = {name: E.mirror_x(m) for name, _kind, _channel, _build_shape, m in modules}

    lines, faults = check(carriers["right_motor_carrier"], modules)
    for name, _kind, _channel, build_shape, m in modules:
        if build_shape:
            continue                                    # the parts of the build are in output/stl
        for side, part in (("left", left[name]), ("right", m)):
            path = os.path.join(HERE, f"{side}_{name}.stl")
            E.write_stl(E.guide_on_bed(part), path)
            op, nm = E.stl_edge_defects(path)
            lines.append(f"{side}_{name}.stl: {op} open edges, {nm} non-manifold edges")
            if op or nm:
                faults += 1
                lines.append(f"FAULT: {side}_{name}.stl is not a closed mesh")
    lines.append(f"{faults} faults")
    print("\n".join(lines))
    with open(os.path.join(HERE, "report.txt"), "w") as f:
        f.write("\n".join(lines) + "\n")

    grey, blue, orange, steel = (0.82, 0.82, 0.82), (0.25, 0.5, 0.85), (0.95, 0.55, 0.15), (0.45, 0.45, 0.5)
    hardware = [(E.idlers(True), steel, 1.0), (E.mirror_x(E.ycyl(MX, MZ, E.PULLEY_FLANGE_R, *E.PULLEY_Y)), (0.2, 0.2, 0.2), 1.0)]
    carrier = carriers["left_motor_carrier"]
    scene = [(carrier, grey, 1.0), (left["belt_guide_in"], blue, 1.0), (left["belt_guide_out"], orange, 1.0)]
    render(scene + hardware, os.path.join(HERE, "check_left_guide_side.png"),
           "Left carrier of the build from the guide side. Blue: IN part (slack tunnel). Orange: OUT part (hook channel).")
    render(scene + hardware, os.path.join(HERE, "check_left_iso.png"), "Left carrier of the build with both channel parts", iso=True)
    render([(carrier, grey, 1.0)] + hardware, os.path.join(HERE, "check_left_carrier_only.png"),
           "Left carrier of the build with no channel part: 4 collars with heat-set inserts", iso=True)
    for name, kind, _channel, _build_shape, _m in modules:
        if kind == "out":
            render([(left["belt_guide_in"], blue, 1.0), (left[name], orange, 1.0)] + hardware,
                   os.path.join(HERE, f"check_left_{name}_plate_side.png"),
                   f"Left carrier from the plate side, with no plate. Blue: IN part. Orange: {name}.", plate_side=True)
    if faults:
        raise SystemExit(f"{faults} faults")


if __name__ == "__main__":
    main()
