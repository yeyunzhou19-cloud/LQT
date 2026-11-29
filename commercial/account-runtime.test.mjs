import assert from "node:assert/strict";
import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { accountPath, accountRuntimeDir, readAccountFile, writeAccountFile, writeConnection } from "./account-runtime.mjs";

test("one account cannot read another's files or a connection secret", () => {
  const root = mkdtempSync(join(tmpdir(), "acct-runtime-"));
  const left = crypto.randomUUID();
  const right = crypto.randomUUID();
  assert.equal(accountRuntimeDir(root, "not-a-user"), null);
  const written = writeAccountFile(root, left, "tasks/note.txt", "only-left");
  assert.equal(typeof written, "string");
  assert.equal(readAccountFile(root, left, "tasks/note.txt").toString("utf8"), "only-left");
  assert.equal(readAccountFile(root, right, "tasks/note.txt"), null);
  assert.equal(accountPath(root, right, `../${left}/tasks/note.txt`), null);
  assert.equal(readAccountFile(root, left, `../${right}/tasks/note.txt`), null);
  assert.equal(accountPath(root, left, "/etc/passwd"), null);

  const home = accountRuntimeDir(root, left);
  const outside = join(root, "outside.txt");
  writeFileSync(outside, "outside");
  symlinkSync(outside, join(home.dir, "leak"));
  assert.equal(readAccountFile(root, left, "leak"), null);

  const saved = writeConnection(root, left, "notes", { label: "desk", token: "secret-token", ok: true });
  assert.deepEqual(saved, { label: "desk", ok: true });
  assert.equal(readAccountFile(root, right, "connections/notes.json"), null);
  assert.equal(readAccountFile(root, left, "connections/notes.json").toString("utf8").includes("secret-token"), false);
});
