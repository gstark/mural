#ifndef SdCard_h
#define SdCard_h
#include "display.h"

// Mounts the SD card that stores drawing commands, the library and the saved
// places. A card that cannot be mounted is formatted after an on-screen
// countdown. Returns false if no card is detected or the card still cannot be
// mounted. The Mural then runs without a card: setup, homing and the pen work,
// and an upload of a drawing is refused.
bool initSdCard(Display *display);

// True when a card is mounted.
bool sdCardMounted();

#endif
