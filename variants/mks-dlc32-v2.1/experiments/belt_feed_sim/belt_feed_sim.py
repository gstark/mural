# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = ["mujoco", "numpy", "shapely", "matplotlib"]
# ///
"""Feed test of a new belt through the guides of a motor carrier, in MuJoCo.

Question: when the end of a new belt is pushed in through the slack tunnel, does it turn around the
pulley and enter the channel of the strand to the hook? On the printed carrier (2026-11-26) the end
stopped between the 2 idler bearings.

The model is the section of the guides at the belt, in the plane of the belt path. Axes: u = x and
v = z of enclosure.py, with the axis of the right motor at (0, 0). The slack strand comes in along
v = +5.09 from +u. The strand to the hook leaves along u = -5.09 toward -v. Angles (theta) are from
the hook strand: the belt meets the pulley at 90 degrees and leaves it at 0 degrees.

Units: mm, g and ms. So forces are in N, and bending stiffness EI is in N mm2.

  * The belt is a chain of rigid links (LINK mm) with a hinge spring EI / LINK between them. A link
    is the belt without its teeth (0.63 mm). The teeth are separate spheres that touch the walls and
    the bearings, but not the pulley: on the pulley they are in the grooves.
  * The end of the belt is a square cut, with a tooth at the end (tip_tooth=1) or between 2 teeth.
  * The pulley and the bearings turn freely. The walls have friction mu_wall.
  * The tail of the belt moves at a constant speed, with a force limit (fmax). The belt end comes in
    through the slack tunnel (reverse=0, as in the video of 2026-11-26) or through the hook channel
    (reverse=1, as in the README). Before the guides, walls without friction keep the belt straight
    (they stand for the fingers).
  * The masses are much larger than the true ones, because only the slow (static) answer counts.

Estimated inputs: EI (10 to 40 N mm2, from the droop of a 50 mm belt end), the friction of the belt
on PLA (0.4 to 1.0) and the curl of the belt from its reel.

Run one case:   uv run belt_feed_sim.py NAME key=value ...        (writes results/NAME.png)
Run a list:     uv run belt_feed_sim.py cases/NAME.txt            (writes results/NAME.txt)
Parameters are the keys of BASE.
"""
import math
import os
import sys
from concurrent.futures import ProcessPoolExecutor

import mujoco
import numpy as np
from shapely.geometry import Point, Polygon, box as rect
from shapely.ops import unary_union

HERE = os.path.dirname(os.path.abspath(__file__))

# belt and pulley (GT2, 16 teeth)
PITCH_R = 5.09
PULLEY_R = PITCH_R - 0.254          # the lands between the teeth of the belt rest on this radius
BODY_T = 0.63                       # belt without teeth
TOOTH_H = 0.75
TOOTH_PITCH = 2.0
BELT_BACK_R = PULLEY_R + BODY_T     # 5.47

# guides, as in enclosure.py (belt_guides)
IDLER_DIST = 10.67     # 5.09 pitch radius + 0.38 belt back + 0.2 room (IDLER_BELT_GAP) + 5.0 bearing
IDLER_R = 5.0
SLOT_W = 3.1
WALL_T = 2.0
INNER_WALL_V0 = -25.7
HOOK_OUTER_FACE = 1.3
OUTER_WALL = (0.7, -21.5)
FIN_V = (-12.0, -7.0)
FUNNEL = (4.0, 1.0, 10.0)           # the wall starts this far from the motor axis, this much wider, and is at its normal place from here
TUNNEL_U = (5.75, 28.65)
LAND_R = 0.42                       # a land of the pulley, between 2 grooves, as a rod (drive=1)
STRIP = (4.0, 10.0)                 # stripper: length of the face near the pulley, angle of the face after it
THROAT_TAPER = 8.0                  # the throat of the hook channel narrows over this length
RAMP = (1.0, 15.0, 2.0, 13.0)       # as TUNNEL_RAMP of enclosure.py: v of the tip, angle, wall thickness at the tip, end of the thick wall (u)

