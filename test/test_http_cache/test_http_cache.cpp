#include "httpcache.h"
#include <unity.h>
#include <cstring>

void setUp() {}
void tearDown() {}

void test_fnv1a64_deterministic_and_sensitive() {
    HttpCache::Fnv1a64 a;
    a.updateString("/library/a1b2/thumb.png");
    a.updateUint64(12345);
    a.update("hello", 5);
    char etagA[HttpCache::ETAG_BUF_SIZE];
    a.formatEtag(etagA);

    HttpCache::Fnv1a64 b;
    b.updateString("/library/a1b2/thumb.png");
    b.updateUint64(12345);
    b.update("hello", 5);
    char etagB[HttpCache::ETAG_BUF_SIZE];
    b.formatEtag(etagB);

    TEST_ASSERT_EQUAL_STRING(etagA, etagB);
    TEST_ASSERT_EQUAL_INT(18, static_cast<int>(std::strlen(etagA)));
    TEST_ASSERT_EQUAL_CHAR('"', etagA[0]);
    TEST_ASSERT_EQUAL_CHAR('"', etagA[17]);

    HttpCache::Fnv1a64 c;
    c.updateString("/library/a1b2/thumb.png");
    c.updateUint64(12345);
    c.update("hellO", 5);
    char etagC[HttpCache::ETAG_BUF_SIZE];
    c.formatEtag(etagC);
    TEST_ASSERT_TRUE(std::strcmp(etagA, etagC) != 0);
}

void test_etag_matches_single_and_lists() {
    const char *cur = "\"0123456789abcdef\"";

    TEST_ASSERT_TRUE(HttpCache::etagMatches("\"0123456789abcdef\"", cur));
    TEST_ASSERT_TRUE(HttpCache::etagMatches("  \"0123456789abcdef\"  ", cur));
    TEST_ASSERT_TRUE(HttpCache::etagMatches("W/\"0123456789abcdef\"", cur));
    TEST_ASSERT_TRUE(HttpCache::etagMatches("\"aaaaaaaa\", W/\"0123456789abcdef\", \"bbbb\"", cur));
    TEST_ASSERT_TRUE(HttpCache::etagMatches("*", cur));
    TEST_ASSERT_TRUE(HttpCache::etagMatches(" * ", cur));

    TEST_ASSERT_FALSE(HttpCache::etagMatches(nullptr, cur));
    TEST_ASSERT_FALSE(HttpCache::etagMatches("", cur));
    TEST_ASSERT_FALSE(HttpCache::etagMatches("\"deadbeef\"", cur));
    TEST_ASSERT_FALSE(HttpCache::etagMatches("0123456789abcdef", cur));
    TEST_ASSERT_FALSE(HttpCache::etagMatches("\"0123456789abcde\"", cur));
    TEST_ASSERT_FALSE(HttpCache::etagMatches("\"0123456789abcdef\"", ""));
    TEST_ASSERT_FALSE(HttpCache::etagMatches("\"0123456789abcdef\"", nullptr));
}

void test_etag_matches_weak_current_and_quoted_commas() {
    TEST_ASSERT_TRUE(HttpCache::etagMatches("\"abc,def\"", "\"abc,def\""));
    TEST_ASSERT_TRUE(HttpCache::etagMatches("\"other\", \"abc,def\"", "\"abc,def\""));
    TEST_ASSERT_TRUE(HttpCache::etagMatches("\"abc\"", "W/\"abc\""));
}

void test_safe_version_token() {
    TEST_ASSERT_TRUE(HttpCache::isSafeVersionToken("2026-12-18T00:33:24.123Z"));
    TEST_ASSERT_TRUE(HttpCache::isSafeVersionToken("a1b2c3d4"));
    TEST_ASSERT_TRUE(HttpCache::isSafeVersionToken("v1_2-3.4"));

    TEST_ASSERT_FALSE(HttpCache::isSafeVersionToken(nullptr));
    TEST_ASSERT_FALSE(HttpCache::isSafeVersionToken(""));
    TEST_ASSERT_FALSE(HttpCache::isSafeVersionToken("bad token"));
    TEST_ASSERT_FALSE(HttpCache::isSafeVersionToken("bad\r\nheader"));
    TEST_ASSERT_FALSE(HttpCache::isSafeVersionToken("../etc"));
}

int main() {
    UNITY_BEGIN();
    RUN_TEST(test_fnv1a64_deterministic_and_sensitive);
    RUN_TEST(test_etag_matches_single_and_lists);
    RUN_TEST(test_etag_matches_weak_current_and_quoted_commas);
    RUN_TEST(test_safe_version_token);
    return UNITY_END();
}
