#include "display.h"
#include "pins.h"
#include <Adafruit_SSD1306.h>

#define SCREEN_WIDTH 128
#define SCREEN_HEIGHT 32
#define TEXT_HEIGHT 8

Display::Display() {
    auto i2c_valid = Wire.begin(DISPLAY_SDA_PIN, DISPLAY_SCL_PIN);
    Serial.printf("I2C changed OK to pins %d and %d: %d\n", DISPLAY_SDA_PIN, DISPLAY_SCL_PIN, i2c_valid);
    display = new Adafruit_SSD1306(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);
    if (!display->begin(SSD1306_SWITCHCAPVCC, 0x3C)) {
        Serial.println(F("SSD1306 allocation failed"));
        throw std::invalid_argument("not ready");
    }
    display->setRotation(0);
    display->clearDisplay();
    display->setTextColor(WHITE);
    display->setTextSize(1);
    display->display();
    lock = xSemaphoreCreateMutex();
    // Core 0: loop() and the steps run on core 1.
    xTaskCreatePinnedToCore(drawingTaskLoop, "display", 4096, this, 1, &drawingTask, 0);
}

void Display::drawingTaskLoop(void *self) {
    auto *d = static_cast<Display *>(self);
    char command[sizeof(d->pendingCommand)];
    for (;;) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        xSemaphoreTake(d->lock, portMAX_DELAY);
        // Another screen that was shown after the notification clears drawingPending.
        portENTER_CRITICAL(&d->pendingMux);
        const bool pending = d->drawingPending;
        const int progress = d->pendingProgress;
        strlcpy(command, d->pendingCommand, sizeof(command));
        d->drawingPending = false;
        portEXIT_CRITICAL(&d->pendingMux);
        if (pending) d->drawDrawing(progress, command);
        xSemaphoreGive(d->lock);
        vTaskDelay(pdMS_TO_TICKS(100));   // at most 10 screens a second; the last one wins
    }
}

void Display::drawLines(String lines[], int n) {
    xSemaphoreTake(lock, portMAX_DELAY);
    // This screen replaces a drawing screen that the task did not write yet.
    portENTER_CRITICAL(&pendingMux);
    drawingPending = false;
    portEXIT_CRITICAL(&pendingMux);
    display->clearDisplay();
    int16_t x1, y1;
    uint16_t w, h;
    int zoneH = SCREEN_HEIGHT / n;
    for (int i = 0; i < n; i++) {
        int y = i * zoneH + (zoneH - TEXT_HEIGHT) / 2;
        display->getTextBounds(lines[i], 0, 0, &x1, &y1, &w, &h);
        display->setCursor((SCREEN_WIDTH - w) / 2, y);
        display->print(lines[i]);
    }
    display->display();
    xSemaphoreGive(lock);
}

void Display::showStarting() {
    String lines[] = {"Starting up..."};
    drawLines(lines, 1);
}

void Display::showConnecting() {
    String lines[] = {"Connecting", "to WiFi..."};
    drawLines(lines, 2);
}

void Display::showHotspot() {
    String lines[] = {"Connect to hotspot", "SSID: Mural"};
    drawLines(lines, 2);
}

void Display::showHotspotReady(String ipAddress) {
    ip = ipAddress;
    String lines[] = {"SSID: Mural", "http://" + ip};
    drawLines(lines, 2);
}

void Display::showConnected(String ipAddress) {
    ip = ipAddress;
    String lines[] = {ip, "http://mural.local"};
    drawLines(lines, 2);
}

void Display::showCalibration(double x, double y) {
    String lines[] = {"X:" + String(x, 1) + " Y:" + String(y, 1)};
    drawLines(lines, 1);
}

void Display::showNoCard() {
    String lines[] = {"NO CARD"};
    drawLines(lines, 1);
}

void Display::showFormatCountdown(int secondsLeft) {
    String lines[] = {"Formatting SD in", String(secondsLeft) + "s..."};
    drawLines(lines, 2);
}

void Display::showFormatting() {
    String lines[] = {"Formatting", "SD Card..."};
    drawLines(lines, 2);
}

void Display::showDrawing(int progress, const char *command) {
    portENTER_CRITICAL(&pendingMux);
    pendingProgress = progress;
    strlcpy(pendingCommand, command, sizeof(pendingCommand));
    drawingPending = true;
    portEXIT_CRITICAL(&pendingMux);
    xTaskNotifyGive(drawingTask);
}

// Top: a progress bar with the percent in it. Bottom: the command that Mural does now.
void Display::drawDrawing(int progress, const char *command) {
    display->clearDisplay();

    const int barHeight = 12;
    display->drawRect(0, 0, SCREEN_WIDTH, barHeight, WHITE);
    int fillWidth = (SCREEN_WIDTH - 2) * progress / 100;
    if (fillWidth > 0) {
        display->fillRect(1, 1, fillWidth, barHeight - 2, WHITE);
    }

    String label = String(progress) + "%";
    int16_t x1, y1;
    uint16_t w, h;
    display->getTextBounds(label, 0, 0, &x1, &y1, &w, &h);
    display->setCursor((SCREEN_WIDTH - w) / 2, (barHeight - h) / 2 - y1);
    display->setTextColor(INVERSE);
    display->print(label);
    display->setTextColor(WHITE);

    // Two lines of 21 characters. The command text breaks at its first '\n'.
    const char *newline = strchr(command, '\n');
    String first = newline ? String(command).substring(0, newline - command) : String(command);
    display->setCursor(0, 14);
    display->print(first);
    if (newline) {
        display->setCursor(0, 24);
        display->print(newline + 1);
    }

    display->display();
}
