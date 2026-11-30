# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "bambu3mf>=0.1.0",
#   "numpy<2",
#   "manifold3d",
# ]
# ///
"""Fit check for a 23 x 23 mm magnetic encoder board (AS5600 or MT6701) under the right pulley.

    uv run variants/mks-dlc32-v2.1/experiments/encoder_fit/make_fit_check.py

Writes into this folder:
  * encoder_holder.stl: a tray for the board, centred on the right motor axis. It stands on the
    floor of the bottom part, on 2 legs and on a ring around the roller boss at the right.
  * encoder_fit_check.3mf: one object with the parts in their places in the bot, for a look in
    Bambu Studio. It is not for printing. Each part has its own filament colour:
      1 grey    bottom part (output/stl/bottom.stl) with the fan exit cut out
      2 orange  the holder
      3 green   the encoder board and its chip
      4 red     the magnet on the shaft end
      5 blue    the pulley, the 2 idler bearings and the heads of their bolts
      6 magenta the material the fan exit removes from the bottom part (hide it to see the opening)
      7 black   the hook strand at 28, 45, 60, 90 and 95 degrees above horizontal in the bot frame

The fan exit (2026-11-30): the hook strand leaves the pulley in a straight line toward its hook, so
its teeth touch no plastic. Over the drawing area (hooks 1219 mm apart, firmware kinematics) the
strand leaves the right pulley at 28 to 95 degrees above horizontal in the bot frame. The cut is the
region those lines sweep, FAN_PAD wider, through the belt band. Only the right side is shown. The OUT
belt guide of the carrier must change too (its closed channel holds the strand vertical); it is not
in this check.

Coordinates are those of enclosure.py (x across the bot, y away from the wall, z down the wall).
The 3mf uses X = x, Y = -z (the top rim at the back of the bed) and Z = y + 6 (the wall face of
the bottom plate on the bed).

ASSUMED, not measured: the shaft end is 1.2 mm inside the pulley bore, so the 5 x 2 mm magnet on
it stands 0.8 mm out of the pulley. The chip is 1.5 mm high. The gap from the chip to the magnet is
then 1.0 mm (AS5600: 0.5 to 3 mm).
"""

import os
import struct
import sys
import tempfile

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
VARIANT = os.path.dirname(os.path.dirname(HERE))
BOTTOM_STL = os.path.join(VARIANT, "output", "stl", "bottom.stl")

# From enclosure.py and pen_lift.py. Kept here as numbers, so the script needs no CAD kernel.
MOTOR_XZ = (89.75, -104.0)          # right motor axis
PULLEY_Y = (17.3, 31.3)
PULLEY_R = 6.5
IDLER_DIST = 5.09 + 0.38 + 0.2 + 5.0
IDLERS = [(MOTOR_XZ[0], MOTOR_XZ[1] + IDLER_DIST),
          (MOTOR_XZ[0] - IDLER_DIST * np.cos(np.radians(10.0)), MOTOR_XZ[1] + IDLER_DIST * np.sin(np.radians(10.0)))]
IDLER_R, IDLER_Y = 5.0, (20.0, 24.0)
IDLER_HEAD_R, IDLER_HEAD_Y = 3.5, (16.5, 20.0)
ROLLER_BOSS_XZ, ROLLER_BOSS_R, ROLLER_BOSS_TOP = (107.5, -105.0), 8.55, 9.9
PLATE_TOP_Y = -3.0

# The board and the magnet
BOARD = 23.0
BOARD_T = 1.6
CHIP = (5.0, 4.0, 1.5)              # SOIC-8 body: along x, along z, height
SHAFT_RECESS = 1.2                  # ASSUMED
MAGNET_D, MAGNET_T = 5.0, 2.0
MAGNET_Y = (PULLEY_Y[0] + SHAFT_RECESS - MAGNET_T, PULLEY_Y[0] + SHAFT_RECESS)
CHIP_GAP = 1.0
BOARD_TOP_Y = MAGNET_Y[0] - CHIP_GAP - CHIP[2]
BOARD_Y = (BOARD_TOP_Y - BOARD_T, BOARD_TOP_Y)

# The holder
FIT = 0.2                           # room around the board in the pocket, each side
RIM_T = 1.2
FLOOR_T = 2.0
RING_FIT, RING_T = 0.25, 1.6        # around the roller boss; the side wall is 0.6 mm outside the ring
RING_Y0 = 2.0                       # the base of the boss flares out below y 1.8
LEG = 3.0
LEGS = [(-8.0, 0.0), (0.0, 8.0)]    # from the motor axis, on free floor of bottom.stl

# The fan exit
BELT_PITCH_R = 5.09
BELT_T = 1.38
BELT_Y = (19.0, 25.0)
FAN_ANGLES = (26.0, 97.0)           # 28..95 degrees over the drawing area, 2 degrees more each way
FAN_PAD = 1.5                       # room on each side of the belt
FAN_Y = (BELT_Y[0] - 2.0, BELT_Y[1] + 2.0)
FAN_LEN = 80.0
SHOW_ANGLES = (28.0, 45.0, 60.0, 90.0, 95.0)


