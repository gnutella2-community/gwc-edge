# ADR-0033: The module ships without its function names

**Status:** accepted, 2027-01-01, for
[#86](https://github.com/gnutella2-community/gwc-edge/issues/86). Amends
ADR-0026 (the byte budget).

## Context
v0.8.3 builds to 719,842 bytes, 158 below ADR-0026's budget of 720,000, so
almost any new code goes over it. Of these, 160,264 bytes (22 %) are the
module's `name` section, which holds mostly function names. They make the stack
trace of a panic readable, and the Worker does not need them to run.

Measured on 2027-01-01, with a deliberate panic in a scratch build, run with and
without the section under `wrangler dev`:
- **The panic message and its source line stay.** They come from the panic hook
  and are data, not names.
- **The places in the trace stay.** The `name` section comes after the code, so
  each `0x…` offset is the same with and without it.
- **A build of the release's tag decodes them.** The module Cloudflare runs for
  v0.8.3, built by CI, and a local build of its tag have the same 953 functions,
  in the same order, at the same offsets and with the same sizes. The files
  differ in the data section only, by 48 bytes.

What a trace looks like in Cloudflare's own logs was not tested: there was no
panic in production to compare with at hand.

## Decision
- **The build drops the `name` section.** `scripts/build-worker.sh` runs
  `worker-build`, then `scripts/wasm-names.mjs strip`. Both wrangler configs run
  that script, so the tests and a deploy use the same module. `strip` in the
  Cargo profile stays forbidden: it also drops the sections wasm-bindgen reads.
- **The names are rebuilt when needed, not stored.** On the release's
  tag, `scripts/build-worker.sh --keep-names` builds the module with them, and
  `scripts/wasm-names.mjs lookup` names the function at an offset
  ([runbook](../operations.md#reading-a-panics-stack-trace)). It is an argument
  and not an environment variable, so that a deploy cannot inherit it. Keeping
  the full module of each release as a build artifact would add a step to the
  deploy, and something to keep, for what a rebuild gives.
- **The strip refuses a module whose `name` section comes before the code,**
  because dropping it would then move the code and the offsets. No toolchain
  used here writes it there.
- **The budget is 605,000 bytes:** 559,578 without the names, plus about 8 %,
  the headroom ADR-0026 chose. Left at 720,000, it would let the code grow by
  160,000 bytes unnoticed. The rule for raising it is unchanged.
- **CI fails on a module that still has the section,** in the same check as the
  size (`scripts/wasm-size.sh`).

## Consequences
- New code has about 45,000 bytes before the budget has to be argued again.
- Reading a production trace takes one extra build, with the pinned toolchain.
  The offsets match only for a build of the very tag that production ran.
- No CPU saving is expected: ADR-0026 measured a smaller module in production
  and found none.
