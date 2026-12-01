"""Caption the step pictures of the horn pop-out sweep and join them into a video and a GIF.

    uv run --with pillow --with numpy python make_animation.py <raw dir from frames.py> <out dir>

Writes frames/step_<command>.jpg (captioned), sweep.mp4 and sweep.gif.
ZERO is the servo command that matches the bottom the user set by hand. It is an estimate: the sweep
started at command 18, which was already above that bottom (see the result in the task notes).
"""
import json, os, subprocess, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ZERO = 5                 # estimated command angle of the hand-set bottom, +/- 5
STALL_FROM, POP_AT = 125, 134
W, BAR = 500, 150
FONT = "/System/Library/Fonts/Helvetica.ttc"


def caption(name):
    if name == "before":
        return "Zero", "Horn and holder set at the bottom by hand", "Before any servo command", (60, 60, 60)
    c = int(name)
    line1 = f"Servo command {c}°"
    line2 = f"About {c - ZERO}° above the hand-set bottom"
    if c >= POP_AT:
        return line1, line2, "POPPED OUT: the arm left the pocket, the holder fell", (200, 54, 29)
    if c >= STALL_FROM:
        return line1, line2, "Holder at the top. The servo pushes, nothing moves", (166, 101, 0)
    return line1, line2, "The arm lifts the holder", (31, 122, 77)


def main():
    raw, out = sys.argv[1:3]
    os.makedirs(os.path.join(out, "frames"), exist_ok=True)
    big, mid, small = ImageFont.truetype(FONT, 38), ImageFont.truetype(FONT, 22), ImageFont.truetype(FONT, 19)
    names = [d["name"] for d in json.load(open(os.path.join(raw, "steps.json")))]
    paths = []
    for n in names:
        im = Image.open(os.path.join(raw, f"raw_{n}.png")).convert("RGB")
        a = np.asarray(im).astype(float)
        if a.mean() < 120:                       # a shadow passed over the bench: lift the picture
            im = Image.fromarray(np.clip(a * 148.0 / a.mean(), 0, 255).astype(np.uint8))
        line1, line2, status, colour = caption(n)
        card = Image.new("RGB", (W, im.height + BAR), "white")
        card.paste(im, (0, BAR))
        d = ImageDraw.Draw(card)
        d.text((14, 8), line1, font=big, fill=(20, 20, 20))
        d.text((14, 58), line2, font=mid, fill=(70, 70, 70))
        d.rectangle([0, 96, W, BAR], fill=colour)
        d.text((14, 112), status, font=small if len(status) > 44 else mid, fill="white")
        p = os.path.join(out, "frames", f"step_{n}.jpg")
        card.save(p, quality=88)
        paths.append(p)
    # the video: 6 pictures each second, longer on the first picture, at the stall and at the pop-out
    lst = os.path.join(out, "frames", "list.txt")
    with open(lst, "w") as f:
        for n, p in zip(names, paths):
            hold = 3.0 if n == "before" else 2.5 if n == f"{POP_AT:03d}" else 0.5 if n.isdigit() and int(n) >= STALL_FROM else 1 / 6
            f.write(f"file '{p}'\nduration {hold:.4f}\n")
        f.write(f"file '{paths[-1]}'\nduration 3\nfile '{paths[-1]}'\n")
    mp4, gif = os.path.join(out, "sweep.mp4"), os.path.join(out, "sweep.gif")
    ff = ["/opt/homebrew/bin/ffmpeg", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", lst]
    subprocess.run(ff + ["-vf", "fps=30,pad=ceil(iw/2)*2:ceil(ih/2)*2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", mp4], check=True)
    subprocess.run(ff + ["-vf", "fps=6,scale=380:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer", gif], check=True)
    os.remove(lst)
    print(len(paths), "pictures;", os.path.getsize(mp4) // 1024, "KB mp4;", os.path.getsize(gif) // 1024, "KB gif")


if __name__ == "__main__":
    main()