BASE = dict(
    wall_r=7.5,             # inner radius of the curved wall (the pulley flange has r 6.5)
    idler_gap=0.8,          # between the walls and a bearing
    idler_dist=IDLER_DIST,  # bearing centre from the motor axis: 10.47 + the room between the bearing and the back of the belt
    turn1=90.0,             # bearing where the slack strand leaves the pulley
    turn2=10.0,             # bearing near the hook strand
    shoe_r=0.0,             # 0 = no shoe. A shoe is a wall between the 2 bearings and between the flanges of the pulley, at this radius.
    shoe_gap=0.35,          # between the shoe and a bearing
    funnel=0,               # 1: the tunnel wall at the back of the belt goes on to the bearing of turn1, with a wider mouth
    lip_r=0.0,              # 0 = no lip. A lip is the same ring as the shoe, at the end of the tunnel wall on the teeth side.
    ramp=0,                 # 1: the tunnel wall on the teeth side has a ramp at its mouth (RAMP). Needs lip_r.
    strip_r=0.0,            # 0 = no stripper. A stripper is a tip on the teeth side of the tunnel mouth, between the flanges, at this
                            # radius. Less than 6.5 (the flange) cannot be one piece with the carrier: the pulley does not pass it.
    strip_room=0.3,         # with a stripper: room between its face and the tooth tips of the strand
    play=0.0,               # with a stripper: the tunnel is this much wider on the teeth side, after the stripper
    ramp_v=RAMP[0],         # with a ramp: v of its tip, on the lip circle
    ramp_deg=RAMP[1],       # with a ramp: its angle to the strand
    shift=0.0,              # the slack tunnel is this much nearer to the pulley axis than in the model, as an error of the print
                            # or of the motor position: the teeth-side wall comes toward the tooth tips of the strand
    throat=0.0,             # 0 = no throat. The hook channel narrows to this room behind the back of the belt, before the pulley.
    throat_v1=-6.0,         # the throat has its full width from this v to the pulley
    fin_lip=0,              # 1: the teeth-side wall of the hook channel goes on to the shoe circle, between the flanges
    shift_in=0.0,           # the hook channel is this much nearer to the pulley axis than in the model (as shift, for the input)
    exit_u=14.0,            # from the top rim: the feed passes when the belt end is this far into the slack tunnel
    stop_theta=0.0,         # from the top rim: stop when the belt end is this far round the pulley (result "grab"), to test the input only
    drive=0,                # 1: the pulley has grooves and a motor that pulls the belt in. A hand pushes the tail with at most fmax.
    mu_groove=0.5,          # friction of a belt tooth in a groove of the pulley (drive=1)
    reverse=0,              # 0: the belt end comes in through the slack tunnel. 1: through the hook channel.
    snug=0,                 # 1: the belt comes to the pulley straight, as when the motor pulls it in by its teeth.
                            # 0: the belt is pushed from behind and can buckle in the tunnel or the channel.
    mu_wall=0.7,
    mu_bearing=0.8,
    ei=20.0,                # N mm2
    curl=0.0,               # 1/mm, natural curvature. Positive: teeth on the inside.
    tip_tooth=1,
    fmax=10.0,              # N
    speed=0.02,             # mm/ms
    feed=50.0,              # mm
    link=0.5,
    length=62.0,
)


def circle(c, r):
    return Point(c).buffer(r, quad_segs=90)


def idler_centres(p):
    d = p["idler_dist"]
    return [(-d * math.cos(math.radians(t)), d * math.sin(math.radians(t))) for t in (p["turn1"], p["turn2"])]