def box(x0, y0, z0, x1, y1, z1):
    v = np.array([[x, y, z] for x in (x0, x1) for y in (y0, y1) for z in (z0, z1)], float)
    q = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    return np.array([[v[a], v[b], v[c]] for a, b, c, d in q for a, b, c in ((a, b, c), (a, c, d))])


def tube(x, z, r0, r1, y0, y1, n=72):
    """A ring (r0 > 0) or a solid cylinder (r0 = 0) along y."""
    t = np.linspace(0, 2 * np.pi, n + 1)
    tris = []
    for a, b in zip(t[:-1], t[1:]):
        o0, o1 = [(x + r1 * np.cos(u), z + r1 * np.sin(u)) for u in (a, b)]
        tris += [[(o0[0], y0, o0[1]), (o1[0], y0, o1[1]), (o1[0], y1, o1[1])],
                 [(o0[0], y0, o0[1]), (o1[0], y1, o1[1]), (o0[0], y1, o0[1])]]
        if r0 > 0:
            i0, i1 = [(x + r0 * np.cos(u), z + r0 * np.sin(u)) for u in (a, b)]
            tris += [[(i1[0], y0, i1[1]), (i0[0], y0, i0[1]), (i0[0], y1, i0[1])],
                     [(i1[0], y0, i1[1]), (i0[0], y1, i0[1]), (i1[0], y1, i1[1])]]
            for y, s in ((y0, -1), (y1, 1)):
                q = [(i0[0], y, i0[1]), (o0[0], y, o0[1]), (o1[0], y, o1[1]), (i1[0], y, i1[1])]
                tris += [[q[0], q[1], q[2]], [q[0], q[2], q[3]]] if s < 0 else [[q[0], q[2], q[1]], [q[0], q[3], q[2]]]
        else:
            tris += [[(x, y0, z), (o1[0], y0, o1[1]), (o0[0], y0, o0[1])],
                     [(x, y1, z), (o0[0], y1, o0[1]), (o1[0], y1, o1[1])]]
    return np.array(tris, float)


def read_stl(path):
    d = open(path, "rb").read()
    n = struct.unpack("<I", d[80:84])[0]
    a = np.frombuffer(d[84:84 + n * 50], dtype=np.dtype([("n", "<3f4"), ("v", "<9f4"), ("a", "<u2")]))
    return a["v"].reshape(-1, 3, 3).astype(float)


def write_stl(path, tris):
    tris = np.asarray(tris, float)
    with open(path, "wb") as f:
        f.write(b"\0" * 80 + struct.pack("<I", len(tris)))
        for t in tris:
            nrm = np.cross(t[1] - t[0], t[2] - t[0])
            nrm = nrm / (np.linalg.norm(nrm) or 1.0)
            f.write(struct.pack("<12fH", *nrm, *t.ravel(), 0))


def to_bed(tris):
    """enclosure.py axes to the 3mf axes: X = x, Y = -z, Z = y + 6. The turn keeps the triangles' winding."""
    t = np.asarray(tris, float)
    return np.stack([t[..., 0], -t[..., 2], t[..., 1] + 6.0], axis=-1)


def holder():
    mx, mz = MOTOR_XZ
    h = BOARD / 2 + FIT
    fy0, fy1 = BOARD_Y[0] - FLOOR_T, BOARD_Y[0]
    parts = [box(mx - h - RIM_T, fy0, mz - h - RIM_T, mx + h + RIM_T, fy1, mz + h + RIM_T)]
    for x0, x1, z0, z1 in ((-h - RIM_T, -h, -h - RIM_T, h + RIM_T), (h, h + RIM_T, -h - RIM_T, h + RIM_T),
                           (-h, h, -h - RIM_T, -h), (-h, h, h, h + RIM_T)):
        parts.append(box(mx + x0, fy1, mz + z0, mx + x1, BOARD_Y[1], mz + z1))
    rx, rz = ROLLER_BOSS_XZ
    r0 = ROLLER_BOSS_R + RING_FIT
    parts.append(tube(rx, rz, r0, r0 + RING_T, RING_Y0, fy0 + 0.1))
    for dx, dz in LEGS:
        parts.append(box(mx + dx - LEG / 2, PLATE_TOP_Y + 0.1, mz + dz - LEG / 2, mx + dx + LEG / 2, fy0 + 0.1, mz + dz + LEG / 2))
    return np.concatenate(parts)


def to_manifold(tris):
    import manifold3d
    v = np.asarray(tris, float).reshape(-1, 3)
    u, inv = np.unique(np.round(v, 4), axis=0, return_inverse=True)
    return manifold3d.Manifold(manifold3d.Mesh(vert_properties=u.astype(np.float32), tri_verts=inv.reshape(-1, 3).astype(np.uint32)))


def from_manifold(m):
    mesh = m.to_mesh()
    return np.asarray(mesh.vert_properties)[:, :3][np.asarray(mesh.tri_verts)].astype(float)


