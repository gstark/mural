#ifndef Kinematics_h
#define Kinematics_h

// Pure kinematic model for Mural (see KinematicModel.md). Kept free of Arduino
// headers so PlatformIO native tests can compile and verify it on the host.

namespace MuralKinematics {

constexpr int stepsPerRotation = 200 * 8; // 1/8 microstepping

// Geometry parameters:
// Effective diameter of the pulley+belts. Settable from the UI (see Movement::setPulleyDiameter);
// this is only the starting value. Use EStep calibration to refine it.
constexpr double defaultDiameter = 10.14926;         // [mm]
constexpr double mass_bot = 0.55;                    // Mass of the mural bot [kg].
constexpr double g_constant = 9.81;                  // Earth's gravitational acceleration constant [m/s^2].
constexpr double pulleyAxisDistance = 89.50;         // [mm] Distance between the two pulley axes.
constexpr double axesToCenterOfMass = 10.0;          // [mm] Distance from line connecting pulley axes to center of mass of bot (projected onto wall plane).
constexpr double belt_elongation_coefficient = 5e-5; // [m/N] elongation of the belts under force.
constexpr int HOME_Y_OFFSET_MM = 350;                // Y coordinate of mural home position in image coordinate system [mm].

// Margins used for transformations of the coordinate systems:
constexpr double safeYFraction = 0.25; // Top Margin: Image top to topDistance line.
constexpr double safeXFraction = 0.2;  // Left and right margin: from draw area boundaries to line from each pin straight down.

struct BeltLengths {
    int left;
    int right;
    double gamma;
    // Belt force as a fraction of the weight of the bot. It depends only on the belt angles.
    double leftLoad = 0.0;
    double rightLoad = 0.0;

    BeltLengths() : left(0), right(0), gamma(0.0) {}
    BeltLengths(int left, int right, double gamma = 0.0, double leftLoad = 0.0, double rightLoad = 0.0)
        : left(left), right(right), gamma(gamma), leftLoad(leftLoad), rightLoad(rightLoad) {}
};

class Kinematics {
private:
    int topDistance = -1;            // Distance between pins (d_pins) [mm].
    double diameter = defaultDiameter;
    double midPulleyToWall = 35.0;   // (Height) distance from mid of pulley to wall [mm].
    double axesToCom = axesToCenterOfMass; // [mm] Distance from line connecting pulley axes to center of mass.
    double circumference = 0.0;      // = diameter * pi [mm].
    // Derived from diameter by updatePulleyGeometry(). q = diameter / (2 * sqrt(2)) is the offset of each
    // belt tangent point from its pulley center, in both x and y.
    double d_t = 0.0;                // [mm] Distance of tangent points, where belts touch the pulleys. = axis distance - 2q.
    double d_p = 0.0;                // [mm] Distance from Q to center of pen. = q.
    double d_m = 0.0;                // [mm] Distance from line connecting tangent points to center of mass of bot (projected onto wall plane).
    double minSafeY = 0.0;
    double minSafeXOffset = 0.0;
    double width = 0.0;              // Width of the drawing area [mm].
    double gamma_last_position = 0.0; // [rad] Last known inclination of the mural bot.

    void updatePulleyGeometry();
    void getLeftTangentPoint(double frameX, double frameY, double gamma, double &x_PL, double &y_PL) const;
    void getRightTangentPoint(double frameX, double frameY, double gamma, double &x_PR, double &y_PR) const;
    void getBeltAngles(double frameX, double frameY, double gamma, double &phi_L, double &phi_R) const;
    void getBeltForces(double phi_L, double phi_R, double &F_L, double &F_R) const;
    double solveTorqueEquilibrium(double phi_L, double phi_R, double F_L, double F_R, double gamma_init) const;
    double getDilationCorrectedBeltLength(double belt_length, double F_belt) const;

public:
    explicit Kinematics(double midPulleyToWallMm = 35.0,
                        double pulleyDiameterMm = defaultDiameter,
                        double axesToCenterOfMassMm = axesToCenterOfMass);

    void setTopDistance(int distance);
    void setPulleyDiameter(double diameterMm);
    void setMidPulleyToWall(double mm);
    void setAxesToCenterOfMass(double mm);
    void resetGamma(double gamma = 0.0);

    int getTopDistance() const { return topDistance; }
    double getPulleyDiameter() const { return diameter; }
    double getCircumference() const { return circumference; }
    double getDt() const { return d_t; }
    double getDp() const { return d_p; }
    double getDm() const { return d_m; }
    double getMinSafeXOffset() const { return minSafeXOffset; }
    double getMinSafeY() const { return minSafeY; }
    double getWidth() const { return width; }
    double getLastGamma() const { return gamma_last_position; }

    BeltLengths getBeltLengths(double x, double y);
    // The larger of the two belt loads at (x, y), as a fraction of the weight of the bot. It takes
    // the tilt of the last position and does not run the tilt solver, so it is fast and changes
    // no state. Far from the last position the result is off by about 0.01.
    double getMaxBeltLoad(double x, double y) const;
};

} // namespace MuralKinematics

#endif
