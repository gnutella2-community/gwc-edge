// node --test scripts/*.test.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./check-migrations.sh", import.meta.url));

/**
 * A repository whose main has two migrations, the first one edited before
 * SHA256SUMS froze them. Each step is a pull request, merged before the next.
 * Returns the check's result on the last one's merge commit, as CI sees it
 * before the merge, or after it with `merged`.
 */
function check(steps, { merged = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "gwc-migrations-"));
  const identity = ["-c", "user.name=t", "-c", "user.email=t@example.org", "-c", "commit.gpgsign=false"];
  try {
    const git = (...args) => execFileSync("git", [...identity, ...args], { cwd: root, stdio: "pipe" });
    const commit = () => {
      git("add", "-A");
      git("commit", "-q", "--allow-empty", "-m", "step");
    };
    const main = () => git("update-ref", "refs/remotes/origin/main", "HEAD");
    const dir = join(root, "migrations");
    mkdirSync(dir);
    mkdirSync(join(root, "scripts"));
    copyFileSync(SCRIPT, join(root, "scripts/check-migrations.sh"));
    git("init", "-q", "-b", "main");
    write(dir, "0001_a.sql", "CREATE TABLE draft (x);");
    commit();
    write(dir, "0001_a.sql", "CREATE TABLE a (x);");
    write(dir, "0002_b.sql", "CREATE TABLE b (x);");
    sum(dir);
    commit();
    main();
    for (const step of steps) {
      main();
      git("checkout", "-q", "-B", "pr");
      step(dir);
      commit();
      git("checkout", "-q", "main");
      git("merge", "-q", "--no-ff", "-m", "merge", "pr");
    }
    if (merged) main();
    const r = spawnSync("bash", [join(root, "scripts/check-migrations.sh")], { cwd: root, encoding: "utf8" });
    return { ok: r.status === 0, err: r.stderr };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const write = (dir, name, sql) => writeFileSync(join(dir, name), `${sql}\n`);
/** A step that writes one migration and lists it. */
const put = (name, sql) => (dir) => {
  write(dir, name, sql);
  sum(dir);
};
const nothing = () => {};
const PASS = { ok: true, err: "" };
const EDIT = put("0001_a.sql", "CREATE TABLE a (x, y);");

/** Write SHA256SUMS for what is in `dir`, as `sha256sum *.sql` does. */
function sum(dir) {
  const hash = (f) => createHash("sha256").update(readFileSync(join(dir, f))).digest("hex");
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  writeFileSync(join(dir, "SHA256SUMS"), files.map((f) => `${hash(f)}  ${f}\n`).join(""));
}

test("no change, and a new listed migration, pass", () => {
  assert.deepEqual(check([nothing]), PASS);
  assert.deepEqual(check([put("0003_c.sql", "CREATE TABLE c (x);")]), PASS);
  assert.deepEqual(check([put("0003_c.sql", "CREATE TABLE c (x);")], { merged: true }), PASS);
});

const REFUSED = {
  "a migration edited together with its hash": [EDIT, /0001_a\.sql is not as it was merged/],
  "a migration removed together with its line": [
    (dir) => {
      rmSync(join(dir, "0002_b.sql"));
      sum(dir);
    },
    /0002_b\.sql is not as it was merged/,
  ],
  "a migration renamed": [
    (dir) => {
      renameSync(join(dir, "0002_b.sql"), join(dir, "0003_b.sql"));
      sum(dir);
    },
    /0002_b\.sql is not as it was merged/,
  ],
  "a new migration that sorts before a merged one": [
    put("0002_a.sql", "CREATE TABLE c (x);"),
    /0002_a\.sql is new, but sorts before migrations\/0002_b\.sql/,
  ],
  "a migration edited without its hash": [
    (dir) => write(dir, "0001_a.sql", "CREATE TABLE a (x, y);"),
    /does not match SHA256SUMS/,
  ],
  "a new migration that is not listed": [
    (dir) => write(dir, "0003_c.sql", "CREATE TABLE c (x);"),
    /must be listed/,
  ],
  "a new migration listed without a hash": [
    (dir) => {
      write(dir, "0003_c.sql", "CREATE TABLE c (x);");
      appendFileSync(join(dir, "SHA256SUMS"), "broken  0003_c.sql\n");
    },
    /not a .* line of SHA256SUMS: 3:broken/,
  ],
};
for (const [name, [step, message]] of Object.entries(REFUSED)) {
  test(`${name} is refused`, () => {
    const r = check([step]);
    assert.equal(r.ok, false);
    assert.match(r.err, message);
  });
}

test("a change that reached main is refused in every later run, until it is undone", () => {
  const drop = (dir) => {
    rmSync(join(dir, "0001_a.sql"));
    sum(dir);
  };
  for (const merged of [true, false]) {
    for (const change of [EDIT, drop]) {
      const later = check([change, nothing, nothing], { merged });
      assert.equal(later.ok, false);
      assert.match(later.err, /0001_a\.sql is not as it was merged/);
      assert.deepEqual(check([change, nothing, put("0001_a.sql", "CREATE TABLE a (x);")], { merged }), PASS);
    }
  }
});

test("a migration merged after the first ones is frozen too", () => {
  const r = check([put("0003_c.sql", "CREATE TABLE c (x);"), put("0003_c.sql", "CREATE TABLE c (x, y);")]);
  assert.equal(r.ok, false);
  assert.match(r.err, /0003_c\.sql is not as it was merged/);
});
