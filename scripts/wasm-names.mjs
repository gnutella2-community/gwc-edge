#!/usr/bin/env node
// The function names of the built Worker module (ADR-0033). The names are the
// module's `name` section: they make a stack trace readable and nothing else
// reads them, so the build drops them. `strip` in the Cargo profile cannot do
// it: it also drops the sections wasm-bindgen reads, and the build fails.
//
// Usage: scripts/wasm-names.mjs strip [module]          drop the section (again: no change)
//        scripts/wasm-names.mjs check [module]          fail if the section is there
//        scripts/wasm-names.mjs lookup 0x<offset>...    the functions at these places of
//                                                       a stack trace; needs the module
//                                                       built with --keep-names
import { readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const MODULE = fileURLToPath(new URL("../crates/gwc-worker/build/index_bg.wasm", import.meta.url));

const HEADER = Uint8Array.of(0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00);

/** An unsigned LEB128 number of at most 32 bits at `at`: its value and where it ends. */
function leb(bytes, at) {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    const byte = bytes[at + i];
    if (byte === undefined) break;
    value += (byte & 0x7f) * 2 ** (7 * i);
    if (byte < 0x80) return { value, end: at + i + 1 };
  }
  throw new Error(`bad LEB128 number at byte ${at}`);
}

/** A length-prefixed piece at `at`: where its content starts and ends. */
function sized(bytes, at, limit) {
  const { value, end: start } = leb(bytes, at);
  const end = start + value;
  if (end > limit) throw new Error(`a length at byte ${at} runs past its container`);
  return { start, end };
}

const text = (bytes, { start, end }) => new TextDecoder().decode(bytes.subarray(start, end));

/** Every section: where it starts and ends, and for a custom one its name and where its content starts. */
export function sections(bytes) {
  if (!HEADER.every((byte, i) => bytes[i] === byte)) throw new Error("not a WebAssembly module");
  const found = [];
  for (let at = HEADER.length; at < bytes.length; ) {
    const id = bytes[at];
    const { start, end } = sized(bytes, at + 1, bytes.length);
    const section = { id, at, end };
    if (id === 0) {
      const name = sized(bytes, start, end);
      section.name = text(bytes, name);
      section.content = name.end;
    }
    found.push(section);
    at = end;
  }
  return found;
}

const isNames = (section) => section.name === "name";

export const hasNames = (bytes) => sections(bytes).some(isNames);

/**
 * The module without its `name` section, every other byte as it was. Refused
 * when the section comes before the code: dropping it would move the code, and
 * the offsets of a stack trace would name other functions in a build with names.
 */
export function strip(bytes) {
  const all = sections(bytes);
  const names = all.findIndex(isNames);
  if (names !== -1 && names < all.findIndex((section) => section.id === 10)) {
    throw new Error("the name section comes before the code: dropping it would move the code (ADR-0033)");
  }
  const kept = all.filter((section) => !isNames(section));
  return Buffer.concat([HEADER, ...kept.map(({ at, end }) => bytes.subarray(at, end))]);
}

/** Function index to name, from the function-names subsection (id 1). */
function functionNames(bytes) {
  const names = new Map();
  const section = sections(bytes).find(isNames);
  if (!section) return names;
  for (let at = section.content; at < section.end; ) {
    const { start, end } = sized(bytes, at + 1, section.end);
    if (bytes[at] === 1) {
      let { value: count, end: next } = leb(bytes, start);
      for (; count > 0; count--) {
        const index = leb(bytes, next);
        const name = sized(bytes, index.end, end);
        names.set(index.value, text(bytes, name));
        next = name.end;
      }
    }
    at = end;
  }
  return names;
}

/** The name of the function whose code holds the byte at `offset`, or undefined. */
export function functionAt(bytes, offset) {
  const code = sections(bytes).find((section) => section.id === 10);
  if (!code) return undefined;
  // Imported functions take the first indices.
  let index = WebAssembly.Module.imports(new WebAssembly.Module(bytes)).filter((i) => i.kind === "function").length;
  let { value: count, end: next } = leb(bytes, leb(bytes, code.at + 1).end);
  for (; count > 0; count--, index++) {
    const body = sized(bytes, next, code.end);
    if (offset >= body.start && offset < body.end) return functionNames(bytes).get(index);
    next = body.end;
  }
  return undefined;
}

function main([command, ...args]) {
  const usage = "usage: wasm-names.mjs strip|check [module] | lookup 0x<offset>...";
  if (command === "strip" || command === "check") {
    if (args.length > 1) throw new Error(usage);
    const file = args[0] ?? MODULE;
    const bytes = readFileSync(file);
    if (command === "check") {
      if (hasNames(bytes)) throw new Error(`${file} still has its name section: build with scripts/build-worker.sh, without --keep-names (ADR-0033)`);
      console.log("wasm-names: no name section");
      return;
    }
    const out = strip(bytes);
    if (!WebAssembly.validate(out)) throw new Error(`${file} is not valid without its name section`);
    // A rename, so that no reader ever sees half a module.
    writeFileSync(`${file}.tmp`, out);
    renameSync(`${file}.tmp`, file);
    console.log(`wasm-names: ${bytes.length} bytes, ${out.length} without the function names`);
    return;
  }
  if (command === "lookup") {
    if (args.length === 0 || args.some((offset) => !/^0x[0-9a-f]+$/i.test(offset))) throw new Error(usage);
    const bytes = readFileSync(MODULE);
    if (!hasNames(bytes)) throw new Error(`${MODULE} has no function names: build it with scripts/build-worker.sh --keep-names`);
    for (const offset of args) console.log(`${offset} ${functionAt(bytes, Number(offset)) ?? "(no function here)"}`);
    return;
  }
  throw new Error(usage);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`wasm-names: ${e.message}`);
    process.exit(1);
  }
}
