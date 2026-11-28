#include "pentask.h"
PenTask::PenTask(bool up, Pen *pen) {
    this->up = up;
    this->pen = pen;
}

void PenTask::startRunning() {
    if (up) {
        pen->slowUp();
    } else {
        pen->slowDown();
    }
}

bool PenTask::isDone() {
    return true;
}