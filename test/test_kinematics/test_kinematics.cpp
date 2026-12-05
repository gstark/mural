#include "kinematics.h"
#include <unity.h>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <string>

using MuralKinematics::BeltLengths;
using MuralKinematics::Kinematics;

void setUp() {}
void tearDown() {}

void test_shared_kinematics_vectors() {
    std::ifstream file("test/kinematics_vectors.csv");
    TEST_ASSERT_TRUE_MESSAGE(file.is_open(), "Could not open test/kinematics_vectors.csv");

    Kinematics k;
    std::string line;
    int rowCount = 0;

    while (std::getline(file, line)) {
        if (line.empty() || line[0] == '#') continue;

        int topDistance = 0;
        double pulleyDiameter = 0.0;
        double midPulleyToWall = 0.0;
        int resetGamma = 0;
        double x = 0.0;
        double y = 0.0;
        int expectedLeft = 0;
        int expectedRight = 0;
        double expectedGamma = 0.0;

        const int parsed = std::sscanf(
            line.c_str(),
            "%d,%lf,%lf,%d,%lf,%lf,%d,%d,%lf",
            &topDistance, &pulleyDiameter, &midPulleyToWall, &resetGamma,
            &x, &y, &expectedLeft, &expectedRight, &expectedGamma
        );
        TEST_ASSERT_EQUAL_INT_MESSAGE(9, parsed, line.c_str());

        if (resetGamma) {
            k.setTopDistance(topDistance);
            k.setPulleyDiameter(pulleyDiameter);
            k.setMidPulleyToWall(midPulleyToWall);
            k.resetGamma(0.0);
        }

        const BeltLengths actual = k.getBeltLengths(x, y);
        char msg[160];
        std::snprintf(msg, sizeof(msg), "row %d (%.1f, %.1f): got L=%d R=%d g=%.6f",
                      rowCount + 1, x, y, actual.left, actual.right, actual.gamma);
        TEST_ASSERT_EQUAL_INT_MESSAGE(expectedLeft, actual.left, msg);
        TEST_ASSERT_EQUAL_INT_MESSAGE(expectedRight, actual.right, msg);
        TEST_ASSERT_DOUBLE_WITHIN_MESSAGE(1e-5, expectedGamma, actual.gamma, msg);
        rowCount++;
    }

    TEST_ASSERT_GREATER_THAN_INT(0, rowCount);
}

void test_centerline_symmetry() {
    Kinematics k(35.0, MuralKinematics::defaultDiameter);
    k.setTopDistance(1000);
    const double centerX = k.getWidth() / 2.0;

    for (double y : {0.0, 200.0, 350.0, 600.0}) {
        k.resetGamma(0.0);
        const BeltLengths r = k.getBeltLengths(centerX, y);
        TEST_ASSERT_EQUAL_INT(r.left, r.right);
        TEST_ASSERT_DOUBLE_WITHIN(1e-6, 0.0, r.gamma);
    }
}

void test_mirror_symmetry() {
    Kinematics kLeft(29.5, MuralKinematics::defaultDiameter);
    kLeft.setTopDistance(1200);
    Kinematics kRight(29.5, MuralKinematics::defaultDiameter);
    kRight.setTopDistance(1200);

    const double width = kLeft.getWidth();
    const BeltLengths a = kLeft.getBeltLengths(120.0, 250.0);
    const BeltLengths b = kRight.getBeltLengths(width - 120.0, 250.0);

    TEST_ASSERT_EQUAL_INT(a.left, b.right);
    TEST_ASSERT_EQUAL_INT(a.right, b.left);
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, -a.gamma, b.gamma);
}

void test_larger_pulley_means_fewer_steps() {
    Kinematics smallPulley(35.0, 10.0);
    smallPulley.setTopDistance(1000);
    Kinematics bigPulley(35.0, 12.0);
    bigPulley.setTopDistance(1000);

    const BeltLengths a = smallPulley.getBeltLengths(300.0, 350.0);
    const BeltLengths b = bigPulley.getBeltLengths(300.0, 350.0);

    TEST_ASSERT_GREATER_THAN_INT(b.left, a.left);
    TEST_ASSERT_GREATER_THAN_INT(b.right, a.right);
}

void test_belt_loads_follow_the_belt_angles() {
    // Top edge of square 8 at 1219 mm: the right belt carries about the full weight near x 450.
    Kinematics k(29.5, MuralKinematics::defaultDiameter);
    k.setTopDistance(1219);
    const MuralKinematics::BeltLengths atSlip = k.getBeltLengths(450.0, 57.4);
    TEST_ASSERT_DOUBLE_WITHIN(0.05, 1.00, atSlip.rightLoad);
    TEST_ASSERT_TRUE(atSlip.leftLoad < atSlip.rightLoad);
    // Top-left corner of the same square: the right belt carries much less.
    k.resetGamma();
    const MuralKinematics::BeltLengths corner = k.getBeltLengths(73.1, 57.4);
    TEST_ASSERT_DOUBLE_WITHIN(0.05, 0.70, corner.rightLoad);
    // On the centre line both belts carry the same load.
    k.resetGamma();
    const MuralKinematics::BeltLengths centre = k.getBeltLengths(k.getWidth() / 2.0, 350.0);
    TEST_ASSERT_DOUBLE_WITHIN(0.01, centre.leftLoad, centre.rightLoad);
}

void test_max_belt_load_needs_no_solver() {
    Kinematics k(35.0, MuralKinematics::defaultDiameter);
    k.setTopDistance(1219);
    // At the last position it is the larger load of getBeltLengths(). The solver takes its loads
    // one tilt step before the end, so the two differ a little.
    const MuralKinematics::BeltLengths here = k.getBeltLengths(125.0, 710.0);
    const double gamma = k.getLastGamma();
    TEST_ASSERT_DOUBLE_WITHIN(1e-3, std::fmax(here.leftLoad, here.rightLoad), k.getMaxBeltLoad(125.0, 710.0));
    // A look at other points changes no state.
    const double farLoad = k.getMaxBeltLoad(606.0, 260.0);
    const double homeLoad = k.getMaxBeltLoad(365.7, 350.0);
    TEST_ASSERT_DOUBLE_WITHIN(1e-12, gamma, k.getLastGamma());
    // Far from the last position the tilt is off, and the load is still close to the solved one.
    const MuralKinematics::BeltLengths farSolved = k.getBeltLengths(606.0, 260.0);
    TEST_ASSERT_DOUBLE_WITHIN(0.02, std::fmax(farSolved.leftLoad, farSolved.rightLoad), farLoad);
    const MuralKinematics::BeltLengths homeSolved = k.getBeltLengths(365.7, 350.0);
    TEST_ASSERT_DOUBLE_WITHIN(0.02, std::fmax(homeSolved.leftLoad, homeSolved.rightLoad), homeLoad);
}

int main() {
    UNITY_BEGIN();
    RUN_TEST(test_shared_kinematics_vectors);
    RUN_TEST(test_centerline_symmetry);
    RUN_TEST(test_mirror_symmetry);
    RUN_TEST(test_larger_pulley_means_fewer_steps);
    RUN_TEST(test_belt_loads_follow_the_belt_angles);
    RUN_TEST(test_max_belt_load_needs_no_solver);
    return UNITY_END();
}
