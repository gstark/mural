#ifndef Runner_h
#define Runner_h
#include "movement.h"
#include "tasks/task.h"
#include "pen.h"
#include "display.h"
#include "SD.h"
#include <functional>
class Runner {
    private:
    Movement *movement;
    Pen *pen;
    Display *display;
    void initTaskProvider();
    Task* getNextTask();
    Task* currentTask;
    bool stopped;
    File openedFile;
    double totalDistance;
    double height = 0;
    double distanceSoFar;
    Movement::Point startPosition;
    Movement::Point targetPosition;
    int progress;
    int speed;
    Task *finishingSequence[1];
    int sequenceIx = 0;
    public:
    Runner(Movement *movement, Pen *pen, Display *display);
    void start(int speed);
    void run();
    // For the status that the web page shows. They read memory only.
    bool isRunning() { return !stopped; }
    int getProgress() { return progress < 0 ? 0 : progress; }   // percent of the travel
    double getHeight() { return height; }                       // height of the drawing in mm, from the file
    // Called one time after the last task, just before the board restarts.
    std::function<void()> onFinished;
    void dryRun();
};
#endif