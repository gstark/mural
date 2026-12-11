#!/usr/bin/env python3
"""
Physics-Feedback Anisotropic Engraving v4 (Master Copperplate Single-Layer Edition)
for Mural wall pen plotter (1.5 mm black marker on 22"x28" poster board).

Key qualities:
- Zero scanline striping: every stroke follows the multi-scale Edge Tangent Flow
  of Einstein's real anatomy (forehead wrinkles, eyes, irises, nose, mustache,
  tongue cleft, wild hair curls, coat lapel) with a calm denoised sweep in the background.
- True Jobard-Lefer perpendicular-offset propagation for long, unbroken burin ribbons.
- Live physical InkSim optical-density & soak guard (strictly soak-free: maxPasses < 2.6).
- Pinpoint specular catchlight protection inside both eyes.
- Seam-free 3-stage residual gap filling for velvety darks without cross-hatch blotches.
- Curvature-adaptive simplification + KD-tree nearest-neighbor + 2-opt travel optimization
  + invisible dark-ink turnaround chaining for fast, low-lift Mural execution.
"""

import argparse
import collections
import math
import os
import time
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, sobel, maximum_filter
from scipy.spatial import cKDTree


def srgb_to_linear(s):
    s = np.clip(s, 0.0, 1.0)
    return np.where(s <= 0.04045, s / 12.92, ((s + 0.055) / 1.055) ** 2.4)


def linear_to_srgb(r):
    r = np.clip(r, 0.0, 1.0)
    return np.where(r <= 0.0031308, 12.92 * r, 1.055 * (r ** (1.0 / 2.4)) - 0.055)


class MarkerPhysics:
    """Exact mirror of worker/src/penModel.ts."""
    def __init__(self, tip_width_mm=1.5, style='marker', surface='paper'):
        ks = {'smooth': 0.5, 'paper': 1.0, 'wall': 1.45}[surface]
        self.core_width_mm = tip_width_mm
        if style == 'marker':
            self.bleed_mm = ks * (0.08 + 0.09 * tip_width_mm)
            self.edge_softness_mm = 0.08 + 0.055 * tip_width_mm
            self.single_pass_opacity = 0.987
            self.ink_reflectance = 0.010
            self.max_passes = 2.6
        elif style == 'fine':
            self.bleed_mm = ks * (0.015 + 0.025 * tip_width_mm)
            self.edge_softness_mm = 0.035 + 0.015 * tip_width_mm
            self.single_pass_opacity = 0.982
            self.ink_reflectance = 0.014
            self.max_passes = 4.0
        else:
            raise ValueError(f"Unsupported style: {style}")
        self.effective_width_mm = self.core_width_mm + 2.0 * self.bleed_mm
        self.r_stroke = self.ink_reflectance + (1.0 - self.ink_reflectance) * (1.0 - self.single_pass_opacity)