def strand_line(beta_deg):
    """Tangent point on the pitch circle and unit direction of the hook strand, in (x, z)."""
    b = np.radians(beta_deg)
    mx, mz = MOTOR_XZ
    return np.array([mx - BELT_PITCH_R * np.sin(b), mz - BELT_PITCH_R * np.cos(b)]), np.array([np.cos(b), -np.sin(b)])


def strand(beta_deg, half_w, y0, y1, length=FAN_LEN):
    """The strand as a flat bar from its tangent point, half_w each side of the pitch line (enclosure axes)."""
    import manifold3d
    p, d = strand_line(beta_deg)
    n = np.array([-d[1], d[0]])
    a, b = p - n * half_w, p + n * half_w
    pts = [a, a + d * length, b + d * length, b]
    cs = manifold3d.CrossSection([[(q[0], -q[1]) for q in pts]], manifold3d.FillRule.NonZero)   # bed X, Y
    return cs, (y0 + 6.0, y1 + 6.0)


def fan_cut():
    """The region the strand sweeps, in bed axes."""
    import manifold3d
    sections = []
    for beta in np.arange(FAN_ANGLES[0], FAN_ANGLES[1] + 0.01, 1.0):
        cs, _ = strand(beta, BELT_T / 2 + FAN_PAD, *FAN_Y)
        sections.append(cs)
    area = manifold3d.CrossSection.batch_boolean(sections, manifold3d.OpType.Add)
    return manifold3d.Manifold.extrude(area, FAN_Y[1] - FAN_Y[0]).translate((0, 0, FAN_Y[0] + 6.0))


def main():
    import manifold3d
    from bambu3mf import BambuProject

    mx, mz = MOTOR_XZ
    hb = BOARD / 2
    board = np.concatenate([box(mx - hb, BOARD_Y[0], mz - hb, mx + hb, BOARD_Y[1], mz + hb),
                            box(mx - CHIP[0] / 2, BOARD_Y[1], mz - CHIP[1] / 2, mx + CHIP[0] / 2, BOARD_Y[1] + CHIP[2], mz + CHIP[1] / 2)])
    magnet = tube(mx, mz, 0, MAGNET_D / 2, *MAGNET_Y)
    carrier = np.concatenate([tube(mx, mz, 0, PULLEY_R, *PULLEY_Y)]
                             + [tube(x, z, 0, IDLER_R, *IDLER_Y) for x, z in IDLERS]
                             + [tube(x, z, 0, IDLER_HEAD_R, *IDLER_HEAD_Y) for x, z in IDLERS])
    hold = holder()
    write_stl(os.path.join(HERE, "encoder_holder.stl"), to_bed(hold))

    bottom = to_manifold(to_bed(read_stl(BOTTOM_STL)))
    cut = fan_cut()
    removed = from_manifold(bottom ^ cut)
    bottom_fan = from_manifold(bottom - cut)
    belts = []
    for beta in SHOW_ANGLES:
        cs, (z0, z1) = strand(beta, BELT_T / 2, *BELT_Y, length=60.0)
        belts.append(manifold3d.Manifold.extrude(cs, z1 - z0).translate((0, 0, z0)))
    belts = from_manifold(manifold3d.Manifold.batch_boolean(belts, manifold3d.OpType.Add))
    print(f"fan exit removes {(bottom ^ cut).volume():.0f} mm3 from the bottom part")
    for beta in SHOW_ANGLES:
        cs, (z0, z1) = strand(beta, BELT_T / 2, *BELT_Y)
        hit = (manifold3d.Manifold.extrude(cs, z1 - z0).translate((0, 0, z0)) ^ (bottom - cut)).volume()
        print(f"strand at {beta:.0f} deg: {hit:.2f} mm3 inside the cut bottom part")
    parts = [("bottom_with_fan_exit", bottom_fan, 1), ("encoder_holder", to_bed(hold), 2),
             ("encoder_board", to_bed(board), 3), ("magnet", to_bed(magnet), 4),
             ("pulley_and_idlers", to_bed(carrier), 5),
             ("fan_exit_removed", removed, 6), ("hook_strand_28_45_60_90_95deg", belts, 7)]
    tmp = tempfile.mkdtemp(prefix="encoder_fit_")
    entries = []
    for name, tris, ext in parts:
        p = os.path.join(tmp, f"{name}.stl")
        write_stl(p, tris)
        entries.append((p, ext))
    colours = ["#B0B0B0", "#FF8C00", "#00A050", "#E01010", "#3050E0", "#D020D0", "#202020"]
    project = BambuProject(bed_size=(256, 256), filaments=[{"colour": c, "type": "PETG"} for c in colours],
                           description="Fit check: encoder board under the right pulley. Not for printing.")
    plate = project.add_plate(name="Encoder fit check")
    plate.add_stl_group(entries)
    out = os.path.join(HERE, "encoder_fit_check.3mf")
    project.save(out)
    print(f"board y {BOARD_Y[0]:.1f}..{BOARD_Y[1]:.1f}, chip top {BOARD_Y[1] + CHIP[2]:.1f}, magnet y {MAGNET_Y[0]:.1f}..{MAGNET_Y[1]:.1f}")
    print(f"wrote {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
