#ifndef Library_h
#define Library_h
#include <ESPAsyncWebServer.h>
#include <functional>

// Drawing library on the SD card: one folder per drawing, /library/<id>/, with
//   meta.json   written by the UI (name, date, type, renderer, params, transform)
//   source.*    the original SVG or image
//   thumb.png   a small preview made by the UI
// The UI does all parsing and rendering; the firmware only stores and serves files.
//
// Routes (they use distinct names, because the server also matches "/x/..." for a route "/x"):
//   GET  /libraryList               JSON array of all meta.json objects
//   POST /librarySave?id=<id>       multipart; file names meta.json, thumb.png, source.<ext>
//   POST /libraryRename  id, name   changes "name" in meta.json
//   POST /libraryDelete  id         removes the folder
//   GET  /lib/<id>/<file>           serves the stored files
namespace Library {
    // Register before the "/" static handler. While busy() is true, a save writes nothing.
    void registerRoutes(AsyncWebServer &server, std::function<bool()> busy);
}

#endif
