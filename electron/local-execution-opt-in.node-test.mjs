import assert from "node:assert/strict";
import { chmodSync, lstatSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { localExecutionRecordEnabled, readLocalExecutionOptIn, writeLocalExecutionOptIn } from "./local-execution-opt-in.mjs";

test("computer control stays off until this desktop has turned it on", () => {
  const dir = mkdtempSync(join(tmpdir(), "lingqitu-local-execution-"));
  try {
    assert.equal(readLocalExecutionOptIn(dir), false);
    writeLocalExecutionOptIn(dir);
    assert.equal(readLocalExecutionOptIn(dir), true);
    const stat = lstatSync(join(dir, "local-execution.json"));
    assert.equal(localExecutionRecordEnabled(stat, { schemaVersion: 1, enabled: true, notice: "screenshot" }), false);
    assert.equal(localExecutionRecordEnabled({ isFile: () => true, isSymbolicLink: () => false, mode: 0o644 }, { schemaVersion: 1, enabled: true }, "linux"), false);
    assert.equal(localExecutionRecordEnabled({ isFile: () => true, isSymbolicLink: () => false, mode: 0o644 }, { schemaVersion: 1, enabled: true }, "win32"), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a POSIX-shared record or a link on any platform does not turn computer control on", () => {
  const dir = mkdtempSync(join(tmpdir(), "lingqitu-local-execution-loose-"));
  try {
    const file = join(dir, "local-execution.json");
    writeFileSync(file, `${JSON.stringify({ schemaVersion: 1, enabled: true })}\n`);
    chmodSync(file, 0o644);
    assert.equal(localExecutionRecordEnabled(lstatSync(file), { schemaVersion: 1, enabled: true }, "linux"), false);
    if (process.platform !== "win32") assert.equal(readLocalExecutionOptIn(dir), false);
    const linked = mkdtempSync(join(tmpdir(), "lingqitu-local-execution-link-"));
    try {
      symlinkSync(file, join(linked, "local-execution.json"));
      assert.equal(readLocalExecutionOptIn(linked), false);
    } finally {
      rmSync(linked, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing directory is not an opt-in", () => {
  assert.equal(readLocalExecutionOptIn(join(tmpdir(), "lingqitu-local-execution-missing", String(Date.now()))), false);
});
