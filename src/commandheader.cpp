#include "commandheader.h"
#include <cctype>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <stdexcept>

namespace {

bool isTrailingSpaceOnly(const char *p) {
    while (*p != '\0') {
        if (*p != ' ' && *p != '\t' && *p != '\r' && *p != '\n') {
            return false;
        }
        p++;
    }
    return true;
}

bool parseStrictDouble(const char *start, double &out, const char **after = nullptr) {
    if (start == nullptr || *start == '\0') {
        return false;
    }
    // Reject leading whitespace right after prefix ('d 10' is not a valid header).
    if (std::isspace(static_cast<unsigned char>(*start))) {
        return false;
    }
    char *end = nullptr;
    const double value = std::strtod(start, &end);
    if (end == start) {
        return false;
    }
    if (after != nullptr) {
        *after = end;
    } else if (!isTrailingSpaceOnly(end)) {
        return false;
    }
    out = value;
    return true;
}

} // namespace

CommandHeader parseCommandHeader(const char *distanceLine, const char *heightLine) {
    if (distanceLine == nullptr || distanceLine[0] != 'd') {
        throw std::invalid_argument("bad file");
    }
    double totalDistance = 0.0;
    if (!parseStrictDouble(distanceLine + 1, totalDistance) ||
        !std::isfinite(totalDistance) || totalDistance < 0.0) {
        throw std::invalid_argument("bad distance");
    }

    if (heightLine == nullptr || heightLine[0] != 'h') {
        throw std::invalid_argument("bad file");
    }
    double height = 0.0;
    if (!parseStrictDouble(heightLine + 1, height) ||
        !std::isfinite(height) || height < 0.0 || height > 100000.0) {
        throw std::invalid_argument("bad height");
    }

    return CommandHeader{totalDistance, height};
}

ParsedCommand parseCommandLine(const char *line) {
    ParsedCommand cmd;
    if (line == nullptr || isTrailingSpaceOnly(line)) {
        cmd.type = ParsedCommand::Empty;
        return cmd;
    }

    if (line[0] == 'p') {
        if ((line[1] != '0' && line[1] != '1') || !isTrailingSpaceOnly(line + 2)) {
            throw std::invalid_argument("bad command");
        }
        cmd.type = ParsedCommand::Pen;
        cmd.penUp = (line[1] != '1');
        return cmd;
    }

    if (line[0] == 'c' && line[1] == ' ') {
        double vals[6];
        const char *p = line + 2;
        for (int i = 0; i < 6; i++) {
            const char *after = nullptr;
            if (i < 5) {
                if (!parseStrictDouble(p, vals[i], &after) || !std::isfinite(vals[i]) || *after != ' ') {
                    throw std::invalid_argument("bad command");
                }
                p = after + 1;
            } else {
                if (!parseStrictDouble(p, vals[i]) || !std::isfinite(vals[i])) {
                    throw std::invalid_argument("bad command");
                }
            }
        }
        cmd.type = ParsedCommand::Curve;
        cmd.cx1 = vals[0];
        cmd.cy1 = vals[1];
        cmd.cx2 = vals[2];
        cmd.cy2 = vals[3];
        cmd.x = vals[4];
        cmd.y = vals[5];
        return cmd;
    }

    const char *space = std::strchr(line, ' ');
    if (space == nullptr) {
        throw std::invalid_argument("bad command");
    }

    const char *afterX = nullptr;
    double x = 0.0;
    if (!parseStrictDouble(line, x, &afterX) || afterX != space || !std::isfinite(x)) {
        throw std::invalid_argument("bad command");
    }

    double y = 0.0;
    if (!parseStrictDouble(space + 1, y) || !std::isfinite(y)) {
        throw std::invalid_argument("bad command");
    }

    cmd.type = ParsedCommand::Move;
    cmd.x = x;
    cmd.y = y;
    return cmd;
}
