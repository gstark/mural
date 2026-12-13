#include "motionprofile.h"
#include <unity.h>
#include <cmath>

using namespace MotionProfile;

void setUp() {}
void tearDown() {}

void test_stopping_steps() {
    RampLimits l;
    l.startSpeed = 400.0;
    l.acceleration = 16000.0;
    // (2000^2 - 400^2) / (2 * 16000) = 120 steps
    TEST_ASSERT_FLOAT_WITHIN(1e-9, 120.0, stoppingSteps(2000.0, l));
    TEST_ASSERT_EQUAL_FLOAT(0.0, stoppingSteps(400.0, l));
    TEST_ASSERT_EQUAL_FLOAT(0.0, stoppingSteps(100.0, l));
}

// A line cut short at the stopping distance (what InterpolatingMovementTask::stopSoon does) keeps
// its speed at the cut and slows down to the start speed at its new end.
void test_a_ramp_ends_at_the_start_speed_after_the_stopping_steps() {
    RampLimits l;
    l.startSpeed = 400.0;
    l.acceleration = 16000.0;
    const Ramp full(2000.0, 400.0, 400.0, 20000.0, l);
    const float at = 5000.0f;
    const float speed = full.speedAt(at);
    TEST_ASSERT_FLOAT_WITHIN(0.5f, 2000.0f, speed);
    const Ramp cut(2000.0, 400.0, 400.0, at + stoppingSteps(speed, l), l);
    TEST_ASSERT_FLOAT_WITHIN(0.5f, speed, cut.speedAt(at));
    TEST_ASSERT_FLOAT_WITHIN(0.5f, 400.0f, cut.speedAt(at + stoppingSteps(speed, l)));
}

// These tests check the math with the old limits, so they do not depend on the defaults.
const double S = 120.0;    // start speed [steps/s]
const double A = 1000.0;   // acceleration [steps/s^2]
RampLimits makeLimits() {
    RampLimits l;
    l.startSpeed = S;
    l.acceleration = A;
    return l;
}
const RampLimits L = makeLimits();

void test_straight_join_keeps_full_speed() {
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 650.0, junctionSpeed(650, 1, 0, 5, 0, S));
    // A bend of 5 degrees changes the speed vector by 2 * 650 * sin(2.5 deg) = 57 < S.
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 650.0, junctionSpeed(650, 1, 0, std::cos(0.0873), std::sin(0.0873), S));
}

void test_corner_drops_to_start_speed() {
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, S, junctionSpeed(650, 1, 0, 0, 1, S));    // 90 degrees
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, S, junctionSpeed(650, 1, 0, -1, 0, S));   // reversal
}

void test_bend_limits_the_speed_jump() {
    // 30 degrees: v * 2 sin(15 deg) must equal S.
    const double v = junctionSpeed(650, 1, 0, std::cos(M_PI / 6), std::sin(M_PI / 6), S);
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, S, v * 2.0 * std::sin(M_PI / 12));
    TEST_ASSERT_TRUE(v > S && v < 650.0);
}

void test_zero_length_line_gives_start_speed() {
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, S, junctionSpeed(650, 0, 0, 1, 0, S));
}

void test_line_starts_and_ends_slowly() {
    const Ramp r(650, S, S, 2000, L);   // 2000 steps
    TEST_ASSERT_FLOAT_WITHIN(1e-3, S, r.speedAt(0));
    TEST_ASSERT_FLOAT_WITHIN(1e-3, S, r.speedAt(2000));
    TEST_ASSERT_FLOAT_WITHIN(1e-3, 650.0, r.speedAt(1000));
}

void test_ramp_respects_acceleration() {
    const Ramp r(650, S, S, 2000, L);
    for (int s = 0; s < 2000; s++) {
        const double v0 = r.speedAt(s);
        const double v1 = r.speedAt(s + 1);
        // v^2 changes by at most 2 a ds from one step to the next.
        TEST_ASSERT_TRUE(std::fabs(v1 * v1 - v0 * v0) <= 2.0 * A + 1.0);
    }
}

void test_ramp_has_no_speed_jumps() {
    // dv = a ds / v, so one step changes the speed by at most A / S (8 steps/s).
    // The old 1 mm segments jumped by up to 150 steps/s at their boundaries.
    const Ramp r(1500, S, S, 5000, L);
    for (int s = 0; s < 5000; s++) {
        TEST_ASSERT_TRUE(std::fabs(r.speedAt(s + 1) - r.speedAt(s)) <= A / S + 0.01);
    }
}