def load_portrait_fields(image_path, width_mm, height_mm, px_per_mm=2.0,
                         black_point=0.04, white_point=0.92, gamma=0.90,
                         detail_boost=0.19, face_boost=0.15):
    gw = int(round(width_mm * px_per_mm))
    gh = int(round(height_mm * px_per_mm))
    im = Image.open(image_path).convert('RGB').resize((gw, gh), Image.Resampling.LANCZOS)
    arr = np.asarray(im, dtype=np.float32) / 255.0

    lin_rgb = srgb_to_linear(arr)
    raw_refl = 0.2126 * lin_rgb[:, :, 0] + 0.7152 * lin_rgb[:, :, 1] + 0.0722 * lin_rgb[:, :, 2]
    raw_luma = linear_to_srgb(raw_refl)

    yy, xx = np.mgrid[0:gh, 0:gw].astype(np.float32)
    xn = xx / gw
    yn = yy / gh

    # Anatomy masks for Einstein (albert2.jpg)
    face_dist = np.sqrt(((xn - 0.44) / 0.27) ** 2 + ((yn - 0.53) / 0.30) ** 2)
    face_mask = np.clip(1.0 - np.maximum(0.0, face_dist - 0.72) / 0.40, 0.0, 1.0)

    eyes_dist = np.sqrt(((xn - 0.415) / 0.20) ** 2 + ((yn - 0.445) / 0.075) ** 2)
    eyes_mask = np.clip(1.0 - np.maximum(0.0, eyes_dist - 0.65) / 0.35, 0.0, 1.0)

    head_dist = np.sqrt(((xn - 0.47) / 0.44) ** 2 + ((yn - 0.47) / 0.39) ** 2)
    subject_mask = np.clip(1.0 - np.maximum(0.0, head_dist - 0.75) / 0.30, 0.0, 1.0)

    # Multi-scale local detail enhancement (wrinkles, mustache bristles, eye creases, wild white hair strands)
    blur_fine = gaussian_filter(raw_luma, sigma=1.6 * px_per_mm)
    blur_med = gaussian_filter(raw_luma, sigma=5.5 * px_per_mm)
    detail = (raw_luma - blur_fine) * 0.72 + (blur_fine - blur_med) * 0.28

    stretched = np.clip((raw_luma - black_point) / max(1e-4, white_point - black_point), 0.0, 1.0)
    boosted = np.clip(stretched + detail * (detail_boost + face_boost * face_mask + 0.14 * eyes_mask), 0.0, 1.0)
    if gamma != 1.0:
        boosted = np.power(boosted, 1.0 / gamma)
    target_refl = srgb_to_linear(boosted)

    # Pinpoint specular catchlights inside Einstein's pupils + brightest sclera/hair highlights
    catchlight = (eyes_mask > 0.35) & (raw_luma > 0.62) & ((raw_luma - blur_fine) > 0.09)
    catchlight = maximum_filter(catchlight.astype(np.uint8), size=3) > 0
    bright_highlight = catchlight | (boosted > 0.965)

    # --- Calm, Vortex-Free Multi-Scale Structure Tensor ---
    luma_fine = gaussian_filter(raw_luma, sigma=1.1 * px_per_mm)
    gxf = sobel(luma_fine, axis=1)
    gyf = sobel(luma_fine, axis=0)

    luma_bg = gaussian_filter(raw_luma, sigma=4.2 * px_per_mm)
    gxb = sobel(luma_bg, axis=1)
    gyb = sobel(luma_bg, axis=0)

    gx = subject_mask * gxf + (1.0 - subject_mask) * gxb
    gy = subject_mask * gyf + (1.0 - subject_mask) * gyb

    jxx, jxy, jyy = gx * gx, gx * gy, gy * gy

    u_xx = gaussian_filter(jxx, sigma=2.0 * px_per_mm)
    u_xy = gaussian_filter(jxy, sigma=2.0 * px_per_mm)
    u_yy = gaussian_filter(jyy, sigma=2.0 * px_per_mm)

    m_xx = gaussian_filter(jxx, sigma=5.2 * px_per_mm)
    m_xy = gaussian_filter(jxy, sigma=5.2 * px_per_mm)
    m_yy = gaussian_filter(jyy, sigma=5.2 * px_per_mm)

    b_xx = gaussian_filter(jxx, sigma=24.0 * px_per_mm)
    b_xy = gaussian_filter(jxy, sigma=24.0 * px_per_mm)
    b_yy = gaussian_filter(jyy, sigma=24.0 * px_per_mm)

    m_diff = m_xx - m_yy
    m_mag = np.hypot(m_diff, 2.0 * m_xy)
    m_trace = m_xx + m_yy + 1e-6
    coherence = np.clip(m_mag / m_trace, 0.0, 1.0)
    energy = np.clip(np.sqrt(m_trace) / (np.percentile(np.sqrt(m_trace), 90) + 1e-6), 0.0, 1.0)

    # Graceful diagonal sweep (-32 deg echoes car roof pillar & coat lapel) in flat background
    prior_angle = math.radians(-32.0)
    base_e = float(np.percentile(m_trace, 65))
    prior_w = base_e * (0.04 + 0.45 * (1.0 - subject_mask) * (1.0 - energy))
    p_diff = -math.cos(2.0 * prior_angle) * prior_w
    p_2xy = -math.sin(2.0 * prior_angle) * prior_w

    w_ultra = np.clip(eyes_mask * 0.88 + face_mask * energy * 0.48, 0.0, 0.92)
    w_med = np.clip((1.0 - w_ultra) * energy * (0.35 + 0.65 * coherence) * (0.35 + 0.65 * subject_mask), 0.0, 1.0)
    w_broad = np.clip(1.0 - w_ultra - w_med, 0.0, 1.0)

    u = w_ultra * (u_xx - u_yy) + w_med * m_diff + w_broad * (b_xx - b_yy) + p_diff
    v = w_ultra * (2.0 * u_xy) + w_med * (2.0 * m_xy) + w_broad * (2.0 * b_xy) + p_2xy

    u_sm = gaussian_filter(u, sigma=2.6 * px_per_mm)
    v_sm = gaussian_filter(v, sigma=2.6 * px_per_mm)
    u_eye = gaussian_filter(u, sigma=0.85 * px_per_mm)
    v_eye = gaussian_filter(v, sigma=0.85 * px_per_mm)
    u = eyes_mask * u_eye + (1.0 - eyes_mask) * u_sm
    v = eyes_mask * v_eye + (1.0 - eyes_mask) * v_sm

    phi = 0.5 * np.arctan2(v, u)
    theta = phi + math.pi * 0.5
    tx = np.cos(theta).astype(np.float32)
    ty = np.sin(theta).astype(np.float32)

    dog = gaussian_filter(raw_luma, sigma=2.6 * px_per_mm) - gaussian_filter(raw_luma, sigma=0.8 * px_per_mm)
    ridge = np.clip(dog * 5.0, 0.0, 1.0)

    return {
        'gw': gw, 'gh': gh, 'px_per_mm': px_per_mm,
        'width_mm': width_mm, 'height_mm': height_mm,
        'raw_refl': raw_refl.astype(np.float32),
        'raw_luma': raw_luma.astype(np.float32),
        'target_refl': target_refl.astype(np.float32),
        'target_luma': boosted.astype(np.float32),
        'tx': tx, 'ty': ty,
        'ridge': ridge.astype(np.float32),
        'face_mask': face_mask.astype(np.float32),
        'eyes_mask': eyes_mask.astype(np.float32),
        'subject_mask': subject_mask.astype(np.float32),
        'catchlight': catchlight,
        'bright_highlight': bright_highlight,
    }


