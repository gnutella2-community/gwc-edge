#!/usr/bin/env bash
# Fail if the built Worker module is larger than its budget (ADR-0026), so
# that it never grows unnoticed, or if it still has its function names
# (ADR-0033). A 22 % smaller module did not measurably lower production CPU,
# but size still counts against the plan's limit and is easier kept than won
# back. Raise the budget only on purpose, in the
# same pull request as the growth, saying why.
#
# Usage: scripts/wasm-size.sh [path/to/index_bg.wasm]   (after a build)
set -euo pipefail

# 559,578 bytes at 0.8.3 without the function names, plus about 8 % headroom.
max_bytes=605000

# An argument is relative to the caller's directory; the default to the repo.
wasm="${1:-$(dirname "$0")/../crates/gwc-worker/build/index_bg.wasm}"
[ -f "$wasm" ] || { echo "wasm-size: $wasm not found: build first" >&2; exit 2; }
node "$(dirname "$0")/wasm-names.mjs" check "$wasm"
size=$(wc -c < "$wasm" | tr -d ' ')
if [ "$size" -gt "$max_bytes" ]; then
  echo "wasm-size: $wasm is $size bytes, over the $max_bytes budget (ADR-0026, ADR-0033)" >&2
  exit 1
fi
echo "wasm-size: $size bytes, budget $max_bytes"
