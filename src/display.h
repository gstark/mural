#ifndef Display_h
#define Display_h
#include <Adafruit_SSD1306.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <freertos/task.h>

class Display {
    private:
    Adafruit_SSD1306 *display;
    String ip;
    // One write of the screen takes tens of ms on I2C. loop() makes the steps, so during a drawing
    // a task on the other core writes the screen. lock: only one writer of the screen at a time.
    SemaphoreHandle_t lock;
    TaskHandle_t drawingTask;
    // The drawing screen that the task writes next. loop() sets it under pendingMux.
    portMUX_TYPE pendingMux = portMUX_INITIALIZER_UNLOCKED;
    bool drawingPending = false;
    int pendingProgress = 0;
    char pendingCommand[32] = "";
    void drawLines(String lines[], int n);
    void drawDrawing(int progress, const char *command);
    static void drawingTaskLoop(void *self);
    public:
    Display();
    void showStarting();
    void showConnecting();
    void showHotspot();
    void showHotspotReady(String ipAddress);
    void showConnected(String ipAddress);
    void showCalibration(double x, double y);
    // A progress bar and the command that Mural does now. It returns at once: the task writes it.
    void showDrawing(int progress, const char *command);
    void showNoCard();
    void showFormatCountdown(int secondsLeft);
    void showFormatting();
};
#endif
