# finitecurve — vendored engine

This directory vendors the compiled WebAssembly engine that powers
[finitecurve.com](https://www.finitecurve.com), an image-to-single-continuous-line
("TSP art") generator, adapted here as Mural's `finiteCurve` renderer.

- Upstream source: https://github.com/koalaman/finitecurve.com
- License: GNU Affero General Public License v3.0 (AGPL-3.0) — see `LICENSE` in this
  directory, copied verbatim from the upstream repository root.

## Build

`oneline.js` and `oneline.wasm` are built from source by `build.sh`:

1. It fetches upstream commit `3fa2cf571d76e0a9ae4a3624880903d656ace2c3` (the head of
   `master` on 2026-12-01, last changed 2021-10-18).
2. It applies `progress.patch` (below).
3. It compiles with Emscripten 2.0.31 and the flags of upstream's `buildall` and
   `oneline/Makefile`, without `--pre-js wrapper.js`.

The script header tells how to install Emscripten 2.0.31 with emsdk.

## Same output as finitecurve.com

The first vendored copy (2026-08-20) was fetched from the production site
(`https://www.finitecurve.com/oneline.js` and `.wasm`). The deployed build does not name its
commit. On 2026-12-01, `build.sh` without the patch and the fetched engine gave the same path,
byte for byte, for 3 test images at resolution 45 and at resolution 100. The patched build
also gives the same path for the same images. The engine seeds its random numbers with fixed
values, so the same image and options always give the same path.

## Modifications

- `progress.patch` adds progress reports. `OneLine.setProgress(fn)` takes a function
  `fn(phase, fraction)`. `build()` calls it during the work:
  - `decode`: the image is scaled. The fraction is the part of the rows done.
  - `points`: the points are placed. The fraction is the part of the rows done.
  - `grid`: each point is linked to its neighbors. The fraction is the part of the points done.
  - `connect`: the regions are joined. The fraction is -1 (the phase cannot count its work).
  - `expand` and `holes`: the path grows. The fraction is the points on the path, divided by
    the points that the path must visit.

  A new phase is reported at once, and the same phase at most every 100 ms. The patch does
  not change the path.
- `wrapper.js` is left out. That glue assumes that `oneline.js` is the entire content of its
  own dedicated Worker (see upstream's `src/OneLineClient.js`: `new Worker("oneline.js")`): it
  registers a `'message'` event listener and posts results in the protocol of that site.
  Mural loads the engine from *inside* its own Web Worker (`worker/src/main.ts`), which already
  owns the `'message'` event. `worker/src/finiteCurve.ts` calls the `Module.OneLine` bindings
  directly.
