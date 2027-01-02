#!/usr/bin/env bash
# The code still compiles with the oldest Rust that Cargo.toml promises
# (`rust-version`). The other checks use the newer toolchain that mise.toml
# pins, and would miss most of what the older one refuses. The old toolchain
# is added beside it with rustup, so its version is written only in Cargo.toml.
#
# Usage: scripts/check-min-rust.sh
set -euo pipefail
cd "$(dirname "$0")/.."

min=$(sed -n 's/^rust-version = "\([0-9.]*\)"$/\1/p' Cargo.toml)
[ -n "$min" ] || { echo "check-min-rust: no rust-version in Cargo.toml" >&2; exit 2; }
# To rustup 1.99 is the newest 1.99.x; to Cargo it is 1.99.0 and later.
[[ "$min" == *.*.* ]] || min="$min.0"

unset RUSTC # it would win over the toolchain chosen below
rustup toolchain install "$min" --no-self-update --profile minimal --target wasm32-unknown-unknown
cargo "+$min" check --locked --workspace --all-targets
cargo "+$min" check --locked -p gwc-worker --target wasm32-unknown-unknown
echo "check-min-rust: ok with $(rustc "+$min" --version)"
