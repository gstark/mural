#ifndef CrashInfo_h
#define CrashInfo_h
#include <ESPAsyncWebServer.h>

// Why the board last restarted, and the core dump of the last crash.
//
// The ESP-IDF in the Arduino core writes a core dump into the "coredump" partition on a panic: a
// crash or a watchdog. The dump stays there over restarts until POST /coredumpErase.
// A power loss gives no dump. A dip that stops the 3.3 V rail shows as "power-on", a shallower
// one as "brownout".
//
// Routes (distinct names, because the server also matches "/x/..." for a route "/x"):
//   GET  /coredump       the raw core dump, 404 when there is none. Decode it with the ELF of
//                        the same build (pip install esp-coredump):
//                        esp-coredump info_corefile --core-format raw --core core.bin firmware.elf
//   POST /coredumpErase  erases the dump
//
// The backtrace in the boot log needs only the ELF:
//   xtensa-esp32-elf-addr2line -pfiaC -e firmware.elf 0x400d1234 0x400d5678
namespace CrashInfo {
    // Logs the reset reason and, after a crash, the crashed task, PC and backtrace.
    // Call once, after DebugLog::begin().
    void logBoot();

    const char *resetReason();
    bool hasCoreDump();

    // Register before the "/" static handler.
    void registerRoutes(AsyncWebServer &server);
}

#endif