void test_ramp_stays_in_range_outside_the_line() {
    const Ramp r(650, S, S, 2000, L);
    TEST_ASSERT_FLOAT_WITHIN(1e-3, S, r.speedAt(-10));
    TEST_ASSERT_FLOAT_WITHIN(1e-3, S, r.speedAt(2010));
}

void test_short_line_never_reaches_full_speed() {
    // 2 mm at 50 steps/mm: the ramps meet in the middle.
    const Ramp r(650, S, S, 100, L);
    const float v = r.speedAt(50);
    TEST_ASSERT_TRUE(v < 650.0f);
    TEST_ASSERT_FLOAT_WITHIN(1e-2, std::sqrt(S * S + 2.0 * A * 50.0), v);
}

void test_full_speed_entry_and_exit_carry_through() {
    const Ramp r(650, 650, 650, 50, L);
    TEST_ASSERT_FLOAT_WITHIN(1e-3, 650.0, r.speedAt(0));
    TEST_ASSERT_FLOAT_WITHIN(1e-3, 650.0, r.speedAt(25));
    TEST_ASSERT_FLOAT_WITHIN(1e-3, 650.0, r.speedAt(50));
}

void test_slow_drawing_speed_is_never_exceeded() {
    const Ramp r(100, S, S, 2000, L);
    TEST_ASSERT_FLOAT_WITHIN(1e-3, 100.0, r.speedAt(0));
    TEST_ASSERT_FLOAT_WITHIN(1e-3, 100.0, r.speedAt(1000));
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 100.0, junctionSpeed(100, 1, 0, 1, 0, S));
}

void test_ramp_limits() {
    TEST_ASSERT_TRUE(RampLimits().isValid());
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, START_SPEED, RampLimits().startSpeed);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, ACCELERATION, RampLimits().acceleration);
    RampLimits r;
    r.startSpeed = 400;
    r.acceleration = 8000;
    TEST_ASSERT_TRUE(r.isValid());
    // A higher acceleration reaches full speed sooner: v^2 = 400^2 + 2 * 8000 * 10 at 10 steps.
    const Ramp fast(1500, 400, 400, 5000, r);
    TEST_ASSERT_FLOAT_WITHIN(1e-2, std::sqrt(400.0 * 400.0 + 2.0 * 8000.0 * 10.0), fast.speedAt(10));
    TEST_ASSERT_FLOAT_WITHIN(1e-3, 400.0, fast.speedAt(0));
    TEST_ASSERT_FLOAT_WITHIN(1e-3, 1500.0, fast.speedAt(2500));
    // The corner speed follows startSpeed.
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 400.0, junctionSpeed(1500, 1, 0, 0, 1, 400));
    r.startSpeed = 0;
    TEST_ASSERT_FALSE(r.isValid());
    r.startSpeed = MAX_START_SPEED + 1;
    TEST_ASSERT_FALSE(r.isValid());
    r.startSpeed = 400;
    r.acceleration = MAX_ACCELERATION + 1;
    TEST_ASSERT_FALSE(r.isValid());
}

void test_load_speed_limit() {
    const LoadLimit d;
    TEST_ASSERT_TRUE(d.isValid());
    TEST_ASSERT_TRUE(loadSpeedLimit(0.70) > 1e6);                       // no limit at light load
    TEST_ASSERT_TRUE(loadSpeedLimit(d.freeLoad) > 1e6);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, (d.freeSpeed + d.loadedSpeed) / 2.0,
                              loadSpeedLimit((d.freeLoad + d.fullLoad) / 2.0));
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, d.loadedSpeed, loadSpeedLimit(d.fullLoad));
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, d.loadedSpeed, loadSpeedLimit(1.2));
    // The fan-exit bottom drew square 8 at 650 steps/s with no limit: a loaded motor keeps 650.
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 650.0, loadSpeedLimit(1.00));
}

void test_custom_load_speed_limit() {
    LoadLimit l;
    l.freeLoad = 0.9;
    l.fullLoad = 1.0;
    l.loadedSpeed = 350.0;
    TEST_ASSERT_TRUE(l.isValid());
    TEST_ASSERT_TRUE(loadSpeedLimit(0.88, l) > 1e6);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 500.0, loadSpeedLimit(0.95, l));
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 350.0, loadSpeedLimit(1.05, l));
}

