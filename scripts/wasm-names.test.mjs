// node --test scripts/*.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { stripJsonc } from "./render-config.mjs";
import { functionAt, hasNames, sections, strip } from "./wasm-names.mjs";

const SCRIPT = fileURLToPath(new URL("./wasm-names.mjs", import.meta.url));
const SIZE = fileURLToPath(new URL("./wasm-size.sh", import.meta.url));

const str = (s) => [s.length, ...Buffer.from(s)];
const section = (id, content) => [id, content.length, ...content];
const custom = (name, content) => section(0, [...str(name), ...content]);
const HEADER = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];

// An imported memory and function (function index 0), then two of its own: `answer` returns 42
// and is exported, `other` returns 7. Both are in the name section, which has
// a section after it, as a later tool could write it.
const CODE_BEFORE = [
  ...HEADER,
  ...section(1, [2, 0x60, 0, 0, 0x60, 0, 1, 0x7f]),
  ...section(2, [2, ...str("env"), ...str("memory"), 2, 0, 1, ...str("env"), ...str("log"), 0, 0]),
  ...section(3, [2, 1, 1]),
  ...section(7, [1, ...str("answer"), 0, 1]),
];
// The first body's size is written in two bytes, as sizes over 127 are.
const CODE = section(10, [2, 0x84, 0, 0, 0x41, 42, 0x0b, 4, 0, 0x41, 7, 0x0b]);
const NAMES = custom("name", [
  ...section(0, str("module")),
  ...section(1, [3, 0, ...str("log"), 1, ...str("answer"), 2, ...str("other")]),
]);
const PRODUCERS = custom("producers", [0]);
const FULL = Buffer.from([...CODE_BEFORE, ...CODE, ...NAMES, ...PRODUCERS]);
const BARE = Buffer.from([...CODE_BEFORE, ...CODE, ...PRODUCERS]);
// The first body starts after the section's id and size, the count and its own size.
const ANSWER = CODE_BEFORE.length + 5;

const inFile = (bytes, use) => {
  const dir = mkdtempSync(join(tmpdir(), "wasm-names-"));
  try {
    const file = join(dir, "m.wasm");
    writeFileSync(file, bytes);
    return use(file, dir);
  } finally {
    rmSync(dir, { recursive: true });
  }
};
const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });

test("strip drops the name section and keeps every other byte", () => {
  assert.ok(hasNames(FULL));
  assert.deepEqual(strip(FULL), BARE);
  assert.deepEqual(strip(BARE), BARE);
});

test("a name section before the code is refused: dropping it would move the code", () => {
  const early = Buffer.from([...HEADER, ...NAMES, ...CODE_BEFORE.slice(HEADER.length), ...CODE]);
  assert.ok(WebAssembly.validate(early));
  assert.throws(() => strip(early), /before the code/);
});

test("the stripped module still runs", async () => {
  const { instance } = await WebAssembly.instantiate(strip(FULL), { env: { memory: new WebAssembly.Memory({ initial: 1 }), log() {} } });
  assert.equal(instance.exports.answer(), 42);
});

test("an offset names the function that holds it, past the imported ones", () => {
  assert.equal(functionAt(FULL, ANSWER), "answer");
  assert.equal(functionAt(FULL, ANSWER + 3), "answer");
  // The byte between them is the second body's size: no function.
  assert.equal(functionAt(FULL, ANSWER + 4), undefined);
  assert.equal(functionAt(FULL, ANSWER + 5), "other");
  assert.equal(functionAt(FULL, 0), undefined);
  assert.equal(functionAt(FULL, FULL.length), undefined);
});

test("a file that is no module, or is cut short, is refused", () => {
  assert.throws(() => sections(Buffer.from("<html>")), /not a WebAssembly module/);
  assert.throws(() => sections(FULL.subarray(0, FULL.length - 1)), /runs past its container/);
  assert.throws(() => sections(Buffer.from([...HEADER, 0, 0x80])), /bad LEB128/);
});

test("the command strips a file in place, and leaves a broken one as it was", () => {
  inFile(FULL, (file, dir) => {
    assert.equal(run("check", file).status, 1);
    assert.equal(run("strip", file).status, 0);
    assert.deepEqual(readFileSync(file), BARE);
    assert.equal(run("check", file).status, 0);
    assert.deepEqual(readdirSync(dir), ["m.wasm"]);
  });
  // Well-formed sections around a body V8 refuses.
  const broken = Buffer.from(FULL);
  broken[ANSWER + 1] = 0xff;
  inFile(broken, (file) => {
    const { status, stderr } = run("strip", file);
    assert.equal(status, 1);
    assert.match(stderr, /not valid/);
    assert.deepEqual(readFileSync(file), broken);
  });
});

test("the size check fails on a module that still has its names", () => {
  const size = (file) => spawnSync("bash", [SIZE, file], { encoding: "utf8" });
  inFile(FULL, (file) => {
    const { status, stderr } = size(file);
    assert.equal(status, 1);
    assert.match(stderr, /name section/);
  });
  inFile(BARE, (file) => assert.equal(size(file).status, 0));
});

test("every wrangler config builds with scripts/build-worker.sh", () => {
  for (const config of ["wrangler.jsonc", "wrangler.no-d1.jsonc"]) {
    const body = readFileSync(new URL(`../${config}`, import.meta.url), "utf8");
    assert.equal(JSON.parse(stripJsonc(body)).build.command, "scripts/build-worker.sh", config);
  }
});
