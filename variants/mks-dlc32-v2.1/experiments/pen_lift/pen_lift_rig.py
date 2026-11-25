# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = [
#   "cadquery-ocp==7.7.2",
#   "numpy<2",
#   "matplotlib",
# ]
# ///
"""Horn-lift test rig: the corner of the bottom part with the servo, the pen guide and the switch mount.

Print it with the new pen holder to try the horn lift without printing the whole bottom. The rig
and the holder come from pen_lift.py, the same code that enclosure.py uses for the build.

The rig is built with spring=True: it has the fin on the holder and the holes for a spring, which
the build does not have. Use them only if the pen is not steady at pen down without a spring.

Run:  uv run variants/mks-dlc32-v2.1/experiments/pen_lift/pen_lift_rig.py
Out:  pen_lift_rig.stl (floor on the bed), pen_holder.stl (upright, wall end on the bed),
      check_*.png and report.txt, in this folder. Then make_pen_lift_3mf.py builds pen_lift.3mf.
"""

import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(os.path.dirname(HERE)))   # variants/mks-dlc32-v2.1
import enclosure as E  # noqa: E402
import pen_lift as P  # noqa: E402


def main():
    bottom, _cover, others = E.load_sources()
    print("Building the parts...")
    holder = P.make_holder(others[P.PEN_HOLDER], spring=True)
    rig = P.one_solid(P.local_area(P.modify_bottom(E.modify_bottom(bottom), spring=True)), "rig")
    scene = P.Scene(rig, holder, others, spring=True)
    lines, worst = P.check(scene)

    E.write_stl(P.upright(holder), os.path.join(HERE, "pen_holder.stl"))
    E.write_stl(P.on_bed(rig), os.path.join(HERE, "pen_lift_rig.stl"))
    x0, y0, z0, x1, y1, z1 = E.bbox(P.on_bed(rig))
    lines += ["", f"pen_lift_rig.stl: {x1 - x0:.1f} x {y1 - y0:.1f} x {z1 - z0:.1f} mm, {E.volume(rig) / 1000:.1f} cm3",
              f"pen_holder.stl: {E.volume(holder) / 1000:.2f} cm3"]
    report = "\n".join(lines)
    with open(os.path.join(HERE, "report.txt"), "w", encoding="utf-8") as f:
        f.write(report + "\n")
    print(report)

    grey, blue, orange, green, red = (0.85, 0.85, 0.85), (0.35, 0.45, 0.95), (0.95, 0.6, 0.25), (0.3, 0.75, 0.35), (0.9, 0.3, 0.3)
    E.render([(rig, grey, 1), (scene.servo, blue, 1), (P.horn(P.theta_floor(P.DOWN_HOLD)), orange, 1), (holder, green, 1),
              (scene.sw_body, red, 1)], os.path.join(HERE, "check_iso.png"), "iso",
             "Rig: servo (blue), horn (orange), holder (green), switch (red), pen down")
    E.render([(holder, green, 1)], os.path.join(HERE, "check_holder.png"), "iso", "New pen holder")
    P.pictures(scene, HERE, "check_")
    return 0 if worst <= 0.05 else 1


if __name__ == "__main__":
    sys.exit(main())
