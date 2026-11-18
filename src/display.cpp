#include "display.h"
#include "pins.h"
#include <stdexcept>

#ifdef DISPLAY_TS24
#include <SPI.h>
#ifdef TS24_ST7789
#include <Adafruit_ST7789.h>
#else
#include <Adafruit_ILI9341.h>
#endif

namespace {
    constexpr int TEXT_SIZE = 2;
    constexpr uint16_t FOREGROUND = 0xFFFF;
    constexpr uint16_t BACKGROUND = 0x0000;
    constexpr uint16_t BAR_COLOR = 0x001F;      // blue, so white label text shows on both halves
    constexpr uint16_t LABEL_COLOR = FOREGROUND;

    SPIClass lcdSpi(HSPI);                      // the SD card uses the default SPI bus
#ifdef TS24_ST7789
    Adafruit_ST7789 *panel;
#else
    Adafruit_ILI9341 *panel;
#endif
}
#else
#include <Adafruit_SSD1306.h>

namespace {
    constexpr int TEXT_SIZE = 1;
    constexpr uint16_t FOREGROUND = SSD1306_WHITE;
    constexpr uint16_t BACKGROUND = SSD1306_BLACK;
    constexpr uint16_t BAR_COLOR = SSD1306_WHITE;
    constexpr uint16_t LABEL_COLOR = SSD1306_INVERSE;

    Adafruit_SSD1306 *panel;
}
#endif

namespace {
    constexpr int TEXT_HEIGHT = 8 * TEXT_SIZE;
    constexpr int MAX_BAR_HEIGHT = 48;
}

Display::Display() {
#ifdef DISPLAY_TS24
    pinMode(LCD_BACKLIGHT_PIN, OUTPUT);
    digitalWrite(LCD_BACKLIGHT_PIN, HIGH);
    lcdSpi.begin(LCD_SCK_PIN, LCD_MISO_PIN, LCD_MOSI_PIN, -1);
#ifdef TS24_ST7789
    panel = new Adafruit_ST7789(&lcdSpi, LCD_CS_PIN, LCD_DC_PIN, LCD_RST_PIN);
    panel->init(240, 320);
#else
    panel = new Adafruit_ILI9341(&lcdSpi, LCD_DC_PIN, LCD_CS_PIN, LCD_RST_PIN);
    panel->begin();
#endif
    // RDDID (0x04). An ST7789 answers 85 85 52. If the screen stays blank, this tells which
    // controller the TS24 has.
    Serial.printf("TS24 RDDID: %02x %02x %02x\n",
                  panel->readcommand8(0x04, 1), panel->readcommand8(0x04, 2), panel->readcommand8(0x04, 3));
    panel->setRotation(1);
#else
    auto i2c_valid = Wire.begin(DISPLAY_SDA_PIN, DISPLAY_SCL_PIN);
    Serial.printf("I2C changed OK to pins %d and %d: %d\n", DISPLAY_SDA_PIN, DISPLAY_SCL_PIN, i2c_valid);
    panel = new Adafruit_SSD1306(128, 32, &Wire, -1);
    if (!panel->begin(SSD1306_SWITCHCAPVCC, 0x3C)) {
        Serial.println(F("SSD1306 allocation failed"));
        throw std::invalid_argument("not ready");
    }
    panel->setRotation(0);
#endif
    gfx = panel;
    gfx->setTextSize(TEXT_SIZE);
    gfx->setTextColor(FOREGROUND);
    clear();
    flush();
}

void Display::clear() {
#ifdef DISPLAY_TS24
    panel->fillScreen(BACKGROUND);
#else
    panel->clearDisplay();
#endif
}

void Display::flush() {
#ifndef DISPLAY_TS24
    panel->display();
#endif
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
