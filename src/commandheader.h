#ifndef CommandHeader_h
#define CommandHeader_h

// Pure C++ parsers for Mural's /commands file format. Kept free of Arduino
// headers so PlatformIO native tests can verify them on the host.

struct CommandHeader {
    double totalDistance;
    double height;
};

struct ParsedCommand {
    enum Type {
        Empty,
        Pen,
        Move,
        Curve,
    };
    Type type = Empty;
    bool penUp = true; // true for p0 (or anything other than p1), false for p1
    double x = 0.0;
    double y = 0.0;
    // Cubic Bezier control points when type == Curve (p0 is current position, p3 is (x, y)).
    double cx1 = 0.0;
    double cy1 = 0.0;
    double cx2 = 0.0;
    double cy2 = 0.0;
};

// Parses the two header lines of /commands:
//   line 1: "d<totalDistance>" (>= 0, finite)
//   line 2: "h<height>"        (0 <= height <= 100000, finite)
// Trailing '\r' and whitespace are tolerated. Throws std::invalid_argument
// with "bad file", "bad distance", or "bad height" on malformed input.
CommandHeader parseCommandHeader(const char *distanceLine, const char *heightLine);

// Parses a single body line of /commands ("p0", "p1", "<x> <y>", or
// "c <x1> <y1> <x2> <y2> <x3> <y3>").
// Throws std::invalid_argument("bad command") on malformed non-empty lines.
ParsedCommand parseCommandLine(const char *line);

#endif
