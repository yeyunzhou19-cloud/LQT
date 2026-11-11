import assert from "node:assert/strict";
import test from "node:test";
import { readPass, signPass } from "./pass.mjs";

test("a pass names the user and the task, and not the phone", () => {
  const pass = signPass("secret", { uid: "user-1", tid: "task-1" }, 1_000);
  const read = readPass("secret", pass, 1_000);
  assert.deepEqual(read, { uid: "user-1", tid: "task-1", exp: 1_000 + 5 * 60 * 1000 });
  assert.equal(pass.includes("138"), false);
  assert.equal(readPass("other", pass, 1_000), null);
  assert.equal(readPass("secret", pass, read.exp), null);
});