def guides(p):
    """The section of the belt guides at the belt, as a shapely geometry."""
    r0, r1 = p["wall_r"], p["wall_r"] + WALL_T
    xa, zb, si = -PITCH_R, PITCH_R + p["shift"], p["shift_in"]
    xo = xa + HOOK_OUTER_FACE + si
    w, t = SLOT_W, WALL_T
    walls = unary_union([
        rect(-r1 + si, INNER_WALL_V0, -r0 + si, 0),
        circle((0, 0), r1).intersection(rect(-r1 - 1, 0, 0, r1 + 1)),
        rect(xo, OUTER_WALL[1], xo + OUTER_WALL[0], FIN_V[0]),
        rect(xo, FIN_V[0], xa + w / 2 + t + si, FIN_V[1]),
        Polygon() if p["strip_r"] > 0 else rect(TUNNEL_U[0], zb - w / 2 - t, TUNNEL_U[1], zb - w / 2),
        Polygon([(TUNNEL_U[1], zb + w / 2), (FUNNEL[2], zb + w / 2), (FUNNEL[0], zb + w / 2 + FUNNEL[1]),
                 (FUNNEL[0], zb + w / 2 + t), (TUNNEL_U[1], zb + w / 2 + t)]) if p["funnel"] else
        rect(TUNNEL_U[0], zb + w / 2, TUNNEL_U[1], zb + w / 2 + t),
    ])
    walls = walls.difference(circle((0, 0), r0))
    for c in idler_centres(p):
        walls = walls.difference(circle(c, IDLER_R + p["idler_gap"]))
    if p["shoe_r"] > 0:
        shoe = circle((0, 0), r0 + 0.3).difference(circle((0, 0), p["shoe_r"])).intersection(rect(-r1, 0, 0, r1))
        for c in idler_centres(p):
            shoe = shoe.difference(circle(c, IDLER_R + p["shoe_gap"]))
        walls = unary_union([walls, shoe])
    zt = zb - w / 2                                  # the tunnel face at the teeth
    inside = circle((0, 0), p["shoe_r"] or r0)       # between the flanges, a guide can come to the shoe circle
    if p["throat"] > 0:
        face, v1 = -(BELT_BACK_R + p["throat"]) + si, p["throat_v1"]
        throat = Polygon([(-r0 + si, v1 - THROAT_TAPER), (face, v1), (face, 0), (-r0 + si, 0)]).difference(inside)
        for c in idler_centres(p):
            throat = throat.difference(circle(c, IDLER_R + p["shoe_gap"]))
        walls = unary_union([walls, throat])
    if p["fin_lip"]:
        walls = unary_union([walls, rect(xo, FIN_V[0], xa + w / 2 + t + si, 0).difference(inside)])
    if p["strip_r"] > 0:
        flat, deg = STRIP
        top, ub = RAMP[0] - RAMP[2] + p["shift"], RAMP[3]
        vf = PULLEY_R - TOOTH_H - p["strip_room"] + p["shift"]   # the face near the pulley
        u1 = math.sqrt(p["strip_r"] ** 2 - vf ** 2) + flat
        vp = zt - p["play"]
        u2 = u1 + (vf - vp) / math.tan(math.radians(deg))
        wall = Polygon([(0, top), (ub, top), (ub + zt - t - top, zt - t), (TUNNEL_U[1], zt - t), (TUNNEL_U[1], vp),
                        (u2, vp), (u1, vf), (0, vf)])
        return unary_union([walls, wall.difference(circle((0, 0), p["strip_r"]))])
    if p["lip_r"] > 0:
        ring = circle((0, 0), r0 + 0.3).difference(circle((0, 0), p["lip_r"]))
        if not p["ramp"]:
            return unary_union([walls, ring.intersection(rect(0, zt - t, r1, zt))])
        thick, ub = RAMP[2], RAMP[3]
        vt, deg = p["ramp_v"] + p["shift"], p["ramp_deg"]
        slope = math.tan(math.radians(deg))
        ut = math.sqrt(p["lip_r"] ** 2 - vt ** 2)    # the tip is on the lip circle
        top = vt - thick
        block = Polygon([(4, top), (ub, top), (ub + zt - t - top, zt - t), (4, zt - t)]).difference(circle((0, 0), r0))
        wedge = Polygon([(ut + (zt - vt) / slope, zt), (4, zt), (4, vt - (ut - 4) * slope)])
        walls = unary_union([walls, block, ring.intersection(rect(0, top, r1, zt))]).difference(wedge)
    return walls


