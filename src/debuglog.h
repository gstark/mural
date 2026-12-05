#ifndef DebugLog_h
#define DebugLog_h
#include <Arduino.h>

// Debug log: every line goes to Serial and into a small in-memory ring buffer that the web UI
// reads through GET /debug. Safe to call from loop() and from the async web server task.
// Do not call it once per step or per drawing segment: Serial output takes time.
namespace DebugLog {
    struct Entry {
        uint32_t seq;
        uint32_t ms;
        char msg[120];
    };

    constexpr int CAPACITY = 100;

    void begin();
    void log(const char *fmt, ...) __attribute__((format(printf, 1, 2)));

    // Copies the entries with seq > since into out (oldest first). Returns how many were copied.
    int copySince(uint32_t since, Entry *out, int maxEntries);
    uint32_t lastSeq();
}

#define dlog(...) DebugLog::log(__VA_ARGS__)

#endif