void test_invalid_load_limits() {
    LoadLimit l;
    l.fullLoad = l.freeLoad;                  // no range to fall over
    TEST_ASSERT_FALSE(l.isValid());
    l = LoadLimit();
    l.freeLoad = 0.0;
    TEST_ASSERT_FALSE(l.isValid());
    l = LoadLimit();
    l.loadedSpeed = 0.0;
    TEST_ASSERT_FALSE(l.isValid());
    l = LoadLimit();
    l.loadedSpeed = l.freeSpeed + 1.0;        // a "limit" faster than free running
    TEST_ASSERT_FALSE(l.isValid());
}

// The net fraction of the tested zig-zag: 4.4 mm lines that turn by 154 degrees.
static const double ZIGZAG_NET = 0.225;

void test_load_ramp_caps_follow_the_load() {
    const LoadRamp d;
    TEST_ASSERT_TRUE(d.isValid());
    const RampLimits base;   // the defaults of a drawing
    // Light load: the light caps and the speed of the drawing.
    LineLimits l = d.limitsAt(0.60, 2000, base, ZIGZAG_NET);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 2000.0, l.maxSpeed);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, d.startSpeed, l.ramp.startSpeed);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, d.acceleration, l.ramp.acceleration);
    l = d.limitsAt(d.lightLoad, 2000, base, ZIGZAG_NET);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 2000.0, l.maxSpeed);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, d.startSpeed, l.ramp.startSpeed);
    // Heavy load: the heavy caps.
    l = d.limitsAt(d.heavyLoad, 2000, base, ZIGZAG_NET);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, d.heavySpeed, l.maxSpeed);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, d.heavyStartSpeed, l.ramp.startSpeed);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, d.heavyAcceleration, l.ramp.acceleration);
    l = d.limitsAt(0.90, 2000, base, ZIGZAG_NET);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, d.heavySpeed, l.maxSpeed);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, d.heavyStartSpeed, l.ramp.startSpeed);
    // Half way between the two loads: half way between the caps.
    l = d.limitsAt((d.lightLoad + d.heavyLoad) / 2.0, 2000, base, ZIGZAG_NET);
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, (2000.0 + d.heavySpeed) / 2.0, l.maxSpeed);
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, (d.startSpeed + d.heavyStartSpeed) / 2.0, l.ramp.startSpeed);
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, (d.acceleration + d.heavyAcceleration) / 2.0, l.ramp.acceleration);
    // Every result is a valid set of ramp limits.
    for (double load = 0.3; load < 1.2; load += 0.01) {
        for (double net = 0.0; net <= 1.0; net += 0.05) {
            TEST_ASSERT_TRUE(d.limitsAt(load, 2000, base, net).ramp.isValid());
        }
    }
}

void test_load_ramp_keeps_a_straight_path_at_the_drawing_limits() {
    // The long-stroke test: 2000, 1000 and 50000 drew wavy lines at a light load, and 1500, 400
    // and 16000 drew clean lines.
    const LoadRamp d;
    const RampLimits base;
    for (double load = 0.5; load < 1.0; load += 0.05) {
        const LineLimits l = d.limitsAt(load, 2000, base, 1.0);
        TEST_ASSERT_DOUBLE_WITHIN(1e-9, d.heavySpeed, l.maxSpeed);
        TEST_ASSERT_DOUBLE_WITHIN(1e-9, base.startSpeed, l.ramp.startSpeed);
        TEST_ASSERT_DOUBLE_WITHIN(1e-9, base.acceleration, l.ramp.acceleration);
    }
}

void test_load_ramp_scales_with_the_net_fraction() {
    const LoadRamp d;
    const RampLimits base;
    // Net fraction 0.5: the net motion has the limits of the drawing, so the pen has twice these.
    LineLimits l = d.limitsAt(0.60, 2000, base, 0.5);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 2.0 * base.startSpeed, l.ramp.startSpeed);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 2.0 * base.acceleration, l.ramp.acceleration);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 2000.0, l.maxSpeed);
    // Net fraction 0.9 at speed 2000: the net motion runs at most heavySpeed.
    l = d.limitsAt(0.60, 2000, base, 0.9);
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, d.heavySpeed / 0.9, l.maxSpeed);
    // A path that goes back and forth on one line has no net motion: the caps.
    l = d.limitsAt(0.60, 2000, base, 0.0);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, d.startSpeed, l.ramp.startSpeed);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, d.acceleration, l.ramp.acceleration);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 2000.0, l.maxSpeed);
}

