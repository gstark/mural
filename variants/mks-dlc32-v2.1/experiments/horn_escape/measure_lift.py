"""Pen lift sweep, seen from the side: how far the pen rises at each servo command.

    uv run --with opencv-python-headless --with numpy --with pillow --with matplotlib \\
        python measure_lift.py <video.mp4> <video start, ISO> <run dir>

<run dir> holds sweep_log.jsonl (from run_sweep.py) and view.json, which describes the camera view:
  pen_box    x0, y0, x1, y1 of a part of the pen label in the first frame of the video
  ref_box    the same for a feature of the bot body that does not move
  crop       the picture for each step
  barrel_px  width of the pen barrel in the video. The barrel is 14.67 mm (calipers).
  title      for the plot
  zero_text  optional caption of the first picture (default: set at the bottom by hand)
  perspective  optional, for a view that is not square to the pen: {"f_px", "cx", "p1": [x, px per mm],
             "p2": [x, px per mm]}. p1 and p2 are 2 places on the pen barrel with the scale there
             (barrel width in px / 14.67). They give the line of the pen in space. The lift is then
             the travel along that line that moves the tracked part by the measured x in the picture.

The camera looks square at the pen. The script follows the pen label in every frame (template match,
sub-pixel) and the fixed feature. The lift is the pen travel less the travel of the fixed feature,
along the line of the pen motion, in mm. The barrel width is good to about 2%, and so is the lift.

Writes into <run dir>: lift.csv, lift_plot.png, frames/step_<command>.jpg, sweep.mp4 and sweep.gif.
"""
import csv, datetime, json, os, subprocess, sys

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

CLOCK_OFFSET = 1.30                 # phone clock minus computer clock [s], from the ping sounds
BARREL_MM = 14.67
FONT = "/System/Library/Fonts/Helvetica.ttc"
BAR = 150


def subpixel(res, mx, my):
    def peak(a, i):
        if 0 < i < len(a) - 1:
            d = a[i - 1] - 2 * a[i] + a[i + 1]
            return i + (0.5 * (a[i - 1] - a[i + 1]) / d if d != 0 else 0.0)
        return float(i)
    return peak(res[my, :], mx), peak(res[:, mx], my)


class Tracker:
    def __init__(self, gray, box, margin):
        x0, y0, x1, y1 = box
        self.tmpl = gray[y0:y1, x0:x1].copy()
        self.pos = (float(x0), float(y0))
        self.margin = margin

    def find(self, gray):
        h, w = self.tmpl.shape
        sx, sy = max(0, int(self.pos[0]) - self.margin), max(0, int(self.pos[1]) - self.margin)
        win = gray[sy:sy + h + 2 * self.margin, sx:sx + w + 2 * self.margin]
        res = cv2.matchTemplate(win, self.tmpl, cv2.TM_CCOEFF_NORMED)
        _, score, _, (mx, my) = cv2.minMaxLoc(res)
        fx, fy = subpixel(res, mx, my)
        self.pos = (sx + fx, sy + fy)
        return self.pos[0], self.pos[1], score


