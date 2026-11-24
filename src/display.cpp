#include "display.h"
#include "pins.h"
#include <stdexcept>

#include <Adafruit_SSD1306.h>

namespace {
    constexpr int TEXT_SIZE = 1;
    constexpr uint16_t FOREGROUND = SSD1306_WHITE;
    constexpr uint16_t BAR_COLOR = SSD1306_WHITE;
    constexpr uint16_t LABEL_COLOR = SSD1306_INVERSE;

    Adafruit_SSD1306 *panel;
}

namespace {
    constexpr int TEXT_HEIGHT = 8 * TEXT_SIZE;
    constexpr int MAX_BAR_HEIGHT = 48;
}

Display::Display() {
    auto i2c_valid = Wire.begin(DISPLAY_SDA_PIN, DISPLAY_SCL_PIN);
    Serial.printf("I2C changed OK to pins %d and %d: %d\n", DISPLAY_SDA_PIN, DISPLAY_SCL_PIN, i2c_valid);
    panel = new Adafruit_SSD1306(128, 32, &Wire, -1);
    if (!panel->begin(SSD1306_SWITCHCAPVCC, 0x3C)) {
        Serial.println(F("SSD1306 allocation failed"));
        throw std::invalid_argument("not ready");
    }
    panel->setRotation(0);
    gfx = panel;
    gfx->setTextSize(TEXT_SIZE);
    gfx->setTextColor(FOREGROUND);
    clear();
    flush();
}

void Display::clear() {
    panel->clearDisplay();
}

void Display::flush() {
    panel->display();
}

void Display::drawLines(String lines[], int n) {
    clear();
    int16_t x1, y1;
    uint16_t w, h;
    int zoneH = gfx->height() / n;
    for (int i = 0; i < n; i++) {
        int y = i * zoneH + (zoneH - TEXT_HEIGHT) / 2;
        gfx->getTextBounds(lines[i], 0, 0, &x1, &y1, &w, &h);
        gfx->setCursor((gfx->width() - w) / 2, y);
        gfx->print(lines[i]);
    }
    flush();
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

void Display::showDrawing(int progress) {
    clear();

    const int x = 8;
    const int width = gfx->width() - 16;
    const int height = min(gfx->height() - 16, MAX_BAR_HEIGHT);
    const int y = (gfx->height() - height) / 2;

    gfx->drawRect(x, y, width, height, FOREGROUND);

    int fillWidth = (width - 2) * progress / 100;
    if (fillWidth > 0) {
        gfx->fillRect(x + 1, y + 1, fillWidth, height - 2, BAR_COLOR);
    }

    String label = String(progress) + "%";
    int16_t x1, y1;
    uint16_t w, h;
    gfx->getTextBounds(label, 0, 0, &x1, &y1, &w, &h);
    gfx->setCursor(x + (width - w) / 2, y + (height - h) / 2 - y1);
    gfx->setTextColor(LABEL_COLOR);
    gfx->print(label);
    gfx->setTextColor(FOREGROUND);

    flush();
}