class LiveInkCanvas:
    def __init__(self, gw, gh, px_per_mm, physics: MarkerPhysics):
        self.gw = gw
        self.gh = gh
        self.px_per_mm = px_per_mm
        self.physics = physics
        self.alpha = physics.single_pass_opacity
        self.log_1ma = math.log(max(1e-6, 1.0 - self.alpha))
        self.inv_log_1ma = 1.0 / self.log_1ma

        self.physical_passes = np.zeros((gh, gw), dtype=np.float32)
        self.optical_dose = np.zeros((gh, gw), dtype=np.float32)

        true_half_px = (physics.core_width_mm * 0.5 + physics.bleed_mm) * px_per_mm
        feather_px = max(1.2, (physics.edge_softness_mm + physics.bleed_mm * 0.45) * px_per_mm)
        core_px = max(0.0, true_half_px - 0.5 * feather_px)
        self.total_r_px = core_px + feather_px
        self.core_px = core_px
        self.feather_px = feather_px

    def current_reflectance(self):
        trans = np.exp(self.log_1ma * self.optical_dose)
        return self.physics.ink_reflectance + (1.0 - self.physics.ink_reflectance) * trans

    def add_stroke(self, pts_mm):
        if len(pts_mm) < 2:
            return
        ppm = self.px_per_mm
        r = self.total_r_px
        xs = np.array([p[0] * ppm for p in pts_mm], dtype=np.float32)
        ys = np.array([p[1] * ppm for p in pts_mm], dtype=np.float32)

        ix0 = max(0, int(math.floor(xs.min() - r - 1)))
        ix1 = min(self.gw - 1, int(math.ceil(xs.max() + r + 1)))
        iy0 = max(0, int(math.floor(ys.min() - r - 1)))
        iy1 = min(self.gh - 1, int(math.ceil(ys.max() + r + 1)))
        if ix1 < ix0 or iy1 < iy0:
            return

        bw = ix1 - ix0 + 1
        bh = iy1 - iy0 + 1
        local_cov = np.zeros((bh, bw), dtype=np.float32)
        core_px = self.core_px
        inv_f = 1.0 / max(1e-4, self.feather_px)

        for k in range(len(xs) - 1):
            ax, ay = float(xs[k]), float(ys[k])
            bx, by = float(xs[k + 1]), float(ys[k + 1])
            dx = bx - ax
            dy = by - ay
            len2 = dx * dx + dy * dy
            sx0 = max(ix0, int(math.floor(min(ax, bx) - r)))
            sx1 = min(ix1, int(math.ceil(max(ax, bx) + r)))
            sy0 = max(iy0, int(math.floor(min(ay, by) - r)))
            sy1 = min(iy1, int(math.ceil(max(ay, by) + r)))
            if sx1 < sx0 or sy1 < sy0:
                continue
            gx = (np.arange(sx0, sx1 + 1, dtype=np.float32) + 0.5) - ax
            gy = (np.arange(sy0, sy1 + 1, dtype=np.float32) + 0.5) - ay
            px = gx[None, :]
            py = gy[:, None]
            if len2 > 1e-6:
                t = np.clip((px * dx + py * dy) / len2, 0.0, 1.0)
                dist = np.hypot(px - t * dx, py - t * dy)
            else:
                dist = np.hypot(px, py)
            u = np.clip((dist - core_px) * inv_f, 0.0, 1.0)
            cov = 1.0 - u * u * (3.0 - 2.0 * u)
            cov[dist >= r] = 0.0
            sub = local_cov[sy0 - iy0:sy1 - iy0 + 1, sx0 - ix0:sx1 - ix0 + 1]
            np.maximum(sub, cov, out=sub)

        self.physical_passes[iy0:iy1 + 1, ix0:ix1 + 1] += local_cov
        opt = np.where(
            local_cov <= 0.0, 0.0,
            np.where(local_cov >= 1.0, 1.0,
                     np.log(np.maximum(1e-6, 1.0 - self.alpha * local_cov)) * self.inv_log_1ma)
        )
        self.optical_dose[iy0:iy1 + 1, ix0:ix1 + 1] += opt


class SpatialGrid:
    def __init__(self, width_mm, height_mm, cell_mm=4.0):
        self.cell_mm = cell_mm
        self.nx = int(math.ceil(width_mm / cell_mm)) + 1
        self.ny = int(math.ceil(height_mm / cell_mm)) + 1
        self.cells = [[] for _ in range(self.nx * self.ny)]

    def add_stroke(self, pts, stroke_id):
        cell_mm = self.cell_mm
        nx, ny = self.nx, self.ny
        cells = self.cells
        for x, y in pts:
            cx = int(x / cell_mm)
            cy = int(y / cell_mm)
            if 0 <= cx < nx and 0 <= cy < ny:
                cells[cy * nx + cx].append((x, y, stroke_id))

    def too_close(self, x, y, min_dist, self_id=-1, self_pts=None, self_skip=5):
        r_cells = int(math.ceil(min_dist / self.cell_mm))
        cx = int(x / self.cell_mm)
        cy = int(y / self.cell_mm)
        md2 = min_dist * min_dist
        nx, ny = self.nx, self.ny
        cells = self.cells
        y0 = max(0, cy - r_cells)
        y1 = min(ny - 1, cy + r_cells)
        x0 = max(0, cx - r_cells)
        x1 = min(nx - 1, cx + r_cells)
        for gy in range(y0, y1 + 1):
            row = gy * nx
            for gx in range(x0, x1 + 1):
                for bx, by, sid in cells[row + gx]:
                    if sid == self_id:
                        continue
                    dx = bx - x
                    dy = by - y
                    if dx * dx + dy * dy < md2:
                        return True
        if self_pts is not None and len(self_pts) > self_skip:
            for i in range(len(self_pts) - self_skip):
                bx, by = self_pts[i]
                dx = bx - x
                dy = by - y
                if dx * dx + dy * dy < md2:
                    return True
        return False


