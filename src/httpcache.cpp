#include "httpcache.h"
#include <cstdio>
#include <cstring>

namespace HttpCache {

void Fnv1a64::update(const void *data, size_t len) {
    const auto *bytes = static_cast<const uint8_t *>(data);
    for (size_t i = 0; i < len; i++) {
        state ^= bytes[i];
        state *= 1099511628211ULL;
    }
}

void Fnv1a64::updateString(const char *str) {
    if (!str) return;
    update(str, std::strlen(str));
    const uint8_t sep = 0;
    update(&sep, 1);
}

void Fnv1a64::updateUint64(uint64_t value) {
    uint8_t bytes[8];
    for (int i = 0; i < 8; i++) {
        bytes[i] = static_cast<uint8_t>((value >> (i * 8)) & 0xFF);
    }
    update(bytes, sizeof(bytes));
}

void Fnv1a64::formatEtag(char out[ETAG_BUF_SIZE]) const {
    std::snprintf(out, ETAG_BUF_SIZE, "\"%016llx\"", static_cast<unsigned long long>(state));
}

namespace {
    // Extracts the opaque quoted portion `"..."` of a single entity-tag, ignoring an optional `W/`
    // prefix (RFC 9110 section 8.8.3.2 weak comparison). Returns false if malformed.
    bool extractQuotedTag(const char *start, const char *end, const char *&tagStart, size_t &tagLen) {
        while (start < end && (*start == ' ' || *start == '\t')) start++;
        while (end > start && (*(end - 1) == ' ' || *(end - 1) == '\t')) end--;
        if (end - start >= 2 && start[0] == 'W' && start[1] == '/') {
            start += 2;
        }
        if (end - start < 2 || start[0] != '"' || *(end - 1) != '"') {
            return false;
        }
        tagStart = start;
        tagLen = static_cast<size_t>(end - start);
        return true;
    }
}

bool etagMatches(const char *ifNoneMatchHeader, const char *currentEtag) {
    if (!ifNoneMatchHeader || !currentEtag || currentEtag[0] == '\0') {
        return false;
    }
    const char *curStart = nullptr;
    size_t curLen = 0;
    if (!extractQuotedTag(currentEtag, currentEtag + std::strlen(currentEtag), curStart, curLen)) {
        return false;
    }

    const char *p = ifNoneMatchHeader;
    while (*p != '\0') {
        while (*p == ' ' || *p == '\t' || *p == ',') p++;
        if (*p == '\0') break;

        if (*p == '*') {
            const char *after = p + 1;
            while (*after == ' ' || *after == '\t') after++;
            if (*after == '\0' || *after == ',') {
                return true;
            }
        }

        const char *tokenStart = p;
        bool inQuotes = false;
        while (*p != '\0') {
            if (*p == '"') {
                inQuotes = !inQuotes;
            } else if (*p == ',' && !inQuotes) {
                break;
            }
            p++;
        }

        const char *candStart = nullptr;
        size_t candLen = 0;
        if (extractQuotedTag(tokenStart, p, candStart, candLen) &&
            candLen == curLen &&
            std::memcmp(candStart, curStart, curLen) == 0) {
            return true;
        }
    }
    return false;
}

bool isSafeVersionToken(const char *token) {
    if (!token) return false;
    const size_t len = std::strlen(token);
    if (len < 1 || len > 48) return false;
    for (size_t i = 0; i < len; i++) {
        const char c = token[i];
        const bool ok = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') ||
                        (c >= 'A' && c <= 'Z') || c == '-' || c == '_' || c == '.' || c == ':';
        if (!ok) return false;
    }
    return true;
}

}
