#ifndef Pen_h
#define Pen_h
#include <ESP32Servo.h>
#include <Preferences.h>
const int RETRACT_DISTANCE = 20;
class Pen {
    private:
    Servo *servo;
    int penDistance = -1;
    int slowSpeedDegPerSec = 90;
    int currentPosition = 90;
    Preferences preferences;
    public:
    Pen();
    void setRawValue(int rawValue);
    void setPenDistance(int value);    // Also saves it, so the UI can offer it after a restart.
    int getSavedPenDistance();         // -1 when none was ever set.
    void slowUp();
    void slowDown();
    bool isDown();
};
#endif