#!/usr/bin/env bash
# Build the Worker module: what every wrangler config runs as its build
# command, so the tests and a deploy run the same module.
#
# GWC_GIT_SHA is compiled in and shown on the landing page and /stats.
# The function names go once worker-build is done (ADR-0033).
#
# Usage: scripts/build-worker.sh [--keep-names]
#   --keep-names   keep them, to read a stack trace (docs/operations.md). An
#                  argument, not a variable, so that no deploy can inherit it.
set -euo pipefail

case "$*" in
  "" | --keep-names) keep="$*" ;;
  *) echo "usage: build-worker.sh [--keep-names]" >&2; exit 2 ;;
esac

cd "$(dirname "$0")/../crates/gwc-worker"
GWC_GIT_SHA="$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
export GWC_GIT_SHA
worker-build --release
if [ -n "$keep" ]; then
  echo "build-worker: function names kept"
else
  node ../../scripts/wasm-names.mjs strip
fi