def sample_vec(tx, ty, x_mm, y_mm, ppm, gw, gh):
    fx = x_mm * ppm - 0.5
    fy = y_mm * ppm - 0.5
    ix = int(math.floor(fx))
    iy = int(math.floor(fy))
    ix0 = max(0, min(gw - 1, ix))
    iy0 = max(0, min(gh - 1, iy))
    ix1 = max(0, min(gw - 1, ix + 1))
    iy1 = max(0, min(gh - 1, iy + 1))
    wx = max(0.0, min(1.0, fx - ix))
    wy = max(0.0, min(1.0, fy - iy))

    vx00, vy00 = float(tx[iy0, ix0]), float(ty[iy0, ix0])
    vx10, vy10 = float(tx[iy0, ix1]), float(ty[iy0, ix1])
    if vx10 * vx00 + vy10 * vy00 < 0:
        vx10, vy10 = -vx10, -vy10
    vx01, vy01 = float(tx[iy1, ix0]), float(ty[iy1, ix0])
    if vx01 * vx00 + vy01 * vy00 < 0:
        vx01, vy01 = -vx01, -vy01
    vx11, vy11 = float(tx[iy1, ix1]), float(ty[iy1, ix1])
    if vx11 * vx00 + vy11 * vy00 < 0:
        vx11, vy11 = -vx11, -vy11

    vx = (1 - wy) * ((1 - wx) * vx00 + wx * vx10) + wy * ((1 - wx) * vx01 + wx * vx11)
    vy = (1 - wy) * ((1 - wx) * vy00 + wx * vy10) + wy * ((1 - wx) * vy01 + wx * vy11)
    mag = math.hypot(vx, vy)
    if mag < 1e-6:
        return 1.0, 0.0
    return vx / mag, vy / mag


def sample_scalar(arr, x_mm, y_mm, ppm, gw, gh):
    ix = max(0, min(gw - 1, int(x_mm * ppm)))
    iy = max(0, min(gh - 1, int(y_mm * ppm)))
    return float(arr[iy, ix])


def trace_streamline(
    seed_x, seed_y,
    tx, ty,
    spacing_map,
    allow_map,
    passes_map,
    grid: SpatialGrid,
    width_mm, height_mm, ppm, gw, gh,
    step_mm=1.0,
    max_len_mm=500.0,
    stop_ratio=0.72,
    max_passes_allowed=1.55,
    margin_mm=1.1,
    stroke_id=0,
    max_turn_deg=52.0,
):
    min_cos = math.cos(math.radians(max_turn_deg))

    def trace_dir(sign, other_pts):
        pts = []
        x, y = seed_x, seed_y
        vx0, vy0 = sample_vec(tx, ty, x, y, ppm, gw, gh)
        px, py = sign * vx0, sign * vy0
        max_steps = int(max_len_mm / step_mm)
        for _ in range(max_steps):
            v1x, v1y = sample_vec(tx, ty, x, y, ppm, gw, gh)
            if v1x * px + v1y * py < 0:
                v1x, v1y = -v1x, -v1y
            mx = x + 0.5 * step_mm * v1x
            my = y + 0.5 * step_mm * v1y
            if mx < margin_mm or mx > width_mm - margin_mm or my < margin_mm or my > height_mm - margin_mm:
                break
            v2x, v2y = sample_vec(tx, ty, mx, my, ppm, gw, gh)
            if v2x * v1x + v2y * v1y < 0:
                v2x, v2y = -v2x, -v2y
            if v2x * px + v2y * py < min_cos:
                break
            nx = x + step_mm * v2x
            ny = y + step_mm * v2y
            if nx < margin_mm or nx > width_mm - margin_mm or ny < margin_mm or ny > height_mm - margin_mm:
                break
            if sample_scalar(allow_map, nx, ny, ppm, gw, gh) < 0.5:
                break
            if sample_scalar(passes_map, nx, ny, ppm, gw, gh) > max_passes_allowed:
                break
            d_req = sample_scalar(spacing_map, nx, ny, ppm, gw, gh)
            min_d = d_req * stop_ratio
            skip = max(4, int(math.ceil(min_d / step_mm)) + 2)
            if grid.too_close(nx, ny, min_d, self_id=stroke_id, self_pts=pts, self_skip=skip):
                break
            # Also check against opposite half of same stroke (prevents pupil closed-loop self-soaking!)
            if other_pts is not None and len(other_pts) > skip:
                md2 = min_d * min_d
                hit = False
                for ox, oy in other_pts[skip:]:
                    if (ox - nx) ** 2 + (oy - ny) ** 2 < md2:
                        hit = True
                        break
                if hit:
                    break
            pts.append((nx, ny))
            x, y = nx, ny
            px, py = v2x, v2y
        return pts

    fwd = trace_dir(1.0, None)
    bwd = trace_dir(-1.0, fwd)
    bwd.reverse()
    return bwd + [(seed_x, seed_y)] + fwd


