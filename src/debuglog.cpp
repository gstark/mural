#include "debuglog.h"
#include <stdarg.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>

namespace {
    DebugLog::Entry ring[DebugLog::CAPACITY];
    uint32_t nextSeq = 1;           // seq of the next entry; entries hold seq >= 1
    SemaphoreHandle_t lock = nullptr;
}

void DebugLog::begin() {
    if (!lock) {
        lock = xSemaphoreCreateMutex();
    }
}

void DebugLog::log(const char *fmt, ...) {
    char msg[sizeof(Entry::msg)];
    va_list args;
    va_start(args, fmt);
    vsnprintf(msg, sizeof(msg), fmt, args);
    va_end(args);

    const uint32_t ms = millis();
    Serial.printf("[%7lu] %s\n", (unsigned long)ms, msg);

    if (!lock || xSemaphoreTake(lock, pdMS_TO_TICKS(20)) != pdTRUE) {
        return;     // keep the Serial line even if the buffer is busy
    }
    Entry &e = ring[nextSeq % CAPACITY];
    e.seq = nextSeq++;
    e.ms = ms;
    strncpy(e.msg, msg, sizeof(e.msg));
    e.msg[sizeof(e.msg) - 1] = '\0';
    xSemaphoreGive(lock);
}

int DebugLog::copySince(uint32_t since, Entry *out, int maxEntries) {
    if (!lock || xSemaphoreTake(lock, pdMS_TO_TICKS(50)) != pdTRUE) {
        return 0;
    }
    uint32_t first = nextSeq > (uint32_t)CAPACITY ? nextSeq - CAPACITY : 1;
    if (since + 1 > first) {
        first = since + 1;
    }
    int n = 0;
    for (uint32_t seq = first; seq < nextSeq && n < maxEntries; seq++) {
        out[n++] = ring[seq % CAPACITY];
    }
    xSemaphoreGive(lock);
    return n;
}

uint32_t DebugLog::lastSeq() {
    return nextSeq - 1;
}
