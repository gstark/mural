#ifndef Display_h
#define Display_h
#include <Adafruit_SSD1306.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>

// The show* methods only store the screen and return at once. A task on core 0 writes it to the
// OLED. One write takes tens of ms on I2C, and loop() on core 1 makes the steps, so a write there
// would stop the motors. The web server task also must not wait for it.
class Display {
    private:
    static constexpr int TEXT_LEN = 32;
    struct Screen {
        bool drawing = false;          // a progress bar and a command, not lines of text
        int progress = 0;
        char lines[2][TEXT_LEN] = {};  // text screens: 1 or 2 lines. Drawing screen: the command.
        int lineCount = 0;
        bool withLastCommand = false;  // add a line with the last command from the web UI
        bool blink = false;            // alternate normal and inverse video at 1 Hz
    };
    Adafruit_SSD1306 *display;
    TaskHandle_t task;
    portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;   // guards the 3 fields below
    Screen screen;
    char lastCommand[TEXT_LEN] = "";
    bool pending = false;
    void show(const String &line1, const String &line2, bool withLastCommand);
    void drawLines(const char *lines[], int n);
    void drawDrawing(int progress, const char *command);
    static void taskLoop(void *self);
    public:
    Display();
    void showStarting();
    void showConnecting();
    void showHotspot();
    void showHotspotReady(String ipAddress);
    void showConnected(String ipAddress);
    void showCalibration(double x, double y);
    // A progress bar and the command that Mural does now. The command text can have one '\n'.
    void showDrawing(int progress, const char *command);
    // Custom 1- or 2-line prompt from the web UI (e.g. pen swap). When blink is true, alternates
    // normal and inverse video at 1 Hz until replaced by another screen.
    void showPrompt(const String &line1, const String &line2, bool blink = false);
    void showNoCard();
    void showFormatCountdown(int secondsLeft);
    void showFormatting();
    // The last command from the web UI. The ready and calibration screens show it on their last line.
    void setLastCommand(const String &text);
};
#endif
