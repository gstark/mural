#ifndef Display_h
#define Display_h
#include <Adafruit_GFX.h>

class Display {
    private:
    Adafruit_GFX *gfx;
    String ip;
    void clear();
    void flush();
    void drawLines(String lines[], int n);
    public:
    Display();
    void showStarting();
    void showConnecting();
    void showHotspot();
    void showHotspotReady(String ipAddress);
    void showConnected(String ipAddress);
    void showCalibration(double x, double y);
    void showDrawing(int progress);
    void showNoCard();
    void showFormatCountdown(int secondsLeft);
    void showFormatting();
};
#endif