def finger_guide(p):
    """Not a part: keeps the belt straight where it comes to the guides."""
    back, tips = BELT_BACK_R + 0.3, PULLEY_R - TOOTH_H - 0.3
    if p["reverse"]:
        end = -8.5 if p["snug"] else None
        return unary_union([rect(-back - 1, -99, -back, end or INNER_WALL_V0), rect(-tips, -99, -tips + 1, end or OUTER_WALL[1])])
    end = 6.5 if p["snug"] else TUNNEL_U[1]
    return unary_union([rect(end, back, 99, back + 1), rect(end, tips - 1, 99, tips)])


def edges(geom, r=0.05, tol=0.002):
    """The outline of a geometry as line segments, moved in by r (the segments become capsules of radius r)."""
    g = geom.buffer(-r).simplify(tol)
    polys = list(g.geoms) if hasattr(g, "geoms") else [g]
    out = []
    for poly in polys:
        for ring in [poly.exterior] + list(poly.interiors):
            c = list(ring.coords)
            out += [(a, b) for a, b in zip(c[:-1], c[1:]) if math.dist(a, b) > 1e-6]
    return out


def build(p):
    L, n = p["link"], int(round(p["length"] / p["link"]))
    k = p["ei"] / L
    rb = BODY_T / 2
    side = -1 if p["reverse"] else 1                 # local +y is the tooth side for side = 1
    x = []
    x.append('<mujoco><option timestep="0.02" gravity="0 0 0" integrator="implicitfast" cone="elliptic" impratio="20" noslip_iterations="4"/>')
    x.append('<size memory="200M"/>')
    x.append('<default><geom condim="3" solref="0.05 1" solimp="0.98 0.995 0.01" margin="0.02" friction="0 0 0"/>'
             f'<default class="link"><joint type="hinge" axis="0 0 1" stiffness="{k}" damping="{0.15 * k}" springref="{math.degrees(side * p["curl"] * L)}" armature="1"/></default>'
             '<default class="body"><geom contype="1" conaffinity="0" mass="1"/></default>'
             '<default class="tooth"><geom contype="2" conaffinity="0" mass="0.01"/></default>'
             '</default>')
    x.append("<worldbody>")
    for i, (a, b) in enumerate(edges(guides(p))):
        x.append(f'<geom type="capsule" fromto="{a[0]} {a[1]} 0 {b[0]} {b[1]} 0" size="0.05" contype="0" conaffinity="3" friction="{p["mu_wall"]} 0 0"/>')
    for a, b in edges(finger_guide(p)):
        x.append(f'<geom type="capsule" fromto="{a[0]} {a[1]} 0 {b[0]} {b[1]} 0" size="0.05" contype="0" conaffinity="3"/>')
    lands = ""
    if p["drive"]:                                   # 16 lands: a tooth of the belt (a sphere) sits between 2 of them
        for j in range(16):
            a = math.radians(22.5 * j)
            c, sn = (PULLEY_R - LAND_R) * math.cos(a), (PULLEY_R - LAND_R) * math.sin(a)
            lands += f'<geom name="land{j}" type="capsule" fromto="{c} {sn} -4 {c} {sn} 4" size="{LAND_R}" mass="0.01" contype="0" conaffinity="2" friction="{p["mu_groove"]} 0 0"/>'
    x.append(f'<body name="pulley"><joint name="pulley" type="hinge" axis="0 0 1" damping="0.02" armature="{2000 if p["drive"] else 0}"/>'
             f'<geom type="capsule" fromto="0 0 -4 0 0 4" size="{PULLEY_R}" mass="5" contype="0" conaffinity="1" friction="1.0 0 0"/>{lands}</body>')
    for i, (cu, cv) in enumerate(idler_centres(p)):
        x.append(f'<body name="idler{i}" pos="{cu} {cv} 0"><joint type="hinge" axis="0 0 1" damping="0.005"/>'
                 f'<geom type="capsule" fromto="0 0 -4 0 0 4" size="{IDLER_R}" mass="2" contype="0" conaffinity="3" friction="{p["mu_bearing"]} 0 0"/></body>')
    # the belt: the root is the tail. Local +x is the direction of travel, local +y is the tooth side.
    if p["reverse"]:
        pose = f'pos="{-(PULLEY_R + rb)} {-16.0 - n * L} 0" euler="0 0 90"'
    else:
        pose = f'pos="{9.0 + n * L} {PULLEY_R + rb} 0" euler="0 0 180"'
    first = 0.5 if p["tip_tooth"] else 1.5          # arc distance from the end to the centre of the first tooth
    teeth = [first + TOOTH_PITCH * j for j in range(int(p["length"] / TOOTH_PITCH))]
    x.append(f'<body name="l0" {pose}><joint name="feed" type="slide" axis="1 0 0" damping="0.5"/>')
    for i in range(n):
        if i:
            x.append(f'<body name="l{i}" pos="{L} 0 0"><joint class="link"/>')
        last = i == n - 1
        end = L - rb if last else L
        x.append(f'<geom class="body" type="capsule" fromto="0 0 0 {end} 0 0" size="{rb}"/>')
        s0 = (n - 1 - i) * L                         # arc distance from the end of the belt to the end of this link
        for s in teeth:
            if s0 <= s < s0 + L:
                x.append(f'<geom class="tooth" type="sphere" pos="{L - (s - s0)} {side * (rb + TOOTH_H / 2)} 0" size="{TOOTH_H / 2}"/>')
        if last:
            e = 0.08
            x.append(f'<geom class="body" type="capsule" fromto="{L - e} {-rb + e} 0 {L - e} {rb - e} 0" size="{e}"/>')
            if p["tip_tooth"]:
                x.append(f'<geom class="tooth" type="capsule" fromto="{L - e} {side * rb} 0 {L - e} {side * (rb + TOOTH_H - e)} 0" size="{e}"/>')
            x.append(f'<site name="tip" pos="{L} 0 0"/>')
    x.append("</body>" * n)
    x.append("</worldbody>")
    if p["drive"]:                                   # the hand only pushes. The motor has about 150 N mm (17HE08-1004S).
        x.append(f'<actuator><position joint="feed" kp="40" forcerange="0 {p["fmax"]}"/>'
                 '<velocity joint="pulley" kv="20000" forcerange="-150 150"/></actuator>')
    else:
        x.append(f'<actuator><position joint="feed" kp="40" forcerange="{-p["fmax"]} {p["fmax"]}"/></actuator>')
    x.append("</mujoco>")
    return "\n".join(x), n


