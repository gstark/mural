#include "cubiccurve.h"
#include <unity.h>
#include <cmath>

using namespace CubicCurve;

void setUp() {}
void tearDown() {}

void test_straight_line_cubic() {
    Bezier b{0, 0, 10, 0, 20, 0, 30, 0};
    TEST_ASSERT_DOUBLE_WITHIN(1e-4, 30.0, b.arcLength());
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 0.0, b.curvatureAt(0.5));
    Vec2 mid = b.pointAt(0.5);
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, 15.0, mid.x);
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, 0.0, mid.y);
}

void test_quarter_circle_arc_length_and_curvature() {
    // Standard cubic Bezier approximation to a quarter circle of radius R = 20 mm.
    const double R = 20.0;
    const double k = 0.5522847498;
    Bezier b{R, 0, R, R * k, R * k, R, 0, R};
    const double expectedLen = 0.5 * M_PI * R;
    TEST_ASSERT_DOUBLE_WITHIN(0.05, expectedLen, b.arcLength());
    // Curvature of circle of radius 20 mm is 1/20 = 0.05 mm^-1.
    TEST_ASSERT_DOUBLE_WITHIN(0.002, 1.0 / R, b.curvatureAt(0.5));

    // Start tangent points +y; end tangent points -x.
    const Vec2 st = b.startTangent();
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, 0.0, st.x);
    TEST_ASSERT_TRUE(st.y > 0.0);
    const Vec2 et = b.endTangent();
    TEST_ASSERT_TRUE(et.x < 0.0);
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, 0.0, et.y);
}

void test_collapsed_handle_tangents() {
    Bezier b{0, 0, 0, 0, 10, 10, 20, 0};
    const Vec2 st = b.startTangent();
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, 10.0, st.x);
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, 10.0, st.y);
}

void test_curvature_speed_limit_scales_with_radius() {
    MotionProfile::RampLimits lim;
    lim.startSpeed = 400.0;
    lim.acceleration = 16000.0;
    const double spm = 50.0;

    // Gentle curve (R = 50 mm, kappa = 0.02) stays at full speed 1500.
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, 1500.0, curvatureSpeedLimit(0.02, spm, 1500.0, lim));
    // Tight curl (R = 1 mm, kappa = 1.0): sqrt(16000 * 50 / 1) = 894.4 steps/s.
    TEST_ASSERT_DOUBLE_WITHIN(1.0, std::sqrt(16000.0 * 50.0), curvatureSpeedLimit(1.0, spm, 1500.0, lim));
    // Very tight hairpin (kappa = 10.0) clamps down to startSpeed.
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, 400.0, curvatureSpeedLimit(10.0, spm, 1500.0, lim));
}

void test_adaptive_step_shrinks_on_tight_curves() {
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, 1.0, adaptiveStepMm(0.01));
    TEST_ASSERT_TRUE(adaptiveStepMm(1.0) < 0.7);
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, 0.25, adaptiveStepMm(20.0));
}

void test_profile_slows_into_tight_middle_bend_and_respects_acceleration() {
    // U-turn Bezier with a tight bend near the midpoint.
    Bezier b{0, 0, 0, 25, 4, 25, 4, 0};
    MotionProfile::RampLimits lim;
    lim.startSpeed = 400.0;
    lim.acceleration = 16000.0;
    const double spm = 50.0;

    Profile p;
    p.build(b, spm, 1500.0, 1500.0, 1500.0, lim);
    TEST_ASSERT_TRUE(p.totalLengthMm > 35.0f);

    // Midpoint is much slower than entry/exit cruise due to high curvature.
    const float vMid = p.speedAtArcLength(p.totalLengthMm * 0.5);
    const float vStart = p.speedAtArcLength(0.0);
    TEST_ASSERT_TRUE(vMid < 1000.0f);
    TEST_ASSERT_TRUE(vMid < vStart);

    // Every adjacent knot pair must respect v^2 difference <= 2 a ds_steps.
    for (int i = 1; i < Profile::KNOTS; i++) {
        const double dsSteps = (p.arcS[i] - p.arcS[i - 1]) * spm;
        const double dv2 = std::fabs(double(p.speed[i]) * p.speed[i] - double(p.speed[i - 1]) * p.speed[i - 1]);
        TEST_ASSERT_TRUE(dv2 <= 2.0 * lim.acceleration * dsSteps + 50.0);
    }
}

void test_profile_arc_length_stepping_reaches_exact_end() {
    const double R = 15.0;
    const double k = 0.5522847498;
    Bezier b{R, 0, R, R * k, R * k, R, 0, R};
    MotionProfile::RampLimits lim;

    Profile p;
    p.build(b, 50.0, 1200.0, 400.0, 400.0, lim);

    double s = 0.0;
    int hops = 0;
    while (s < double(p.totalLengthMm) - 1e-6 && hops < 500) {
        const double next = p.nextArcLength(s);
        TEST_ASSERT_TRUE(next > s);
        const Vec2 pt = p.pointAtArcLength(next);
        // Every sampled point stays on the quarter circle of radius R within 0.05 mm.
        TEST_ASSERT_DOUBLE_WITHIN(0.05, R, std::hypot(pt.x, pt.y));
        s = next;
        hops++;
    }
    TEST_ASSERT_DOUBLE_WITHIN(1e-5, double(p.totalLengthMm), s);
    const Vec2 endPt = p.pointAtArcLength(s);
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, 0.0, endPt.x);
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, R, endPt.y);
}

void test_profile_restart_and_stop_soon() {
    Bezier b{0, 0, 20, 10, 40, 10, 60, 0};
    MotionProfile::RampLimits lim;
    lim.startSpeed = 400.0;
    lim.acceleration = 16000.0;

    Profile p;
    p.build(b, 50.0, 1500.0, 400.0, 400.0, lim);
    const float fullLen = p.totalLengthMm;

    // Restart from middle drops local speed to startSpeed and ramps back up.
    p.restartFrom(fullLen * 0.4);
    TEST_ASSERT_FLOAT_WITHIN(1.0f, 400.0f, p.speedAtArcLength(fullLen * 0.4));
    TEST_ASSERT_TRUE(p.speedAtArcLength(fullLen * 0.65) > 800.0f);

    // Stop soon truncates totalLengthMm and brings end speed to startSpeed.
    p.stopSoonFrom(fullLen * 0.65);
    TEST_ASSERT_TRUE(p.totalLengthMm < fullLen);
    TEST_ASSERT_FLOAT_WITHIN(1.0f, 400.0f, p.speedAtArcLength(p.totalLengthMm));
}

int main() {
    UNITY_BEGIN();
    RUN_TEST(test_straight_line_cubic);
    RUN_TEST(test_quarter_circle_arc_length_and_curvature);
    RUN_TEST(test_collapsed_handle_tangents);
    RUN_TEST(test_curvature_speed_limit_scales_with_radius);
    RUN_TEST(test_adaptive_step_shrinks_on_tight_curves);
    RUN_TEST(test_profile_slows_into_tight_middle_bend_and_respects_acceleration);
    RUN_TEST(test_profile_arc_length_stepping_reaches_exact_end);
    RUN_TEST(test_profile_restart_and_stop_soon);
    return UNITY_END();
}
