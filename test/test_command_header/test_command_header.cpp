#include "commandheader.h"
#include <unity.h>
#include <stdexcept>
#include <string>

void setUp() {}
void tearDown() {}

static void assertHeaderThrows(const char *dLine, const char *hLine, const char *expectedMsg) {
    try {
        parseCommandHeader(dLine, hLine);
        TEST_FAIL_MESSAGE("Expected std::invalid_argument to be thrown");
    } catch (const std::invalid_argument &e) {
        TEST_ASSERT_EQUAL_STRING(expectedMsg, e.what());
    }
}

static void assertCommandThrows(const char *line) {
    try {
        parseCommandLine(line);
        TEST_FAIL_MESSAGE("Expected std::invalid_argument to be thrown");
    } catch (const std::invalid_argument &e) {
        TEST_ASSERT_EQUAL_STRING("bad command", e.what());
    }
}

void test_valid_headers() {
    const CommandHeader h1 = parseCommandHeader("d1234.5", "h420.25");
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 1234.5, h1.totalDistance);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 420.25, h1.height);

    // Zero distance and zero height are allowed.
    const CommandHeader h2 = parseCommandHeader("d0", "h0");
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 0.0, h2.totalDistance);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 0.0, h2.height);

    // CRLF endings (trailing '\r' left by readStringUntil('\n')) are accepted.
    const CommandHeader h3 = parseCommandHeader("d999.9\r", "h550\r");
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 999.9, h3.totalDistance);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 550.0, h3.height);

    // Boundary height of 100000 is allowed.
    const CommandHeader h4 = parseCommandHeader("d1", "h100000");
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 100000.0, h4.height);
}

void test_missing_or_wrong_prefixes() {
    assertHeaderThrows("", "h100", "bad file");
    assertHeaderThrows("x100", "h100", "bad file");
    assertHeaderThrows("100", "h100", "bad file");
    assertHeaderThrows("d100", "", "bad file");
    assertHeaderThrows("d100", "y100", "bad file");
    assertHeaderThrows("d100", "p0", "bad file");
}

void test_invalid_distance_values() {
    assertHeaderThrows("d", "h100", "bad distance");
    assertHeaderThrows("d-1", "h100", "bad distance");
    assertHeaderThrows("d-0.1", "h100", "bad distance");
    assertHeaderThrows("dNaN", "h100", "bad distance");
    assertHeaderThrows("dinf", "h100", "bad distance");
    assertHeaderThrows("dabc", "h100", "bad distance");
    assertHeaderThrows("d12abc", "h100", "bad distance");
    assertHeaderThrows("d 12", "h100", "bad distance");
}

void test_invalid_height_values() {
    assertHeaderThrows("d100", "h", "bad height");
    assertHeaderThrows("d100", "h-5", "bad height");
    assertHeaderThrows("d100", "h100000.1", "bad height");
    assertHeaderThrows("d100", "hNaN", "bad height");
    assertHeaderThrows("d100", "hinf", "bad height");
    assertHeaderThrows("d100", "hxyz", "bad height");
    assertHeaderThrows("d100", "h100px", "bad height");
}

void test_parse_command_lines() {
    const ParsedCommand empty1 = parseCommandLine("");
    TEST_ASSERT_EQUAL_INT(ParsedCommand::Empty, empty1.type);

    const ParsedCommand empty2 = parseCommandLine("  \r");
    TEST_ASSERT_EQUAL_INT(ParsedCommand::Empty, empty2.type);

    const ParsedCommand p0 = parseCommandLine("p0");
    TEST_ASSERT_EQUAL_INT(ParsedCommand::Pen, p0.type);
    TEST_ASSERT_TRUE(p0.penUp);

    const ParsedCommand p1 = parseCommandLine("p1\r");
    TEST_ASSERT_EQUAL_INT(ParsedCommand::Pen, p1.type);
    TEST_ASSERT_FALSE(p1.penUp);

    const ParsedCommand move = parseCommandLine("123.4 567.8\r");
    TEST_ASSERT_EQUAL_INT(ParsedCommand::Move, move.type);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 123.4, move.x);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 567.8, move.y);

    const ParsedCommand curve = parseCommandLine("c 10.5 20.2 30.8 40.1 50.0 60.5\r");
    TEST_ASSERT_EQUAL_INT(ParsedCommand::Curve, curve.type);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 10.5, curve.cx1);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 20.2, curve.cy1);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 30.8, curve.cx2);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 40.1, curve.cy2);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 50.0, curve.x);
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 60.5, curve.y);

    assertCommandThrows("p2");
    assertCommandThrows("p");
    assertCommandThrows("c");
    assertCommandThrows("c 1 2 3 4 5");
    assertCommandThrows("c 1 2 3 4 5 6 7");
    assertCommandThrows("c 1 2 NaN 4 5 6");
    assertCommandThrows("c 1 2 3 4 5 inf");
    assertCommandThrows("c1 2 3 4 5 6");
    assertCommandThrows("123.4");
    assertCommandThrows("abc 10");
    assertCommandThrows("10 xyz");
    assertCommandThrows("NaN 10");
    assertCommandThrows("10 inf");
}

int main() {
    UNITY_BEGIN();
    RUN_TEST(test_valid_headers);
    RUN_TEST(test_missing_or_wrong_prefixes);
    RUN_TEST(test_invalid_distance_values);
    RUN_TEST(test_invalid_height_values);
    RUN_TEST(test_parse_command_lines);
    return UNITY_END();
}
