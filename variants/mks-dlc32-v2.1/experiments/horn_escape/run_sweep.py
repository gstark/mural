"""Horn pop-out sweep: from below the bottom, raise the pen servo 1 degree at a time.

    python3 run_sweep.py <log.jsonl> [start command] [end command]

The user sets the horn and the holder at the bottom by hand first. The board does not know that
position, so the first command is START, some degrees below the saved stop: the arm then pushes on
the stop pad and does not move until the command passes the true bottom. A camera records the run;
frames.py cuts one picture for each step. Each step holds HOLD seconds, and every 10th step holds 1 s
more, so the steps can be found in the video without a shared clock. A ping sound marks the time too.
"""
import datetime, json, subprocess, sys, time, urllib.parse, urllib.request

BOARD = 'http://192.168.0.156'
START, END, HOLD = 18, 180, 1.5     # defaults: the first run (2026-11-30) started at 18, above the real bottom


def post(path, **kw):
    """POST to the board. A jog is relative, so it is not sent again after a time-out: the board may
    have done it. The caller reads the angle back with board_angle() and decides."""
    data = urllib.parse.urlencode(kw).encode()
    return urllib.request.urlopen(urllib.request.Request(BOARD + path, data=data, method='POST'), timeout=3).read().decode()


def board_angle(tries=8):
    """The command angle of the board. Waits through a short outage: up to `tries` reads, 2 s apart."""
    for _ in range(tries):
        try:
            return json.loads(urllib.request.urlopen(BOARD + '/getState', timeout=3).read())["penAngle"]
        except OSError:
            time.sleep(2)
    raise SystemExit("the board does not answer")


def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def main():
    log = open(sys.argv[1], 'a')
    start = int(sys.argv[2]) if len(sys.argv) > 2 else START
    end = int(sys.argv[3]) if len(sys.argv) > 3 else END

    def write(**row):
        log.write(json.dumps(dict(row, at=now())) + "\n"); log.flush()

    def ping():
        write(event="ping")
        subprocess.Popen(['/usr/bin/afplay', '/System/Library/Sounds/Ping.aiff'])

    state = json.loads(urllib.request.urlopen(BOARD + '/getState', timeout=3).read())
    write(event="start", board_angle=state["penAngle"], saved_stop=state["penStop"])
    ping(); time.sleep(1.5)
    angle = int(post('/penJog', delta=start - state["penAngle"]))
    time.sleep(2.5)
    write(event="step", command=angle)           # logged at the end of the hold: the picture time
    while angle < end:
        try:
            angle = int(post('/penJog', delta=1))
        except OSError:
            # No answer. Read the angle back: after a restart the board is at pen up, and the run ends.
            write(event="no_answer", command=angle + 1)
            now_at = board_angle()
            if now_at not in (angle, angle + 1):
                write(event="board_restarted", board_angle=now_at)
                raise SystemExit(f"the board restarted: it is at {now_at}, not {angle}")
            angle = int(post('/penJog', delta=angle + 1 - now_at)) if now_at == angle else now_at
        time.sleep(HOLD + (1.0 if angle % 10 == 0 else 0.0))
        write(event="step", command=angle)
        if angle % 20 == 0:
            ping(); time.sleep(0.3)
    write(event="end")


if __name__ == "__main__":
    main()