void test_load_ramp_never_exceeds_the_drawing_speed() {
    const LoadRamp d;
    const RampLimits base;
    // A drawing slower than heavySpeed keeps its speed at every load and net fraction.
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 800.0, d.limitsAt(0.50, 800, base, ZIGZAG_NET).maxSpeed);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 800.0, d.limitsAt(0.70, 800, base, 1.0).maxSpeed);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 800.0, d.limitsAt(0.90, 800, base, 0.5).maxSpeed);
}

void test_load_ramp_never_slows_the_drawing_limits() {
    // Caps below the values of the drawing have no effect.
    LoadRamp slow;
    slow.startSpeed = 300;
    slow.acceleration = 8000;
    slow.heavyStartSpeed = 300;
    slow.heavyAcceleration = 8000;
    TEST_ASSERT_TRUE(slow.isValid());
    RampLimits base;
    base.startSpeed = 600;
    base.acceleration = 20000;
    for (double load = 0.5; load < 1.0; load += 0.1) {
        const LineLimits l = slow.limitsAt(load, 1500, base, ZIGZAG_NET);
        TEST_ASSERT_DOUBLE_WITHIN(1e-9, 600.0, l.ramp.startSpeed);
        TEST_ASSERT_DOUBLE_WITHIN(1e-9, 20000.0, l.ramp.acceleration);
    }
}

void test_load_ramp_takes_bad_values_as_the_slow_case() {
    const LoadRamp d;
    const RampLimits base;
    // A load that is not a number counts as heavy.
    LineLimits l = d.limitsAt(std::nan(""), 2000, base, ZIGZAG_NET);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, d.heavySpeed, l.maxSpeed);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, d.heavyStartSpeed, l.ramp.startSpeed);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, d.heavyAcceleration, l.ramp.acceleration);
    // A net fraction that is not a number counts as a straight path.
    l = d.limitsAt(0.60, 2000, base, std::nan(""));
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, d.heavySpeed, l.maxSpeed);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, base.startSpeed, l.ramp.startSpeed);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, base.acceleration, l.ramp.acceleration);
}

void test_net_fraction_of_a_zig_zag() {
    // The tested zig-zag: each line goes 0.99 mm along the row and 4.29 mm across it.
    const double a = 0.99, b = 4.29;
    TEST_ASSERT_DOUBLE_WITHIN(0.005, ZIGZAG_NET, netFraction(a, -b, a, b, a, -b, 20.0));
    // The planner does not know the line after the next one and takes a copy of this line.
    TEST_ASSERT_DOUBLE_WITHIN(0.005, ZIGZAG_NET, netFraction(a, b, a, -b, a, b, 20.0));
    // The first line of a row has no line before it: most of it counts as net motion.
    TEST_ASSERT_TRUE(netFraction(0, 0, a, b, a, -b, 20.0) > 0.9);
    // A flatter zig-zag has more net motion.
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, 1.0 / std::sqrt(2.0), netFraction(1, -1, 1, 1, 1, -1, 20.0));
}

void test_net_fraction_of_long_and_straight_lines() {
    // A straight path, and a line with a stop at each end.
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 1.0, netFraction(1, 0, 1, 0, 1, 0, 20.0));
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 1.0, netFraction(0, 0, 3, 4, 0, 0, 20.0));
    // A star ray: 25 mm out and back. The direction has no net motion, but the line is long.
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 1.0, netFraction(-25, 0, 25, 0, -25, 0, 20.0));
    // A zig-zag with 10 mm lines is half way to a long line.
    TEST_ASSERT_DOUBLE_WITHIN(1e-3, 0.5, netFraction(1, -9.95, 1, 9.95, 1, -9.95, 20.0));
    // A line that goes back and forth and is short has no net motion.
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 0.1, netFraction(-2, 0, 2, 0, -2, 0, 20.0));
    // A line of no length.
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 1.0, netFraction(1, 0, 0, 0, 1, 0, 20.0));
}