def enqueue_perpendicular_seeds(queue, stroke, tx, ty, spacing_map, width_mm, height_mm, ppm, gw, gh,
                                margin_mm=1.2, stride=5, mult=1.00):
    for i in range(0, len(stroke), stride):
        x, y = stroke[i]
        vx, vy = sample_vec(tx, ty, x, y, ppm, gw, gh)
        nx, ny = -vy, vx
        d_req = sample_scalar(spacing_map, x, y, ppm, gw, gh) * mult
        for side in (-1.0, 1.0):
            sx = x + side * nx * d_req
            sy = y + side * ny * d_req
            if margin_mm < sx < width_mm - margin_mm and margin_mm < sy < height_mm - margin_mm:
                queue.append((sx, sy))


def rdp_simplify_adaptive(pts, eyes_mask, ppm, gw, gh, tol_body=0.22, tol_eyes=0.10):
    if len(pts) < 3:
        return pts
    in_eyes = False
    for x, y in pts[::3]:
        ix = max(0, min(gw - 1, int(x * ppm)))
        iy = max(0, min(gh - 1, int(y * ppm)))
        if eyes_mask[iy, ix] > 0.25:
            in_eyes = True
            break
    tol = tol_eyes if in_eyes else tol_body

    keep = [False] * len(pts)
    keep[0] = True
    keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = pts[a]
        bx, by = pts[b]
        dx = bx - ax
        dy = by - ay
        length = math.hypot(dx, dy)
        worst = -1.0
        worst_idx = -1
        for i in range(a + 1, b):
            px, py = pts[i]
            d = math.hypot(px - ax, py - ay) if length < 1e-9 else abs(dy * (px - ax) - dx * (py - ay)) / length
            if d > worst:
                worst = d
                worst_idx = i
        if worst > tol:
            keep[worst_idx] = True
            stack.append((a, worst_idx))
            stack.append((worst_idx, b))
    return [p for p, k in zip(pts, keep) if k]


def order_strokes_fast(strokes, home_x, home_y):
    valid = [s for s in strokes if len(s) >= 2]
    n = len(valid)
    if n == 0:
        return []
    endpoints = np.zeros((2 * n, 2), dtype=np.float32)
    for i, s in enumerate(valid):
        endpoints[2 * i] = s[0]
        endpoints[2 * i + 1] = s[-1]
    tree = cKDTree(endpoints)
    used = np.zeros(n, dtype=bool)
    ordered = []
    cur = np.array([home_x, home_y], dtype=np.float32)

    for _ in range(n):
        k = 16
        chosen = -1
        reverse = False
        while chosen < 0:
            kk = min(k, 2 * n)
            _, idxs = tree.query(cur, k=kk)
            if kk == 1:
                idxs = [int(idxs)]
            for idx in idxs:
                si = int(idx) // 2
                if not used[si]:
                    chosen = si
                    reverse = (int(idx) % 2 == 1)
                    break
            if chosen < 0:
                if kk >= 2 * n:
                    rem = np.where(~used)[0]
                    chosen = int(rem[0])
                    reverse = False
                    break
                k *= 4
        used[chosen] = True
        st = valid[chosen][::-1] if reverse else valid[chosen]
        ordered.append(st)
        cur = np.array(st[-1], dtype=np.float32)

    # Local 2-opt refinement on pen-up travel transitions (reverses sub-tours including stroke directions)
    def dist(a, b):
        return math.hypot(a[0] - b[0], a[1] - b[1])

    improved = True
    iters = 0
    while improved and iters < 6:
        improved = False
        iters += 1
        # Only test pairs where current transition is a real pen-up jump (> 5 mm)
        jumps = [i for i in range(n - 1) if dist(ordered[i][-1], ordered[i + 1][0]) > 5.0]
        for a_idx in range(len(jumps)):
            i = jumps[a_idx]
            ai_end = ordered[i][-1]
            bi_start = ordered[i + 1][0]
            d_i = dist(ai_end, bi_start)
            for b_idx in range(a_idx + 1, min(len(jumps), a_idx + 120)):
                j = jumps[b_idx]
                aj_end = ordered[j][-1]
                bj_start = ordered[j + 1][0]
                d_cur = d_i + dist(aj_end, bj_start)
                d_new = dist(ai_end, aj_end) + dist(bi_start, bj_start)
                if d_new + 1.5 < d_cur:
                    # Reverse segment ordered[i+1 .. j] and flip each stroke inside it
                    seg = ordered[i + 1:j + 1]
                    seg.reverse()
                    ordered[i + 1:j + 1] = [s[::-1] for s in seg]
                    improved = True
                    break
    return ordered


