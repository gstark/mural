#include "sdcard.h"
#include "board.h"
#include <SPI.h>
#include <SD.h>
#include <sd_diskio.h>

namespace {
    constexpr uint32_t SD_FREQUENCY = 20000000;
    constexpr uint8_t SD_MAX_OPEN_FILES = 12;
    constexpr int FORMAT_COUNTDOWN_SECONDS = 10;

    constexpr int NO_CARD_NOTICE_MS = 2000;

    bool continueWithNoCard(Display *display) {
        Serial.println("No SD card: continuing without it");
        display->showNoCard();
        delay(NO_CARD_NOTICE_MS);
        return false;
    }
}

bool initSdCard(Display *display) {
    SPI.begin(SD_SCK_PIN, SD_MISO_PIN, SD_MOSI_PIN, SD_CS_PIN);

    if (SD.begin(SD_CS_PIN, SPI, SD_FREQUENCY, "/sd", SD_MAX_OPEN_FILES, false)) {
        return true;
    }

    // SD.begin() doesn't say whether the card is missing or just needs
    // formatting, since it resets its driver state on any mount failure.
    // Probe the hardware directly to tell those two cases apart.
    uint8_t pdrv = sdcard_init(SD_CS_PIN, &SPI, SD_FREQUENCY);
    if (pdrv == 0xFF) {
        return continueWithNoCard(display);
    }
    sdcard_uninit(pdrv);

    for (int secondsLeft = FORMAT_COUNTDOWN_SECONDS; secondsLeft > 0; secondsLeft--) {
        display->showFormatCountdown(secondsLeft);
        delay(1000);
    }

    display->showFormatting();

    if (!SD.begin(SD_CS_PIN, SPI, SD_FREQUENCY, "/sd", SD_MAX_OPEN_FILES, true)) {
        return continueWithNoCard(display);
    }
    return true;
}

bool sdCardMounted() {
    return SD.cardType() != CARD_NONE;
}
