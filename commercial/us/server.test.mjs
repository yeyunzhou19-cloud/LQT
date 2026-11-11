import assert from "node:assert/strict";
import test from "node:test";
import { signPass } from "../pass.mjs";
import { completeWithOpenAI, handleUs, runtimeBody } from "./server.mjs";

const secret = "test-pass-secret";
const env = {
  OPENAI_API_KEY: "sk-test",
  OPENAI_MODEL: "fixed-model",
  LINGQITU_LK666_URL: "https://lk666.example/job",
  LINGQITU_LK666_KEY: "lk-test",
};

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
  const handed = await handleUs("POST", "/api/cloud/run", { messages: [{ role: "user", content: "hi" }], token: "ab".repeat(32), taskId: "task-9" }, async () => {
    throw new Error("upstream");
  });
  assert.equal(handed.body.taskId, "task-9");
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

test("the fixed model answers, and a video job is sent to lk666", async () => {
  const seen = [];
  const result = await completeWithOpenAI([{ role: "user", content: "做成视频" }], env, async (url, init) => {
    seen.push({ url, body: JSON.parse(init.body) });
    if (url === "https://api.openai.com/v1/chat/completions" && seen.length === 1) {
      return new Response(JSON.stringify({
        usage: { prompt_tokens: 10, completion_tokens: 4 },
        choices: [{ message: { content: "", tool_calls: [{ id: "call-1", function: { name: "lk666", arguments: "{\"job\":\"一段产品视频\"}" } }] } }],
      }));
    }
    if (url === env.LINGQITU_LK666_URL) {
      assert.equal(init.headers.authorization, "Bearer lk-test");
      return new Response(JSON.stringify({ result: "video-ready" }));
    }
    return new Response(JSON.stringify({
      usage: { prompt_tokens: 6, completion_tokens: 2 },
      choices: [{ message: { content: "视频好了" } }],
    }));
  });
  assert.equal(result.body.choices[0].message.content, "视频好了");
  assert.deepEqual(result.body.usage, { prompt_tokens: 16, completion_tokens: 6 });
  assert.equal(seen[0].body.model, "fixed-model");
  assert.equal(seen[0].body.tools[0].function.name, "lk666");
  assert.equal(seen[1].url, env.LINGQITU_LK666_URL);
  assert.deepEqual(seen[1].body, { job: "一段产品视频" });
  assert.equal(runtimeBody([{ role: "user", content: "hi" }], { OPENAI_MODEL: "fixed-model" }).tools, undefined);
  const closed = await completeWithOpenAI([{ role: "user", content: "hi" }], {}, async () => {
    throw new Error("upstream");
  });
  assert.equal(closed.status, 503);
});