def strokes_to_mural_commands(strokes, width_mm, height_mm, home_x, home_y,
                              join_mid_mm=2.6, join_dark_mm=6.0,
                              target_cov=None, bright_highlight=None, passes_map=None,
                              ppm=2.0, gw=0, gh=0):
    def fmt(v):
        r = round(v, 1)
        if r == 0.0:
            return '0'
        return f'{r:.1f}'.rstrip('0').rstrip('.')

    def can_join(a, b):
        d = math.hypot(b[0] - a[0], b[1] - a[1])
        if d > join_dark_mm:
            return False
        if target_cov is None:
            return d <= join_mid_mm
        steps = max(2, int(math.ceil(d * 2.0)))
        min_cov = 1.0
        max_p = 0.0
        for i in range(1, steps):
            t = i / steps
            x = a[0] + (b[0] - a[0]) * t
            y = a[1] + (b[1] - a[1]) * t
            ix = max(0, min(gw - 1, int(x * ppm)))
            iy = max(0, min(gh - 1, int(y * ppm)))
            if bright_highlight[iy, ix]:
                return False
            c = float(target_cov[iy, ix])
            if c < min_cov:
                min_cov = c
            if passes_map is not None:
                p = float(passes_map[iy, ix])
                if p > max_p:
                    max_p = p
        if max_p > 1.95:
            return False
        if d <= join_mid_mm:
            return min_cov >= 0.40
        return min_cov >= 0.78

    body = ['p0']
    last_pt = (round(home_x, 1), round(home_y, 1))
    body.append(f'{fmt(last_pt[0])} {fmt(last_pt[1])}')
    total_dist = 0.0
    pen_down = False
    last_stroke_end = None

    def move_to(x, y):
        nonlocal last_pt, total_dist
        rx = round(max(0.0, min(width_mm, x)), 1)
        ry = round(max(0.0, min(height_mm, y)), 1)
        if rx == last_pt[0] and ry == last_pt[1]:
            return
        total_dist += math.hypot(rx - last_pt[0], ry - last_pt[1])
        body.append(f'{fmt(rx)} {fmt(ry)}')
        last_pt = (rx, ry)

    chained = []
    cur_chain = []
    for st in strokes:
        if len(st) < 2:
            continue
        if pen_down and last_stroke_end is not None and can_join(last_stroke_end, st[0]):
            move_to(st[0][0], st[0][1])
            cur_chain.append(last_pt)
        else:
            if pen_down:
                body.append('p0')
                pen_down = False
                if len(cur_chain) >= 2:
                    chained.append(cur_chain)
                cur_chain = []
            move_to(st[0][0], st[0][1])
            body.append('p1')
            pen_down = True
            cur_chain = [last_pt]
        for pt in st[1:]:
            prev = last_pt
            move_to(pt[0], pt[1])
            if last_pt != prev:
                cur_chain.append(last_pt)
        last_stroke_end = st[-1]

    if pen_down:
        body.append('p0')
        if len(cur_chain) >= 2:
            chained.append(cur_chain)

    header = [f'd{total_dist:.1f}', f'h{round(height_mm, 1)}']
    return header + body, chained


def write_svg(strokes, width_mm, height_mm, stroke_width_mm, svg_path):
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width_mm:.1f}mm" height="{height_mm:.1f}mm" viewBox="0 0 {width_mm:.1f} {height_mm:.1f}">',
        f'  <rect width="{width_mm:.1f}" height="{height_mm:.1f}" fill="#ffffff"/>',
        f'  <g fill="none" stroke="#111111" stroke-width="{stroke_width_mm:.2f}" stroke-linecap="round" stroke-linejoin="round">',
    ]
    for st in strokes:
        if len(st) < 2:
            continue
        pts_str = ' '.join(f'{x:.1f},{y:.1f}' for x, y in st)
        lines.append(f'    <polyline points="{pts_str}"/>')
    lines.append('  </g>')
    lines.append('</svg>')
    with open(svg_path, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines) + '\n')


