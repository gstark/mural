#include "shiftregister.h"

#ifdef STEPPERS_VIA_SHIFT_REGISTER

namespace {
    // Current state of the 8 outputs. All low: the motors are enabled (enable is active low) and
    // no STEP edge goes out. Enabled from the first write, because a released motor lets the bot
    // slide down the wall while the board restarts (an OTA update, a crash, a watchdog).
    uint8_t outputs = 0;

    // Every write holds this lock, so a write from another task (a web handler runs on the
    // async_tcp task) cannot interleave with the bit-banging of a step and latch wrong bits.
    portMUX_TYPE lock = portMUX_INITIALIZER_UNLOCKED;

    void write() {
        // MSB first: bit 0 goes in last and ends up on QA (I2SO.0), matching what FluidNC's
        // I2S stream produces.
        for (int bit = 7; bit >= 0; bit--) {
            digitalWrite(SHIFT_REG_DATA_PIN, (outputs >> bit) & 1);
            digitalWrite(SHIFT_REG_CLOCK_PIN, HIGH);
            digitalWrite(SHIFT_REG_CLOCK_PIN, LOW);
        }
        digitalWrite(SHIFT_REG_LATCH_PIN, HIGH);
        digitalWrite(SHIFT_REG_LATCH_PIN, LOW);
    }
}

void ShiftRegister::begin() {
    pinMode(SHIFT_REG_DATA_PIN, OUTPUT);
    pinMode(SHIFT_REG_CLOCK_PIN, OUTPUT);
    pinMode(SHIFT_REG_LATCH_PIN, OUTPUT);
    digitalWrite(SHIFT_REG_CLOCK_PIN, LOW);
    digitalWrite(SHIFT_REG_LATCH_PIN, LOW);
    portENTER_CRITICAL(&lock);
    write();
    portEXIT_CRITICAL(&lock);
}

void ShiftRegister::setBit(int bit, bool value) {
    portENTER_CRITICAL(&lock);
    const uint8_t updated = value ? (outputs | (1 << bit)) : (outputs & ~(1 << bit));
    if (updated != outputs) {
        outputs = updated;
        write();
    }
    portEXIT_CRITICAL(&lock);
}

// enable = false: there are no GPIOs for AccelStepper to configure.
ShiftRegisterStepper::ShiftRegisterStepper(int stepBit, int dirBit, bool invertDirection)
    : AccelStepper(AccelStepper::DRIVER, 0, 0, 0, 0, false) {
    this->stepBit = stepBit;
    this->dirBit = dirBit;
    this->invertDirection = invertDirection;
    setOutputPins(0);
}

void ShiftRegisterStepper::setOutputPins(uint8_t mask) {
    // Direction first, so it is stable before the step edge.
    ShiftRegister::setBit(dirBit, bool(mask & 0b10) != invertDirection);
    ShiftRegister::setBit(stepBit, mask & 0b01);
}

void ShiftRegisterStepper::disableOutputs() {
    setOutputPins(0);
}

void ShiftRegisterStepper::enableOutputs() {
}

#endif