void test_invalid_load_ramps() {
    LoadRamp r;
    r.heavyLoad = r.lightLoad;                // no range to change over
    TEST_ASSERT_FALSE(r.isValid());
    r = LoadRamp();
    r.lightLoad = 0.0;
    TEST_ASSERT_FALSE(r.isValid());
    r = LoadRamp();
    r.heavySpeed = 0.0;
    TEST_ASSERT_FALSE(r.isValid());
    r = LoadRamp();
    r.startSpeed = MAX_START_SPEED + 1;
    TEST_ASSERT_FALSE(r.isValid());
    r = LoadRamp();
    r.acceleration = 0.0;
    TEST_ASSERT_FALSE(r.isValid());
    r = LoadRamp();
    r.heavyStartSpeed = MAX_START_SPEED + 1;
    TEST_ASSERT_FALSE(r.isValid());
    r = LoadRamp();
    r.heavyAcceleration = 0.0;
    TEST_ASSERT_FALSE(r.isValid());
    r = LoadRamp();
    r.longLine = 0.0;
    TEST_ASSERT_FALSE(r.isValid());
}

void test_curve_limits_cruise_at_light_load_with_gentle_ramp() {
    const LoadRamp d;
    const RampLimits base;
    // Light load: curves cruise at full requested speed (2000) with gentle base startSpeed/acceleration.
    LineLimits l = d.curveLimitsAt(0.60, 2000, base);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 2000.0, l.maxSpeed);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, base.startSpeed, l.ramp.startSpeed);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, base.acceleration, l.ramp.acceleration);
    // Heavy load: curves fall back to heavySpeed (1500).
    l = d.curveLimitsAt(d.heavyLoad, 2000, base);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, d.heavySpeed, l.maxSpeed);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, base.startSpeed, l.ramp.startSpeed);
    // Mid load: linear interpolation between 2000 and 1500.
    l = d.curveLimitsAt((d.lightLoad + d.heavyLoad) / 2.0, 2000, base);
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, (2000.0 + d.heavySpeed) / 2.0, l.maxSpeed);
    // Slower drawing speed is never exceeded.
    l = d.curveLimitsAt(0.55, 650, base);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 650.0, l.maxSpeed);
    // NaN load falls back to heavySpeed.
    l = d.curveLimitsAt(std::nan(""), 2000, base);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, d.heavySpeed, l.maxSpeed);
}

int main(int, char **) {
    UNITY_BEGIN();
    RUN_TEST(test_curve_limits_cruise_at_light_load_with_gentle_ramp);
    RUN_TEST(test_straight_join_keeps_full_speed);
    RUN_TEST(test_corner_drops_to_start_speed);
    RUN_TEST(test_bend_limits_the_speed_jump);
    RUN_TEST(test_zero_length_line_gives_start_speed);
    RUN_TEST(test_line_starts_and_ends_slowly);
    RUN_TEST(test_ramp_respects_acceleration);
    RUN_TEST(test_ramp_has_no_speed_jumps);
    RUN_TEST(test_ramp_stays_in_range_outside_the_line);
    RUN_TEST(test_short_line_never_reaches_full_speed);
    RUN_TEST(test_full_speed_entry_and_exit_carry_through);
    RUN_TEST(test_slow_drawing_speed_is_never_exceeded);
    RUN_TEST(test_ramp_limits);
    RUN_TEST(test_load_speed_limit);
    RUN_TEST(test_custom_load_speed_limit);
    RUN_TEST(test_invalid_load_limits);
    RUN_TEST(test_load_ramp_caps_follow_the_load);
    RUN_TEST(test_load_ramp_keeps_a_straight_path_at_the_drawing_limits);
    RUN_TEST(test_load_ramp_scales_with_the_net_fraction);
    RUN_TEST(test_load_ramp_never_exceeds_the_drawing_speed);
    RUN_TEST(test_load_ramp_never_slows_the_drawing_limits);
    RUN_TEST(test_load_ramp_takes_bad_values_as_the_slow_case);
    RUN_TEST(test_net_fraction_of_a_zig_zag);
    RUN_TEST(test_net_fraction_of_long_and_straight_lines);
    RUN_TEST(test_invalid_load_ramps);
    RUN_TEST(test_stopping_steps);
    RUN_TEST(test_a_ramp_ends_at_the_start_speed_after_the_stopping_steps);
    return UNITY_END();
}