def angle_of(u, v):
    """theta of a point: 90 at the top of the pulley, 0 at the hook strand."""
    return math.degrees(math.atan2(v, -u))


def run(p, snapshots=False):
    xml, n = build(p)
    m = mujoco.MjModel.from_xml_string(xml)
    d = mujoco.MjData(m)
    tip = m.site("tip").id
    link_ids = [m.body(f"l{i}").id for i in range(n)]
    lag_limit = p["fmax"] / 40.0 + 1.5
    peak, shots, trace = 0.0, [], []
    result, next_shot = "time", 0.0
    # Measurements for a feed from the top rim with drive=1 (see optimize.py).
    #   touch, attack:  where the belt first touches the pulley, in degrees of the pulley before the place where the straight
    #                   strand meets it (0 is best), and the angle between the belt end and the pulley surface there.
    #   inner:          how far the belt came to the inner side of that line before the pulley, at most (mm).
    #   inside:         the belt end came past the edge of the pulley on the inner side (the pulley can still take it in).
    #   found, mouth_v: the belt end is in the slack tunnel; v of the end where it enters.
    #   torque:         largest motor torque after the belt end left the pulley (N mm).
    meas = dict(touch=None, attack=None, inner=0.0, inside=False, found=False, mouth_v=None, torque=0.0)
    u_nom = -(PULLEY_R + BODY_T / 2)
    on_pulley = m.geom_bodyid == m.body("pulley").id
    last = link_ids[-1]
    steps, max_steps = 0, int((p["feed"] / p["speed"] + 400) / m.opt.timestep)
    while steps < max_steps:
        target = min(p["speed"] * d.time, p["feed"])
        d.ctrl[0] = target
        if p["drive"]:                               # the belt moves at the same speed as the hand
            d.ctrl[1] = (-1 if p["reverse"] else 1) * (p["speed"] if target < p["feed"] else 0.0) / (PULLEY_R + BODY_T / 2)
        mujoco.mj_step(m, d)
        steps += 1
        if steps % 100:
            continue
        q = d.qpos[m.joint("feed").qposadr[0]]
        u, v = d.site_xpos[tip][:2]
        f = d.actuator_force[0]
        if target > 3.0:
            peak = max(peak, f)
        trace.append((q, f, u, v))
        if snapshots and q >= next_shot:
            shots.append(np.array([d.xpos[b][:2] for b in link_ids] + [d.site_xpos[tip][:2]]))
            next_shot += 2.5
        if d.warning[mujoco.mjtWarning.mjWARN_BADQACC].number:
            result = "error"                         # the model went unstable
            break
        if p["reverse"] and p["drive"]:
            if v < 0:
                xy = d.xpos[link_ids][:, :2]
                near = xy[(xy[:, 1] > -12.0) & (xy[:, 1] < 0.0)]
                if len(near):
                    meas["inner"] = max(meas["inner"], float(near[:, 0].max() - u_nom))
                if u > -3.2 and -7.0 < v < -3.4:
                    meas["inside"] = True
            if meas["touch"] is None:
                for g, pos in zip(d.contact.geom[:d.ncon], d.contact.pos[:d.ncon]):
                    if on_pulley[g[0]] != on_pulley[g[1]]:
                        ax = d.xmat[last].reshape(3, 3)[:2, 0]           # the direction of the belt end
                        tangent = math.atan2(-pos[0], pos[1])            # of the pulley surface at the contact, in the feed direction
                        meas["touch"] = float(math.degrees(math.atan2(-pos[1], -pos[0])))
                        meas["attack"] = float(abs((math.degrees(math.atan2(ax[1], ax[0]) - tangent) + 180) % 360 - 180))
                        break
            if u > 0:
                meas["torque"] = max(meas["torque"], abs(float(d.actuator_force[1])))
                if meas["mouth_v"] is None and u > 6.0:
                    meas["mouth_v"] = float(v)
                if u > 9.0 and abs(v - PITCH_R - p["shift"]) < 1.6:
                    meas["found"] = True
            if p["stop_theta"] > 0 and angle_of(u, v) >= p["stop_theta"] and math.hypot(u, v) < 7.0:
                result = "grab"
                break
        done = (u > p["exit_u"] and abs(v - PITCH_R - p["shift"]) < 1.6) if p["reverse"] else (v < -18.0 and abs(u + PITCH_R) < 2.5)
        if done:
            result = "pass"
            break
        if target - q > lag_limit and not p["drive"]:
            result = "jam"
            break
        if not np.isfinite(d.qpos).all():
            result = "error"
            break
        if target >= p["feed"] and d.time > p["feed"] / p["speed"] + 200:
            result = "short"
            break
    u, v = d.site_xpos[tip][:2]
    if snapshots:
        shots.append(np.array([d.xpos[b][:2] for b in link_ids] + [d.site_xpos[tip][:2]]))
    return dict(result=result, tip=(float(u), float(v)), theta=angle_of(u, v), peak=float(peak),
                feed=float(d.qpos[m.joint("feed").qposadr[0]]), shots=shots, trace=trace, meas=meas)


