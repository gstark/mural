#include "crashinfo.h"
#include <esp_system.h>
#include <esp_core_dump.h>
#include <esp_partition.h>
#include "debuglog.h"

namespace {
    // Checked once at boot: the check reads and CRCs the whole dump from flash.
    bool coreDumpPresent = false;

    const char *reasonName(esp_reset_reason_t reason) {
        switch (reason) {
            case ESP_RST_POWERON:   return "power-on";
            case ESP_RST_EXT:       return "external reset pin";
            case ESP_RST_SW:        return "software restart";
            case ESP_RST_PANIC:     return "panic (crash)";
            case ESP_RST_INT_WDT:   return "interrupt watchdog";
            case ESP_RST_TASK_WDT:  return "task watchdog";
            case ESP_RST_WDT:       return "other watchdog";
            case ESP_RST_DEEPSLEEP: return "deep sleep";
            case ESP_RST_BROWNOUT:  return "brownout";
            case ESP_RST_SDIO:      return "SDIO";
            default:                return "unknown";
        }
    }

    // Logs 8 backtrace PCs per line: a debug log line holds at most 119 characters.
    void logBacktrace(const esp_core_dump_bt_info_t &bt) {
        const uint32_t depth = bt.depth < 16 ? bt.depth : 16;
        for (uint32_t first = 0; first < depth; first += 8) {
            char line[100];
            int used = 0;
            for (uint32_t i = first; i < depth && i < first + 8; i++) {
                used += snprintf(line + used, sizeof(line) - used, " 0x%08x", (unsigned) bt.bt[i]);
            }
            dlog("Crash backtrace%s:%s", bt.corrupted ? " (corrupted)" : "", line);
        }
    }

    // The partition read and the location of the dump inside it, or nullptr when there is no dump.
    const esp_partition_t *dumpLocation(size_t &offset, size_t &size) {
        size_t address = 0;
        if (esp_core_dump_image_check() != ESP_OK || esp_core_dump_image_get(&address, &size) != ESP_OK) {
            return nullptr;
        }
        const esp_partition_t *partition = esp_partition_find_first(
            ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_DATA_COREDUMP, nullptr);
        if (!partition || address < partition->address) return nullptr;
        offset = address - partition->address;
        return partition;
    }

    void handleDownload(AsyncWebServerRequest *request) {
        size_t offset = 0;
        size_t size = 0;
        const esp_partition_t *partition = dumpLocation(offset, size);
        if (!partition) {
            request->send(404, "text/plain", "No core dump");
            return;
        }
        AsyncWebServerResponse *response = request->beginResponse(
            "application/octet-stream", size,
            [partition, offset, size](uint8_t *buffer, size_t maxLen, size_t index) -> size_t {
                const size_t length = min(maxLen, size - index);
                if (esp_partition_read(partition, offset + index, buffer, length) != ESP_OK) return 0;
                return length;
            });
        response->addHeader("Content-Disposition", "attachment; filename=\"core.bin\"");
        request->send(response);
    }

    void handleErase(AsyncWebServerRequest *request) {
        const esp_err_t result = esp_core_dump_image_erase();
        if (result == ESP_OK) coreDumpPresent = false;
        dlog("Core dump erase: %s", esp_err_to_name(result));
        request->send(result == ESP_OK ? 200 : 500, "text/plain", esp_err_to_name(result));
    }
}

const char *CrashInfo::resetReason() {
    return reasonName(esp_reset_reason());
}

bool CrashInfo::hasCoreDump() {
    return coreDumpPresent;
}

void CrashInfo::logBoot() {
    dlog("Reset reason: %s", resetReason());
    coreDumpPresent = esp_core_dump_image_check() == ESP_OK;
    if (!coreDumpPresent) return;

    esp_core_dump_summary_t summary;
    if (esp_core_dump_get_summary(&summary) != ESP_OK) {
        dlog("Core dump found, but its summary is unreadable");
        return;
    }
    dlog("Core dump: task %.16s, PC 0x%08x, cause %u, address 0x%08x, app %.8s",
         summary.exc_task, (unsigned) summary.exc_pc, (unsigned) summary.ex_info.exc_cause,
         (unsigned) summary.ex_info.exc_vaddr, (const char *) summary.app_elf_sha256);
    logBacktrace(summary.exc_bt_info);
}

void CrashInfo::registerRoutes(AsyncWebServer &server) {
    server.on("/coredump", HTTP_GET, handleDownload);
    server.on("/coredumpErase", HTTP_POST, handleErase);
}
