#ifndef Places_h
#define Places_h
#include <ESPAsyncWebServer.h>

// Saved wall distances with names, in /places.json on the SD card: a JSON array that the UI
// writes as a whole, e.g. [{"id":"a1b2","name":"Living room","distance":1219,"lastUsed":"..."}].
// The firmware checks only that it is a JSON array of limited size. The UI owns the fields.
//
// Routes (distinct names, because the server also matches "/x/..." for a route "/x"):
//   GET  /placesList          the array, or [] when there is no file yet
//   POST /placesSave  places  replaces the array
namespace Places {
    // Register before the "/" static handler.
    void registerRoutes(AsyncWebServer &server);
}

#endif