def picture(p, r, path, title):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.patches import Circle, Polygon as Poly
    fig, ax = plt.subplots(figsize=(7, 8.5))
    g = guides(p)
    for poly in (list(g.geoms) if hasattr(g, "geoms") else [g]):
        ax.add_patch(Poly(np.array(poly.exterior.coords), closed=True, fc="#5b8def", ec="#2d4f9e", lw=0.8))
    ax.add_patch(Circle((0, 0), PULLEY_R, fc="#c9c9c9", ec="#666"))
    ax.add_patch(Circle((0, 0), 6.5, fc="none", ec="#999", ls=":", lw=0.8))
    for c in idler_centres(p):
        ax.add_patch(Circle(c, IDLER_R, fc="#e2e2e2", ec="#666"))
        ax.add_patch(Circle(c, 1.5, fc="#888", ec="#666"))
    cm = plt.get_cmap("autumn_r")
    for i, s in enumerate(r["shots"]):
        last = i == len(r["shots"]) - 1
        ax.plot(s[:, 0], s[:, 1], color="black" if last else cm(i / max(1, len(r["shots"]) - 1)), lw=2.6 if last else 1.0, solid_capstyle="butt")
    ax.plot(*r["tip"], "o", color="red" if r["result"] != "pass" else "green", ms=7)
    ax.set_xlim(-13, 16)
    ax.set_ylim(-22, 14)
    ax.set_aspect("equal")
    ax.set_xlabel("u (mm)")
    ax.set_ylabel("v (mm)")
    ax.set_title(f"{title}\n{r['result']}: belt end at theta {r['theta']:.0f} deg, peak push {r['peak']:.1f} N", fontsize=10)
    fig.savefig(path, dpi=110, bbox_inches="tight")
    plt.close(fig)


