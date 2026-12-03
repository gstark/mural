#include "motionprofile.h"
#include <unity.h>
#include <cmath>

using namespace MotionProfile;

void setUp() {}
void tearDown() {}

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

int main(int, char **) {
    UNITY_BEGIN();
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
    return UNITY_END();
}
