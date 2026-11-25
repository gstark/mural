#ifndef Pins_h
#define Pins_h

// Board specific pin assignments. The board is selected with a build flag in platformio.ini:
//   (none)              TMC2209 Pen/Laser FluidNC CNC Controller (the original Mural board)
//   -DBOARD_MKS_DLC32   Makerbase MKS DLC32 V2.1 or V2.2
//
// Individual pins can be overridden from platformio.ini as well, e.g. -DPEN_SERVO_PIN=22.

#if defined(BOARD_MKS_DLC32)

// --- MKS DLC32 V2.1 / V2.2 ------------------------------------------------------------------
// The pen holder of variants/mks-dlc32-v2.1 is driven by the servo horn in a slot, not by a gear
// and a rack. See src/pen.h.
#define PEN_HORN_LIFT

// STEP / DIR / ENABLE of the driver sockets are not connected to the ESP32 directly. They hang
// off a 74HC595 shift register (FluidNC calls its outputs I2SO.0 - I2SO.7).
#define STEPPERS_VIA_SHIFT_REGISTER

constexpr int SHIFT_REG_CLOCK_PIN = 16; // I2S BCK -> 74HC595 SRCLK
constexpr int SHIFT_REG_LATCH_PIN = 17; // I2S WS  -> 74HC595 RCLK
constexpr int SHIFT_REG_DATA_PIN = 21;  // I2S DATA -> 74HC595 SER

// Bit numbers within the shift register (== I2SO.n).
constexpr int MOTOR_ENABLE_BIT = 0;     // shared by all sockets, active low
// The drivers go in the X and Z sockets, as on upstream's mks-dlc32 branch. Left motor: X
// connector. Right motor: Z connector.
constexpr int LEFT_STEP_BIT = 1;        // X socket
constexpr int LEFT_DIR_BIT = 2;
constexpr int RIGHT_STEP_BIT = 3;       // Z socket
constexpr int RIGHT_DIR_BIT = 4;
// Motor direction. Neither channel is inverted: the left motor is mounted mirrored, and its plug
// sits the other way round from the right one, which reverses it (see variants/mks-dlc32-v2.1).
constexpr bool LEFT_DIR_INVERTED = false;
constexpr bool RIGHT_DIR_INVERTED = false;
// Unused: 5/6 = Y step/dir, 7 = beeper (on EXP1, nothing connected).

// The driver sockets have no UART connection. TMC2209s run standalone: microstepping is set
// with the jumpers below the sockets (must be 1/8, see stepsPerRotation) and the motor
// current with the potentiometer on the driver.

#ifndef PEN_SERVO_PIN
#define PEN_SERVO_PIN 22                // S pin of the Probe connector (J12), next to its 5V and GND
#endif

// 128x32 SSD1306 OLED on the I2C header J2: pin 1 = 3V3, 2 = GND, 3 = SDA, 4 = SCL. Same pins as
// upstream's mks-dlc32 branch. IO0 is a boot strapping pin; the OLED's pull-ups keep it high, which
// is the normal boot level.
constexpr int DISPLAY_SDA_PIN = 0;
constexpr int DISPLAY_SCL_PIN = 4;

constexpr int SD_SCK_PIN = 14;          // On-board micro SD slot
constexpr int SD_MISO_PIN = 12;
constexpr int SD_MOSI_PIN = 13;
constexpr int SD_CS_PIN = 15;

#else

// --- TMC2209 Pen/Laser FluidNC CNC Controller -----------------------------------------------
#define HAS_TMC_UART

constexpr int LEFT_STEP_PIN = 14;
constexpr int LEFT_DIR_PIN = 12;
constexpr int LEFT_UART_ADDR = 0;
constexpr int LEFT_DIAG_PIN = 36;

constexpr int RIGHT_STEP_PIN = 25;
constexpr int RIGHT_DIR_PIN = 26;
constexpr int RIGHT_UART_ADDR = 1;
constexpr int RIGHT_DIAG_PIN = 39;

constexpr int MOTOR_ENABLE_PIN = 13;

constexpr int TMC_UART_RX_PIN = 16;
constexpr int TMC_UART_TX_PIN = 17;

#ifndef PEN_SERVO_PIN
#define PEN_SERVO_PIN 21
#endif

constexpr int DISPLAY_SDA_PIN = 15;
constexpr int DISPLAY_SCL_PIN = 4;

constexpr int SD_SCK_PIN = 18;
constexpr int SD_MISO_PIN = 19;
constexpr int SD_MOSI_PIN = 23;
constexpr int SD_CS_PIN = 5;

#endif

#endif
