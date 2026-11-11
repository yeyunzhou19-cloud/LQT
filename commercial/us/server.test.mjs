import assert from "node:assert/strict";
import test from "node:test";
import { signPass } from "../pass.mjs";
import { handleUs } from "./server.mjs";

const secret = "test-pass-secret";

test("the runtime rejects a caller-chosen model and still accepts the current page body", async () => {
  process.env.LINGQITU_PASS_SECRET = secret;
  const pass = signPass(secret, { uid: "user-1", tid: "task-1" });
  const chosen = await handleUs("POST", "/api/chat", { messages: [{ role: "user", content: "hi" }], model: "gpt-other", taskId: "task-1", pass }, async () => {
    throw new Error("upstream");
  });
  assert.equal(chosen.status, 400);
  const current = await handleUs("POST", "/api/chat", { messages: [{ role: "user", content: "hi" }], token: "ab".repeat(32), taskId: "task-1" }, async (messages) => {
    assert.deepEqual(messages, [{ role: "user", content: "hi" }]);
    return { status: 200, body: { choices: [{ message: { content: "好" } }] } };
  });
  assert.equal(current.status, 200);
});

test("a valid pass reaches the fixed runtime and a mismatched task does not", async () => {
  process.env.LINGQITU_PASS_SECRET = secret;
  const pass = signPass(secret, { uid: "user-1", tid: "task-1" });
  let seen = null;
  const ok = await handleUs("POST", "/api/chat", {
    messages: [{ role: "user", content: "hi" }, { role: "nope", content: "x" }],
    taskId: "task-1",
    pass,
  }, async (messages) => {
    seen = messages;
    return { status: 200, body: { choices: [{ message: { content: "好" } }] } };
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(seen, [{ role: "user", content: "hi" }]);
  const wrong = await handleUs("POST", "/api/chat", { messages: [{ role: "user", content: "hi" }], taskId: "other", pass }, async () => {
    throw new Error("upstream");
  });
  assert.equal(wrong.status, 401);
  assert.equal(JSON.stringify(ok.body).includes("user-1"), false);
});
