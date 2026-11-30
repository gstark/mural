#include "motionprofile.h"
#include <unity.h>
#include <cmath>

using namespace MotionProfile;

void setUp() {}
void tearDown() {}

void test_straight_join_keeps_full_speed() {
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 650.0, junctionSpeed(650, 1, 0, 5, 0));
    // A bend of 5 degrees changes the speed vector by 2 * 650 * sin(2.5 deg) = 57 < START_SPEED.
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 650.0, junctionSpeed(650, 1, 0, std::cos(0.0873), std::sin(0.0873)));
}

void test_corner_drops_to_start_speed() {
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, START_SPEED, junctionSpeed(650, 1, 0, 0, 1));    // 90 degrees
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, START_SPEED, junctionSpeed(650, 1, 0, -1, 0));   // reversal
}

void test_bend_limits_the_speed_jump() {
    // 30 degrees: v * 2 sin(15 deg) must equal START_SPEED.
    const double v = junctionSpeed(650, 1, 0, std::cos(M_PI / 6), std::sin(M_PI / 6));
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, START_SPEED, v * 2.0 * std::sin(M_PI / 12));
    TEST_ASSERT_TRUE(v > START_SPEED && v < 650.0);
}

void test_zero_length_line_gives_start_speed() {
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, START_SPEED, junctionSpeed(650, 0, 0, 1, 0));
}

void test_line_starts_and_ends_slowly() {
    const double L = 2000;   // steps
    // The first segment runs at the entry speed, the last at the exit speed.
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, START_SPEED, segmentSpeed(650, START_SPEED, START_SPEED, L, 0, 50));
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, START_SPEED, segmentSpeed(650, START_SPEED, START_SPEED, L, 1950, 2000));
    // The middle runs at full speed.
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 650.0, segmentSpeed(650, START_SPEED, START_SPEED, L, 1000, 1050));
}

void test_ramp_respects_acceleration() {
    const double L = 2000;
    double previous = segmentSpeed(650, START_SPEED, START_SPEED, L, 0, 50);
    for (double s = 50; s + 50 <= L; s += 50) {
        const double v = segmentSpeed(650, START_SPEED, START_SPEED, L, s, s + 50);
        // v^2 changes by at most 2 a ds between segments 50 steps apart.
        TEST_ASSERT_TRUE(std::fabs(v * v - previous * previous) <= 2.0 * ACCELERATION * 50.0 + 1e-6);
        previous = v;
    }
}

void test_short_line_never_reaches_full_speed() {
    // 2 mm at 50 steps/mm: the ramps meet in the middle.
    const double v = segmentSpeed(650, START_SPEED, START_SPEED, 100, 50, 50);
    TEST_ASSERT_TRUE(v < 650.0);
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, std::sqrt(START_SPEED * START_SPEED + 2.0 * ACCELERATION * 50.0), v);
}

void test_full_speed_entry_and_exit_carry_through() {
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 650.0, segmentSpeed(650, 650, 650, 50, 0, 50));
}

void test_slow_drawing_speed_is_never_exceeded() {
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 100.0, segmentSpeed(100, START_SPEED, START_SPEED, 2000, 1000, 1050));
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 100.0, junctionSpeed(100, 1, 0, 1, 0));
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
    // The measured slips are above the limit, the measured good runs at or below it.
    TEST_ASSERT_TRUE(626.0 > loadSpeedLimit(0.99));
    TEST_ASSERT_TRUE(418.0 > loadSpeedLimit(1.00));
    TEST_ASSERT_TRUE(279.0 > loadSpeedLimit(1.00) - 10.0);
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
    RUN_TEST(test_short_line_never_reaches_full_speed);
    RUN_TEST(test_full_speed_entry_and_exit_carry_through);
    RUN_TEST(test_slow_drawing_speed_is_never_exceeded);
    RUN_TEST(test_load_speed_limit);
    RUN_TEST(test_custom_load_speed_limit);
    RUN_TEST(test_invalid_load_limits);
    return UNITY_END();
}