def main():
    video, start, out = sys.argv[1:4]
    log = os.path.join(out, "sweep_log.jsonl")
    view = json.load(open(os.path.join(out, "view.json")))
    PX_PER_MM = view["barrel_px"] / BARREL_MM
    PEN_BOX, REF_BOX, CROP = view["pen_box"], view["ref_box"], view["crop"]
    os.makedirs(os.path.join(out, "frames"), exist_ok=True)
    t0 = datetime.datetime.fromisoformat(start.replace("Z", "+00:00"))
    rows = [json.loads(l) for l in open(log)]
    steps = [(r["command"], (datetime.datetime.fromisoformat(r["at"].replace("Z", "+00:00")) - t0).total_seconds()
              + CLOCK_OFFSET) for r in rows if r["event"] == "step"]

    cap = cv2.VideoCapture(video)
    fps = cap.get(cv2.CAP_PROP_FPS)
    ok, f = cap.read()
    g = cv2.cvtColor(f, cv2.COLOR_BGR2GRAY)
    pen, ref = Tracker(g, PEN_BOX, 16), Tracker(g, REF_BOX, 6)
    track = []                                       # per frame: pen x, pen y, score, ref x, ref y
    want = {int(round((t - 0.25) * fps)): c for c, t in steps}
    want[int(2.0 * fps)] = "before"
    pictures = {}
    n = 0
    while ok:
        g = cv2.cvtColor(f, cv2.COLOR_BGR2GRAY)
        px, py, ps = pen.find(g)
        rx, ry, _ = ref.find(g)
        track.append((px, py, ps, rx, ry))
        if n in want:
            x0, y0, x1, y1 = CROP
            pictures[want[n]] = f[y0:y1, x0:x1].copy()
        n += 1
        ok, f = cap.read()
    tr = np.array(track)
    t = np.arange(len(tr)) / fps
    rel = tr[:, 0:2] - tr[:, 3:5]                    # pen position less the fixed feature: no camera shake
    rel = rel - rel[0]
    axis = np.linalg.svd(rel - rel.mean(0), full_matrices=False)[2][0]     # the line of the pen motion
    rise_px = rel @ axis
    if rise_px[np.argmax(np.abs(rise_px))] < 0:
        rise_px = -rise_px
    persp = view.get("perspective")
    if persp:
        # Pinhole camera. The pen line in space from 2 places with a known scale: Z = f / scale, X = x * Z / f.
        f, cx = persp["f_px"], persp["cx"]
        (xa, sa), (xb, sb) = persp["p1"], persp["p2"]
        za, zb = f / sa, f / sb
        pa, pb = np.array([(xa - cx) * za / f, za]), np.array([(xb - cx) * zb / f, zb])
        u = (pb - pa) / np.linalg.norm(pb - pa)                       # unit vector along the pen, in (X, Z)
        x0 = PEN_BOX[0] + (PEN_BOX[2] - PEN_BOX[0]) / 2 - cx          # the tracked part at the start
        s0 = ((x0 * pa[1] - f * pa[0]) / (f * u[0] - x0 * u[1]))     # its place on the line: x0 = f X / Z
        start = pa + s0 * u
        xs = x0 + rel[:, 0]                                           # where it is in each frame
        travel = (xs * start[1] - f * start[0]) / (f * u[0] - xs * u[1])
        if travel[np.argmax(np.abs(travel))] < 0:
            travel = -travel
        rise_px = travel * PX_PER_MM                                  # so the code below gives mm
    zero = np.median(rise_px[(t > 0.5) & (t < 2.5)])   # the hand-set bottom, before the first command
    lift_all = (rise_px - zero) / PX_PER_MM
    lift = {}
    for c, ts in steps:                              # the last 0.5 s of the hold of each step
        w = (t > ts - 0.6) & (t < ts - 0.1)
        lift[c] = float(np.median(lift_all[w]))
    with open(os.path.join(out, "lift.csv"), "w", newline="") as fh:
        wr = csv.writer(fh)
        wr.writerow(["servo_command_deg", "pen_lift_mm"])
        for c, _ in steps:
            wr.writerow([c, f"{lift[c]:.2f}"])
    np.save(os.path.join(out, "track.npy"), np.column_stack([t, lift_all, tr[:, 2]]))

    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    cs = np.array([c for c, _ in steps]); ls = np.array([lift[c] for c in cs])
    fig, ax = plt.subplots(figsize=(10, 5.5), dpi=120)
    ax.plot(cs, ls, ".-", color="#2348d8")
    ax.set_xlabel("servo command (deg)"); ax.set_ylabel("pen lift above the bottom (mm)")
    ax.set_title(view["title"])
    ax.grid(alpha=0.3)
    fig.savefig(os.path.join(out, "lift_plot.png"), bbox_inches="tight", facecolor="white")

    big, mid = ImageFont.truetype(FONT, 34), ImageFont.truetype(FONT, 22)
    top = max(ls)
    paths = []
    for key in ["before"] + [c for c, _ in steps]:
        if key not in pictures:
            continue
        im = Image.fromarray(cv2.cvtColor(pictures[key], cv2.COLOR_BGR2RGB))
        card = Image.new("RGB", (im.width, im.height + BAR), "white")
        card.paste(im, (0, BAR))
        d = ImageDraw.Draw(card)
        if key == "before":
            l1, l2, l3, col = "Zero", view.get("zero_text", "Set at the bottom by hand"), "Before the sweep", (60, 60, 60)
        else:
            mm = lift[key]
            l1, l2 = f"Servo command {key}°", f"Pen lift {mm:.1f} mm"
            if mm < 0.15:
                l3, col = "The pen has not moved yet", (60, 60, 60)
            elif mm > top - 0.15:
                l3, col = "Top of the travel", (166, 101, 0)
            else:
                l3, col = "The arm lifts the pen", (31, 122, 77)
        d.text((12, 6), l1, font=big, fill=(20, 20, 20))
        d.text((12, 52), l2, font=big, fill=(35, 72, 216))
        d.rectangle([0, 104, card.width, BAR], fill=col)
        d.text((12, 115), l3, font=mid, fill="white")
        p = os.path.join(out, "frames", f"step_{key if key == 'before' else f'{key:03d}'}.jpg")
        card.save(p, quality=88)
        paths.append((key, p))
    lst = os.path.join(out, "frames", "list.txt")
    with open(lst, "w") as fh:
        for key, p in paths:
            fh.write(f"file '{p}'\nduration {3.0 if key == 'before' else 1 / 6:.4f}\n")
        fh.write(f"file '{paths[-1][1]}'\nduration 3\nfile '{paths[-1][1]}'\n")
    ff = ["/opt/homebrew/bin/ffmpeg", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", lst]
    subprocess.run(ff + ["-vf", "fps=30,pad=ceil(iw/2)*2:ceil(ih/2)*2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20",
                         os.path.join(out, "sweep.mp4")], check=True)
    subprocess.run(ff + ["-vf", "fps=6,scale=300:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer",
                         os.path.join(out, "sweep.gif")], check=True)
    os.remove(lst)
    print(len(paths), "pictures. Lowest pen score", tr[:, 2].min().round(2), "reference moved", np.ptp(tr[:, 4]).round(2), "px")
    for c in (0, 5, 10, 15, 20, 25, 31, 40, 50, 59, 70, 80, 90, 97, 105, 110, 115, 120, 124, 128):
        if c in lift:
            print(f"command {c:3d}: {lift[c]:6.2f} mm")


if __name__ == "__main__":
    main()
