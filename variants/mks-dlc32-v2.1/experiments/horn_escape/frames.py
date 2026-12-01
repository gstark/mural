"""Cut one picture for each step of run_sweep.py out of the camera recording.

    uv run --with opencv-python-headless --with numpy python frames.py <video.mp4> <sweep_log.jsonl> <video start, ISO> <out dir>

CLOCK_OFFSET is the phone clock minus the computer clock, from the ping sounds in the audio track
(heard 1.39 s after their log time, less about 0.1 s for the player to start). A picture is taken
0.25 s before the log time of its step: the end of the hold, before the next step.
Writes raw_<command>.png (the crop, no text) and steps.json (command, video time).
"""
import datetime, json, os, sys
import cv2

CLOCK_OFFSET = 1.30
CROP = (290, 1230, 790, 1800)        # x0, y0, x1, y1 in the upright 1080 x 1920 frame


def main():
    video, log, start, out = sys.argv[1:5]
    t0 = datetime.datetime.fromisoformat(start.replace("Z", "+00:00"))
    rows = [json.loads(l) for l in open(log)]
    steps = [(r["command"], (datetime.datetime.fromisoformat(r["at"].replace("Z", "+00:00")) - t0).total_seconds()
              + CLOCK_OFFSET - 0.25) for r in rows if r["event"] == "step"]
    os.makedirs(out, exist_ok=True)
    cap = cv2.VideoCapture(video)
    x0, y0, x1, y1 = CROP
    done = []
    # the hand-set position, before the first command
    for name, t in [("before", 2.0)] + [(f"{c:03d}", t) for c, t in steps]:
        cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
        ok, f = cap.read()
        if not ok:
            break
        cv2.imwrite(os.path.join(out, f"raw_{name}.png"), f[y0:y1, x0:x1])
        done.append({"name": name, "t": round(t, 2)})
    json.dump(done, open(os.path.join(out, "steps.json"), "w"))
    print(len(done), "pictures, last", done[-1])


if __name__ == "__main__":
    main()
