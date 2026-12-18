#ifndef HttpCache_h
#define HttpCache_h

#include <cstddef>
#include <cstdint>

namespace HttpCache {
    // Content-addressed or versioned URLs: browsers reuse their cache without contacting the board.
    constexpr const char *IMMUTABLE = "public, max-age=31536000, immutable";
    // Cacheable resources whose URL stays fixed: browsers store them and revalidate with If-None-Match.
    constexpr const char *REVALIDATE = "public, no-cache";
    // Live machine state that must never be served from cache.
    constexpr const char *NO_STORE = "no-store";

    // Fixed buffer size for a formatted strong ETag: `"0123456789abcdef"` + NUL (19 bytes).
    constexpr size_t ETAG_BUF_SIZE = 20;

    // Streaming 64-bit FNV-1a hasher for deterministic strong ETags that survive board restarts.
    class Fnv1a64 {
    public:
        void update(const void *data, size_t len);
        void updateString(const char *str);
        void updateUint64(uint64_t value);
        uint64_t digest() const { return state; }
        void formatEtag(char out[ETAG_BUF_SIZE]) const;
    private:
        uint64_t state = 14695981039346656037ULL;
    };

    // RFC 9110 section 13.1.2 If-None-Match evaluation (weak comparison, comma-separated lists, and "*").
    bool etagMatches(const char *ifNoneMatchHeader, const char *currentEtag);

    // True when a `?v=` cache-busting token is safe and non-empty (allows immutable caching).
    bool isSafeVersionToken(const char *token);
}

#endif