def generate_engraving(args):
    t0 = time.time()
    physics = MarkerPhysics(tip_width_mm=args.pen_width, style=args.pen_style, surface=args.surface)
    w_eff = physics.effective_width_mm

    fields = load_portrait_fields(
        args.image, args.width_mm, args.height_mm, px_per_mm=args.ppm,
        black_point=args.black_point, white_point=args.white_point,
        gamma=args.gamma, detail_boost=args.detail_boost, face_boost=args.face_boost,
    )
    gw, gh, ppm = fields['gw'], fields['gh'], fields['px_per_mm']
    tx, ty = fields['tx'], fields['ty']
    target_refl = fields['target_refl']
    ridge = fields['ridge']
    face_mask = fields['face_mask']
    eyes_mask = fields['eyes_mask']
    bright_highlight = fields['bright_highlight']
    catchlight = fields['catchlight']

    target_cov = np.clip((1.0 - target_refl) / max(1e-4, 1.0 - physics.r_stroke), 0.0, 1.0)
    target_cov[catchlight] = 0.0

    cal_cov = np.clip(target_cov * args.density_calib, 0.0, 1.25)
    min_d = w_eff * args.min_spacing_mult
    max_d = args.max_spacing_mm
    spacing_primary = np.clip(w_eff / np.maximum(cal_cov, 0.01), min_d, max_d).astype(np.float32)

    canvas = LiveInkCanvas(gw, gh, ppm, physics)
    grid_primary = SpatialGrid(args.width_mm, args.height_mm, cell_mm=4.0)
    all_strokes = []
    stroke_id = 0
    margin = 1.4 if args.plate_border else 0.5

    allow_primary = ((target_cov > args.white_cov_cutoff) & (~bright_highlight)).astype(np.float32)
    seed_queue = collections.deque()

    # PASS 1: Structural Anchor Contours (Eyes, Eyelids, Nostrils, Mouth, Wrinkles)
    anchor_score = ridge * (0.25 + 0.75 * face_mask + 1.3 * eyes_mask) * np.clip((target_cov - 0.20) / 0.25, 0.0, 1.0)
    ss1 = max(2, int(round(2.0 * ppm)))
    ys1 = np.arange(ss1 // 2, gh, ss1)
    xs1 = np.arange(ss1 // 2, gw, ss1)
    yy1, xx1 = np.meshgrid(ys1, xs1, indexing='ij')
    pv1 = anchor_score[yy1, xx1].ravel()
    cy1, cx1 = yy1.ravel(), xx1.ravel()
    order1 = np.argsort(-pv1)

    p1_count = 0
    for idx in order1:
        if pv1[idx] < args.anchor_thresh:
            break
        iy, ix = int(cy1[idx]), int(cx1[idx])
        if allow_primary[iy, ix] < 0.5:
            continue
        sx, sy = (ix + 0.5) / ppm, (iy + 0.5) / ppm
        if sx < margin or sx > args.width_mm - margin or sy < margin or sy > args.height_mm - margin:
            continue
        d_req = float(spacing_primary[iy, ix])
        if grid_primary.too_close(sx, sy, d_req * 0.90):
            continue
        stroke_id += 1
        st = trace_streamline(
            sx, sy, tx, ty, spacing_primary, allow_primary, canvas.physical_passes,
            grid_primary, args.width_mm, args.height_mm, ppm, gw, gh,
            step_mm=1.0, max_len_mm=500.0, stop_ratio=args.stop_ratio,
            max_passes_allowed=args.max_passes_guard, margin_mm=margin, stroke_id=stroke_id,
        )
        min_pts = 4 if eyes_mask[iy, ix] > 0.3 else 8
        if len(st) >= min_pts:
            grid_primary.add_stroke(st, stroke_id)
            canvas.add_stroke(st)
            all_strokes.append(st)
            enqueue_perpendicular_seeds(seed_queue, st, tx, ty, spacing_primary,
                                        args.width_mm, args.height_mm, ppm, gw, gh,
                                        margin_mm=margin, stride=5, mult=1.00)
            p1_count += 1
    print(f"[Pass 1] Anchor ribbons: {p1_count} ({time.time()-t0:.1f}s)")

    # PASS 2a: True Jobard-Lefer Perpendicular-Queue Variable-Density Ribbons
    def drain_queue(min_len_pts=10, stop_r=args.stop_ratio, sep_mult=0.88, max_p=args.max_passes_guard):
        nonlocal stroke_id
        added = 0
        while seed_queue:
            sx, sy = seed_queue.popleft()
            ix = max(0, min(gw - 1, int(sx * ppm)))
            iy = max(0, min(gh - 1, int(sy * ppm)))
            if allow_primary[iy, ix] < 0.5 or canvas.physical_passes[iy, ix] > max_p:
                continue
            d_req = float(spacing_primary[iy, ix])
            if grid_primary.too_close(sx, sy, d_req * sep_mult):
                continue
            stroke_id += 1
            st = trace_streamline(
                sx, sy, tx, ty, spacing_primary, allow_primary, canvas.physical_passes,
                grid_primary, args.width_mm, args.height_mm, ppm, gw, gh,
                step_mm=1.0, max_len_mm=550.0, stop_ratio=stop_r,
                max_passes_allowed=max_p, margin_mm=margin, stroke_id=stroke_id,
            )
            mp = 4 if eyes_mask[iy, ix] > 0.35 else min_len_pts
            if len(st) >= mp:
                grid_primary.add_stroke(st, stroke_id)
                canvas.add_stroke(st)
                all_strokes.append(st)
                enqueue_perpendicular_seeds(seed_queue, st, tx, ty, spacing_primary,
                                            args.width_mm, args.height_mm, ppm, gw, gh,
                                            margin_mm=margin, stride=5, mult=1.00)
                added += 1
        return added

    p2_q = drain_queue(min_len_pts=args.min_stroke_mm, stop_r=args.stop_ratio, sep_mult=0.88)
    print(f"[Pass 2a] Jobard-Lefer ribbons: {p2_q} ({time.time()-t0:.1f}s)")

    # PASS 2b/2c/2d: Iterative Physical InkSim Residual Seam & Gap Filling
    eye_sigma_px = args.feedback_sigma_mm * ppm
    target_blur = gaussian_filter(target_refl, sigma=eye_sigma_px)
    round_cfgs = [
        # (seed_step_mm, sep_m, stop_r, min_len, res_thresh, max_p)
        (2.4, 0.85, args.stop_ratio, args.min_stroke_mm, 0.032, args.max_passes_guard),
        (2.0, 0.76, args.stop_ratio * 0.88, max(7, args.min_stroke_mm - 2), 0.042, args.max_passes_guard),
        (1.6, 0.67, args.stop_ratio * 0.80, max(6, args.min_stroke_mm - 3), 0.055, min(1.35, args.max_passes_guard)),
    ]
    for r_i, (s_mm, sep_m, stop_r, min_l, thresh, max_p) in enumerate(round_cfgs):
        cur_refl = canvas.current_reflectance()
        cur_blur = gaussian_filter(cur_refl, sigma=eye_sigma_px)
        residual = cur_blur - target_blur
        prio = np.maximum(0.0, residual) * (1.0 + 0.5 * face_mask + 0.8 * eyes_mask)

        ss2 = max(2, int(round(s_mm * ppm)))
        ys2 = np.arange(ss2 // 2, gh, ss2)
        xs2 = np.arange(ss2 // 2, gw, ss2)
        yy2, xx2 = np.meshgrid(ys2, xs2, indexing='ij')
        pv2 = prio[yy2, xx2].ravel()
        cy2, cx2 = yy2.ravel(), xx2.ravel()
        order2 = np.argsort(-pv2)

        added_r = 0
        for idx in order2:
            if pv2[idx] < thresh:
                break
            iy, ix = int(cy2[idx]), int(cx2[idx])
            if allow_primary[iy, ix] < 0.5 or canvas.physical_passes[iy, ix] > max_p:
                continue
            sx, sy = (ix + 0.5) / ppm, (iy + 0.5) / ppm
            if sx < margin or sx > args.width_mm - margin or sy < margin or sy > args.height_mm - margin:
                continue
            d_req = float(spacing_primary[iy, ix])
            if grid_primary.too_close(sx, sy, d_req * sep_m):
                continue
            stroke_id += 1
            st = trace_streamline(
                sx, sy, tx, ty, spacing_primary, allow_primary, canvas.physical_passes,
                grid_primary, args.width_mm, args.height_mm, ppm, gw, gh,
                step_mm=1.0, max_len_mm=550.0, stop_ratio=stop_r,
                max_passes_allowed=max_p, margin_mm=margin, stroke_id=stroke_id,
            )
            mp = 4 if eyes_mask[iy, ix] > 0.35 else min_l
            if len(st) >= mp:
                grid_primary.add_stroke(st, stroke_id)
                canvas.add_stroke(st)
                all_strokes.append(st)
                if r_i < 2:
                    enqueue_perpendicular_seeds(seed_queue, st, tx, ty, spacing_primary,
                                                args.width_mm, args.height_mm, ppm, gw, gh,
                                                margin_mm=margin, stride=5, mult=1.00)
                    added_r += drain_queue(min_len_pts=min_l, stop_r=stop_r, sep_mult=sep_m, max_p=max_p)
                added_r += 1
        print(f"[Pass 2.{r_i+2}] Seam & gap fill ribbons: {added_r} ({time.time()-t0:.1f}s)")

    simplified = [rdp_simplify_adaptive(st, eyes_mask, ppm, gw, gh, args.rdp_tol, args.rdp_tol_eyes) for st in all_strokes]
    ordered = order_strokes_fast(simplified, args.width_mm * 0.5, 350.0)

    # Optional crisp copperplate archival border frame sealing the 4 edges cleanly!
    if args.plate_border:
        b = 0.6
        border = [
            (b, b),
            (args.width_mm - b, b),
            (args.width_mm - b, args.height_mm - b),
            (b, args.height_mm - b),
            (b, b),
        ]
        ordered.append(border)

    commands, chained_strokes = strokes_to_mural_commands(
        ordered, args.width_mm, args.height_mm, args.width_mm * 0.5, 350.0,
        join_mid_mm=args.join_mid_mm, join_dark_mm=args.join_dark_mm,
        target_cov=target_cov, bright_highlight=bright_highlight,
        passes_map=canvas.physical_passes, ppm=ppm, gw=gw, gh=gh,
    )

    os.makedirs(args.out_dir, exist_ok=True)
    cmd_path = os.path.join(args.out_dir, 'albert-einstein.commands.txt')
    with open(cmd_path, 'w', encoding='utf-8') as f:
        f.write('\n'.join(commands) + '\n')
    svg_path = os.path.join(args.out_dir, 'albert-einstein.svg')
    write_svg(chained_strokes, args.width_mm, args.height_mm, physics.effective_width_mm, svg_path)
    print(f"Done in {time.time()-t0:.1f}s: {len(ordered)} raw -> {len(chained_strokes)} chained polylines, {len(commands)} commands -> {cmd_path}")


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--image', required=True)
    p.add_argument('--out-dir', required=True)
    p.add_argument('--width-mm', type=float, default=528.8)
    p.add_argument('--height-mm', type=float, default=675.3)
    p.add_argument('--pen-width', type=float, default=1.5)
    p.add_argument('--pen-style', default='marker')
    p.add_argument('--surface', default='paper')
    p.add_argument('--ppm', type=float, default=2.0)
    p.add_argument('--black-point', type=float, default=0.04)
    p.add_argument('--white-point', type=float, default=0.92)
    p.add_argument('--gamma', type=float, default=0.90)
    p.add_argument('--detail-boost', type=float, default=0.19)
    p.add_argument('--face-boost', type=float, default=0.15)
    p.add_argument('--density-calib', type=float, default=1.24)
    p.add_argument('--min-spacing-mult', type=float, default=0.80)
    p.add_argument('--max-spacing-mm', type=float, default=18.0)
    p.add_argument('--stop-ratio', type=float, default=0.73)
    p.add_argument('--max-passes-guard', type=float, default=1.55)
    p.add_argument('--anchor-thresh', type=float, default=0.34)
    p.add_argument('--white-cov-cutoff', type=float, default=0.04)
    p.add_argument('--min-stroke-mm', type=int, default=10)
    p.add_argument('--feedback-sigma-mm', type=float, default=2.2)
    p.add_argument('--rdp-tol', type=float, default=0.22)
    p.add_argument('--rdp-tol-eyes', type=float, default=0.10)
    p.add_argument('--join-mid-mm', type=float, default=2.6)
    p.add_argument('--join-dark-mm', type=float, default=6.5)
    p.add_argument('--plate-border', action='store_true', default=True)
    p.add_argument('--no-plate-border', dest='plate_border', action='store_false')
    args = p.parse_args()
    generate_engraving(args)


if __name__ == '__main__':
    main()
