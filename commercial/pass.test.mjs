import assert from "node:assert/strict";
import test from "node:test";
import { readPass, readUsage, signPass, signUsage } from "./pass.mjs";

test("a pass names the user and the task, and not the phone", () => {
  const pass = signPass("secret", { uid: "user-1", tid: "task-1" }, 1_000);
  const read = readPass("secret", pass, 1_000);
  assert.deepEqual(read, { uid: "user-1", tid: "task-1", exp: 1_000 + 5 * 60 * 1000 });
  assert.equal(pass.includes("138"), false);
  assert.equal(readPass("other", pass, 1_000), null);
  assert.equal(readPass("secret", pass, read.exp), null);
});

test("a usage report carries counts only, and is not a pass", () => {
  const report = signUsage("secret", { uid: "user-1", tid: "task-1", ok: true, usage: { prompt_tokens: 10.7, completion_tokens: -3, extra: "x" } });
  assert.deepEqual(readUsage("secret", report), { uid: "user-1", tid: "task-1", ok: true, usage: { prompt_tokens: 10, completion_tokens: 0 } });
  assert.equal(readUsage("other", report), null);
  assert.equal(readPass("secret", report), null);
  assert.equal(readUsage("secret", signPass("secret", { uid: "user-1", tid: "task-1" })), null);
});
