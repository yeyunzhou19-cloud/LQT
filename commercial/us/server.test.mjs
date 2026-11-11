import assert from "node:assert/strict";
import test from "node:test";
import { readUsage, signPass } from "../pass.mjs";
import { completeWithOpenAI, handleUs, reportUsage, runtimeBody } from "./server.mjs";

const secret = "test-pass-secret";
const env = {
  OPENAI_API_KEY: "sk-test",
  OPENAI_MODEL: "fixed-model",
  LINGQITU_LK666_URL: "https://lk666.example/job",
  LINGQITU_LK666_KEY: "lk-test",
};

process.env.LINGQITU_PASS_SECRET = secret;
const hi = [{ role: "user", content: "hi" }];
const upstream = async () => { throw new Error("upstream"); };
const noReport = async () => { throw new Error("report"); };

test("without a valid pass nothing reaches the model, whatever else is sent", async () => {
  const pass = signPass(secret, { uid: "user-1", tid: "task-1" });
  const deps = { complete: upstream, report: noReport };
  assert.equal((await handleUs("POST", "/api/chat", { messages: hi, model: "gpt-other", taskId: "task-1", pass }, deps)).status, 400);
  assert.equal((await handleUs("POST", "/api/chat", { messages: hi, token: "ab".repeat(32), taskId: "task-1" }, deps)).status, 401);
  assert.equal((await handleUs("POST", "/api/cloud/run", { messages: hi, token: "ab".repeat(32), taskId: "task-9" }, deps)).status, 401);
  assert.equal((await handleUs("POST", "/api/chat", { messages: hi, taskId: "other", pass }, deps)).status, 401);
  assert.equal((await handleUs("POST", "/api/chat", { messages: hi, taskId: "task-1", pass: signPass("not-ours", { uid: "user-1", tid: "task-1" }) }, deps)).status, 401);
  const expired = signPass(secret, { uid: "user-1", tid: "task-1" }, 0);
  assert.equal((await handleUs("POST", "/api/chat", { messages: hi, taskId: "task-1", pass: expired }, deps)).status, 401);
});

test("one pass buys one run, and its usage is reported for that task only", async () => {
  const pass = signPass(secret, { uid: "user-2", tid: "task-2" });
  const reports = [];
  let seen = null;
  const deps = {
    complete: async (messages) => {
      seen = messages;
      return { status: 200, body: { choices: [{ message: { content: "好" } }] }, usage: { prompt_tokens: 3, completion_tokens: 1 } };
    },
    report: async (row) => { reports.push(row); },
  };
  const ok = await handleUs("POST", "/api/chat", { messages: [...hi, { role: "nope", content: "x" }], taskId: "task-2", pass }, deps);
  assert.equal(ok.status, 200);
  assert.deepEqual(seen, hi);
  assert.deepEqual(reports, [{ uid: "user-2", tid: "task-2", ok: true, usage: { prompt_tokens: 3, completion_tokens: 1 } }]);
  assert.equal(JSON.stringify(ok.body).includes("user-2"), false);
  assert.equal((await handleUs("POST", "/api/chat", { messages: hi, taskId: "task-2", pass }, deps)).status, 409);
  assert.equal(reports.length, 1);

  const failing = signPass(secret, { uid: "user-2", tid: "task-3" });
  const failed = await handleUs("POST", "/api/chat", { messages: hi, taskId: "task-3", pass: failing }, { complete: upstream, report: deps.report });
  assert.equal(failed.status, 502);
  assert.deepEqual(reports[1], { uid: "user-2", tid: "task-3", ok: false, usage: undefined });
});

test("the usage report goes to Shenzhen signed, with counts and ids only", async () => {
  const sent = [];
  const reported = await reportUsage(
    { uid: "user-1", tid: "task-1", ok: true, usage: { prompt_tokens: 5, completion_tokens: 2 } },
    { LINGQITU_PASS_SECRET: secret, LINGQITU_PAY_ORIGIN: "https://sz.example" },
    async (url, init) => { sent.push({ url: String(url), body: JSON.parse(init.body) }); return new Response("{}"); },
  );
  assert.equal(reported, true);
  assert.equal(sent[0].url, "https://sz.example/api/cloud/usage");
  assert.deepEqual(Object.keys(sent[0].body), ["report"]);
  assert.deepEqual(readUsage(secret, sent[0].body.report), { uid: "user-1", tid: "task-1", ok: true, usage: { prompt_tokens: 5, completion_tokens: 2 } });
  assert.equal(await reportUsage({ uid: "u", tid: "t", ok: true }, { LINGQITU_PASS_SECRET: secret }, upstream), false);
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
  assert.deepEqual(result.usage, { prompt_tokens: 16, completion_tokens: 6 });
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
