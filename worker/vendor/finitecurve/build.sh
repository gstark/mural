#!/bin/sh
# Builds oneline.js and oneline.wasm in this folder from the upstream finitecurve source and
# progress.patch. See NOTICE.md.
#
# Needs Emscripten 2.0.31 on the PATH. That version builds the same path, byte for byte, as the
# engine that finitecurve.com deploys. To get it:
#   git clone https://github.com/emscripten-core/emsdk.git ~/.cache/emsdk
#   ~/.cache/emsdk/emsdk install 2.0.31 && ~/.cache/emsdk/emsdk activate 2.0.31
#   . ~/.cache/emsdk/emsdk_env.sh
set -eu

UPSTREAM=https://github.com/koalaman/finitecurve.com
COMMIT=3fa2cf571d76e0a9ae4a3624880903d656ace2c3
EMSCRIPTEN_VERSION=2.0.31

here=$(cd "$(dirname "$0")" && pwd)

if ! emcc --version 2>/dev/null | head -1 | grep -q " $EMSCRIPTEN_VERSION "; then
  echo "build.sh: Emscripten $EMSCRIPTEN_VERSION must be on the PATH (see the top of this file)" >&2
  exit 1
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

git init --quiet "$tmp/src"
git -C "$tmp/src" fetch --quiet --depth 1 "$UPSTREAM" "$COMMIT"
git -C "$tmp/src" checkout --quiet FETCH_HEAD
git -C "$tmp/src" apply "$here/progress.patch"

cd "$tmp/src/oneline"
CXXFLAGS='-O2 -DNDEBUG' emmake make points.o image.o options.o
# The link line of the upstream Makefile (target oneline.js), without --pre-js wrapper.js: that glue
# owns the 'message' event of its worker, and Mural loads the engine inside its own worker.
em++ --bind -Wall -Werror -ansi -pedantic -std=c++17 -O2 -DNDEBUG \
  onelinejs.cpp image.o points.o options.o -o oneline.js \
  -s WASM=1 -g1 -s ASSERTIONS=1 -s ALLOW_MEMORY_GROWTH=1

cp oneline.js oneline.wasm "$here/"
echo "build.sh: wrote oneline.js and oneline.wasm"
