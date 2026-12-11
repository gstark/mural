#include "kinematics.h"
#include <cmath>

namespace MuralKinematics {

namespace {
constexpr double kPi = 3.14159265358979323846;
}

Kinematics::Kinematics(double midPulleyToWallMm, double pulleyDiameterMm, double axesToCenterOfMassMm)
    : diameter(pulleyDiameterMm), midPulleyToWall(midPulleyToWallMm), axesToCom(axesToCenterOfMassMm) {
    updatePulleyGeometry();
}

void Kinematics::setTopDistance(int distance) {
    topDistance = distance;
    minSafeY = safeYFraction * topDistance;
    minSafeXOffset = safeXFraction * topDistance;
    width = topDistance - 2.0 * minSafeXOffset;
}

void Kinematics::setPulleyDiameter(double diameterMm) {
    diameter = diameterMm;
    updatePulleyGeometry();
}

void Kinematics::setMidPulleyToWall(double mm) {
    midPulleyToWall = mm;
}

void Kinematics::setAxesToCenterOfMass(double mm) {
    axesToCom = mm;
    updatePulleyGeometry();
}

void Kinematics::resetGamma(double gamma) {
    gamma_last_position = gamma;
}

void Kinematics::updatePulleyGeometry() {
    circumference = diameter * kPi;
    const double q = diameter / (2.0 * std::sqrt(2.0));
    d_t = pulleyAxisDistance - 2.0 * q;
    d_p = q;
    d_m = axesToCom + q;
}

void Kinematics::getLeftTangentPoint(const double frameX, const double frameY, const double gamma, double &x_PL, double &y_PL) const {
    const double s_L = d_t / 2.0;
    const double P_LX = s_L * std::cos(gamma) - d_p * std::sin(gamma);
    const double P_LY = s_L * std::sin(gamma) + d_p * std::cos(gamma);
    x_PL = frameX - P_LX;
    y_PL = frameY - P_LY;
}

void Kinematics::getRightTangentPoint(const double frameX, const double frameY, const double gamma, double &x_PR, double &y_PR) const {
    const double s_R = d_t / 2.0;
    const double P_RX = s_R * std::cos(gamma) + d_p * std::sin(gamma);
    const double P_RY = s_R * std::sin(gamma) - d_p * std::cos(gamma);
    x_PR = frameX + P_RX;
    y_PR = frameY + P_RY;
}

void Kinematics::getBeltAngles(const double frameX, const double frameY, const double gamma, double &phi_L, double &phi_R) const {
    double x_PL, y_PL;
    getLeftTangentPoint(frameX, frameY, gamma, x_PL, y_PL);
    phi_L = std::atan2(y_PL, x_PL);

    double x_PR, y_PR;
    getRightTangentPoint(frameX, frameY, gamma, x_PR, y_PR);
    phi_R = std::atan2(y_PR, topDistance - x_PR);
}

void Kinematics::getBeltForces(const double phi_L, const double phi_R, double &F_L, double &F_R) const {
    const double F_G = mass_bot * g_constant;
    F_R = F_G * std::cos(phi_L) / std::sin(phi_L + phi_R);
    F_L = F_G * std::cos(phi_R) / std::sin(phi_L + phi_R);
}

double Kinematics::solveTorqueEquilibrium(const double phi_L, const double phi_R, const double F_L, const double F_R, const double gamma_init) const {
    const double s_L = d_t / 2.0;
    const double s_R = d_t / 2.0;

    double gamma_best = 99999999;
    double T_delta_best = 99999999;

    constexpr double gamma_step = 0.20 * kPi / 180.0;
    constexpr double gamma_min = -90.0 * kPi / 180.0;
    constexpr double gamma_max = 90.0 * kPi / 180.0;
    constexpr double gamma_search_window = 2.0 * kPi / 180.0;
    const double F_G = mass_bot * g_constant;

    for (double gamma = gamma_init - gamma_search_window;
         gamma > gamma_min &&
         gamma < gamma_max &&
         gamma <= gamma_init + gamma_search_window;
         gamma += gamma_step) {
        const double alpha = phi_L - gamma;
        const double beta = phi_R + gamma;

        const double T_L = s_L * std::sin(alpha) * F_L;
        const double T_R = s_R * std::sin(beta) * F_R;

        const double s_m = d_m * std::tan(gamma);
        const double F_m = F_G * std::cos(gamma);
        const double T_m = s_m * F_m;

        const double T_delta = T_R - T_L + T_m;
        if (std::fabs(T_delta) < std::fabs(T_delta_best)) {
            T_delta_best = T_delta;
            gamma_best = gamma;
        } else {
            return gamma_best;
        }
    }

    return gamma_best;
}

double Kinematics::getDilationCorrectedBeltLength(double belt_length, double F_belt) const {
    const double elongation_factor = 1.0 + belt_elongation_coefficient * F_belt;
    return belt_length / elongation_factor;
}

BeltLengths Kinematics::getBeltLengths(const double x, const double y) {
    const double frameX = x + minSafeXOffset;
    const double frameY = y + minSafeY;

    double gamma = gamma_last_position;
    double phi_L = 0.0;
    double phi_R = 0.0;
    double F_L = 0.0;
    double F_R = 0.0;
    constexpr int solver_max_iterations = 20;
    constexpr double gamma_delta_termination = 0.25 / 180.0 * kPi;

    for (int i = 0; i < solver_max_iterations; i++) {
        getBeltAngles(frameX, frameY, gamma, phi_L, phi_R);
        getBeltForces(phi_L, phi_R, F_L, F_R);

        const double gamma_last = gamma;
        gamma = solveTorqueEquilibrium(phi_L, phi_R, F_L, F_R, gamma);
        if (std::fabs(gamma_last - gamma) < gamma_delta_termination) break;
    }
    gamma_last_position = gamma;

    double leftX, leftY;
    double rightX, rightY;
    getLeftTangentPoint(frameX, frameY, gamma, leftX, leftY);
    getRightTangentPoint(frameX, frameY, gamma, rightX, rightY);

    const double leftLegFlat = std::sqrt(leftX * leftX + leftY * leftY);
    const double rightLegFlat = std::sqrt((topDistance - rightX) * (topDistance - rightX) + rightY * rightY);

    double leftLeg = std::sqrt(leftLegFlat * leftLegFlat + midPulleyToWall * midPulleyToWall);
    double rightLeg = std::sqrt(rightLegFlat * rightLegFlat + midPulleyToWall * midPulleyToWall);

    leftLeg = getDilationCorrectedBeltLength(leftLeg, F_L);
    rightLeg = getDilationCorrectedBeltLength(rightLeg, F_R);

    const int leftLegSteps = static_cast<int>((leftLeg / circumference) * stepsPerRotation);
    const int rightLegSteps = static_cast<int>((rightLeg / circumference) * stepsPerRotation);

    const double F_G = mass_bot * g_constant;
    return BeltLengths(leftLegSteps, rightLegSteps, gamma, F_L / F_G, F_R / F_G);
}

double Kinematics::getMaxBeltLoad(const double x, const double y) const {
    double phi_L = 0.0;
    double phi_R = 0.0;
    double F_L = 0.0;
    double F_R = 0.0;
    getBeltAngles(x + minSafeXOffset, y + minSafeY, gamma_last_position, phi_L, phi_R);
    getBeltForces(phi_L, phi_R, F_L, F_R);
    return (F_L > F_R ? F_L : F_R) / (mass_bot * g_constant);
}

} // namespace MuralKinematics