def parse(words):
    p = dict(BASE)
    for w in words:
        key, val = w.split("=")
        if key not in p:
            raise SystemExit(f"unknown parameter: {key}")
        p[key] = type(BASE[key])(float(val))
    return p


def one(args):
    name, words = args
    p = parse(words)
    r = run(p)
    return name, words, r


def main():
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    os.makedirs(os.path.join(HERE, "results"), exist_ok=True)
    if sys.argv[1].endswith(".txt"):
        cases = []
        for line in open(sys.argv[1]):
            w = line.split("#")[0].split()
            if w:
                cases.append((w[0], w[1:]))
        out = os.path.join(HERE, "results", os.path.basename(sys.argv[1]))
        with ProcessPoolExecutor() as ex, open(out, "w") as f:
            for name, words, r in ex.map(one, cases):
                line = f"{name:28s} {r['result']:5s} end at theta {r['theta']:6.1f}  peak {r['peak']:5.2f} N   tip {r['tip'][0]:6.1f} {r['tip'][1]:6.1f}   {' '.join(words)}"
                print(line, flush=True)
                f.write(line + "\n")
        return
    name, words = sys.argv[1], sys.argv[2:]
    p = parse(words)
    r = run(p, snapshots=True)
    print(f"{name}: {r['result']}, belt end at ({r['tip'][0]:.2f}, {r['tip'][1]:.2f}), theta {r['theta']:.1f}, peak push {r['peak']:.2f} N, fed {r['feed']:.1f} mm")
    picture(p, r, os.path.join(HERE, "results", name + ".png"), name + "  " + " ".join(words))


if __name__ == "__main__":
    main()
