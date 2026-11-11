import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newKeyPair, privateKey, publicKey, readUsage, signPass } from "../pass.mjs";
import {
  completeWithOpenAI, flushReports, handleChatCompletions, handleUs, hostedChatBody, loadUsState, pendingReports, queueUsage, runtimeBody,
  saveUsState, usConfigProblems,
} from "./server.mjs";

const shenzhen = newKeyPair();
const us = newKeyPair();
const szPrivate = privateKey(shenzhen.privateKey);
const passKey = publicKey(shenzhen.publicKey);
const usageKey = privateKey(us.privateKey);
const env = {
  OPENAI_API_KEY: "sk-test",
  OPENAI_MODEL: "fixed-model",
  LINGQITU_LK666_URL: "https://lk666.example/job",
  LINGQITU_LK666_KEY: "lk-test",
};

const hi = [{ role: "user", content: "hi" }];
const upstream = async () => { throw new Error("upstream"); };
const noReport = async () => { throw new Error("report"); };

test("the health check answers without a pass and touches neither the model nor Shenzhen", async () => {
  const deps = { passKey, complete: upstream, report: noReport };
  assert.deepEqual(await handleUs("GET", "/api/health", {}, deps), { status: 200, body: { ok: true } });
  assert.equal((await handleUs("GET", "/api/chat", {}, deps)).status, 404);
});

test("without a valid pass nothing reaches the model, whatever else is sent", async () => {
  const pass = signPass(szPrivate, { uid: "user-1", tid: "task-1" });
  const deps = { passKey, complete: upstream, report: noReport };
  assert.equal((await handleUs("POST", "/api/chat", { messages: hi, model: "gpt-other", taskId: "task-1", pass }, deps)).status, 400);
  assert.equal((await handleUs("POST", "/api/chat", { messages: hi, token: "ab".repeat(32), taskId: "task-1" }, deps)).status, 401);
  assert.equal((await handleUs("POST", "/api/cloud/run", { messages: hi, token: "ab".repeat(32), taskId: "task-9" }, deps)).status, 401);
  assert.equal((await handleUs("POST", "/api/chat", { messages: hi, taskId: "other", pass }, deps)).status, 401);
  assert.equal((await handleUs("POST", "/api/chat", { messages: hi, taskId: "task-1", pass: signPass(usageKey, { uid: "user-1", tid: "task-1" }) }, deps)).status, 401);
  const expired = signPass(szPrivate, { uid: "user-1", tid: "task-1" }, 0);
  assert.equal((await handleUs("POST", "/api/chat", { messages: hi, taskId: "task-1", pass: expired }, deps)).status, 401);
});

test("one pass buys one run, and its usage is reported for that task only", async () => {
  const pass = signPass(szPrivate, { uid: "user-2", tid: "task-2" });
  const reports = [];
  let seen = null;
  const deps = {
    passKey,
    complete: async (messages) => {
      seen = messages;
      return { status: 200, body: { choices: [{ message: { content: "好" } }] }, usage: { prompt_tokens: 3, completion_tokens: 1 } };
    },
    report: async (row) => { reports.push(row); },
  };
  const ok = await handleUs("POST", "/api/chat", { messages: [...hi, { role: "nope", content: "x" }], taskId: "task-2", pass }, deps);
  assert.equal(ok.status, 200);
  assert.deepEqual(seen, hi);
  assert.deepEqual(reports, [{ uid: "user-2", tid: "task-2", n: 0, ok: true, usage: { prompt_tokens: 3, completion_tokens: 1 } }]);
  assert.equal(JSON.stringify(ok.body).includes("user-2"), false);
  assert.equal((await handleUs("POST", "/api/chat", { messages: hi, taskId: "task-2", pass }, deps)).status, 409);
  assert.equal(reports.length, 1);

  const failing = signPass(szPrivate, { uid: "user-2", tid: "task-3" });
  const failed = await handleUs("POST", "/api/chat", { messages: hi, taskId: "task-3", pass: failing }, { passKey, complete: upstream, report: deps.report });
  assert.equal(failed.status, 502);
  assert.deepEqual(reports[1], { uid: "user-2", tid: "task-3", n: 0, ok: false, usage: undefined });
});

test("usage reports go to Shenzhen signed, and wait in order until it takes them", async () => {
  const sent = [];
  let down = true;
  const shenzhenHost = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    if (down) throw new Error("unreachable");
    return new Response("{}", { status: sent.length === 3 ? 409 : 200 });
  };
  queueUsage({ uid: "user-1", tid: "task-1", ok: true, usage: { prompt_tokens: 5, completion_tokens: 2 } }, usageKey);
  queueUsage({ uid: "user-1", tid: "task-2", ok: false }, usageKey);
  assert.equal(await flushReports("https://sz.example", shenzhenHost), false);
  assert.equal(pendingReports(), 2);

  const file = join(mkdtempSync(join(tmpdir(), "us-state-")), "state.json");
  saveUsState(file);
  assert.equal(readFileSync(file, "utf8").includes("hi"), false);
  loadUsState(join(file, "..", "missing.json"));
  assert.equal(pendingReports(), 0);
  loadUsState(file);
  assert.equal(pendingReports(), 2);

  down = false;
  assert.equal(await flushReports("https://sz.example", shenzhenHost), true);
  assert.equal(pendingReports(), 0);
  assert.equal(sent[1].url, "https://sz.example/api/cloud/usage");
  assert.deepEqual(Object.keys(sent[1].body), ["report"]);
  const usagePublic = publicKey(us.publicKey);
  assert.deepEqual(readUsage(usagePublic, sent[1].body.report), { uid: "user-1", tid: "task-1", n: 0, ok: true, usage: { prompt_tokens: 5, completion_tokens: 2 } });
  assert.equal(readUsage(usagePublic, sent[2].body.report).tid, "task-2");
});

test("a spent pass stays spent after a restart", async () => {
  const pass = signPass(szPrivate, { uid: "user-3", tid: "task-r" });
  const deps = { passKey, complete: async () => ({ status: 200, body: {} }), report: async () => {} };
  const file = join(mkdtempSync(join(tmpdir(), "us-state-")), "state.json");
  let saves = 0;
  assert.equal((await handleUs("POST", "/api/cloud/run", { messages: hi, taskId: "task-r", pass }, { ...deps, saved: () => { saves += 1; saveUsState(file); } })).status, 200);
  assert.equal(saves, 1);
  loadUsState(join(file, "..", "missing.json"));
  loadUsState(file);
  assert.equal((await handleUs("POST", "/api/chat", { messages: hi, taskId: "task-r", pass }, deps)).status, 409);
});

test("the runtime names every missing or unusable setting", () => {
  assert.deepEqual(usConfigProblems({}), [
    "OPENAI_API_KEY", "OPENAI_MODEL", "LINGQITU_US_STATE", "LINGQITU_PASS_VERIFY_KEY", "LINGQITU_USAGE_SIGNING_KEY", "LINGQITU_PAY_ORIGIN",
  ]);
  const good = {
    OPENAI_API_KEY: "sk", OPENAI_MODEL: "m", LINGQITU_US_STATE: "/tmp/us.json",
    LINGQITU_PASS_VERIFY_KEY: shenzhen.publicKey, LINGQITU_USAGE_SIGNING_KEY: us.privateKey, LINGQITU_PAY_ORIGIN: "https://sz.example",
  };
  assert.deepEqual(usConfigProblems(good), []);
  assert.deepEqual(usConfigProblems({ ...good, LINGQITU_PASS_VERIFY_KEY: shenzhen.privateKey }), ["LINGQITU_PASS_VERIFY_KEY"]);
  assert.deepEqual(usConfigProblems({ ...good, LINGQITU_PAY_ORIGIN: "http://sz.example" }), ["LINGQITU_PAY_ORIGIN"]);
  assert.deepEqual(usConfigProblems({ ...good, LINGQITU_PAY_ORIGIN: "http://127.0.0.1:8787" }), []);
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

const sse = (rows) => new Response(new ReadableStream({
  start(controller) {
    for (const row of rows) controller.enqueue(new TextEncoder().encode(row));
    controller.close();
  },
}), { headers: { "content-type": "text/event-stream" } });

const toolRequest = {
  messages: [{ role: "system", content: "be brief" }, { role: "user", content: "list files" }],
  tools: [{ type: "function", function: { name: "ls", parameters: { type: "object" } } }],
  stream: true,
  user: "dropped",
};

test("the harness route takes the pass as its bearer, keeps tools, and forces the model", async () => {
  const sent = [];
  const reports = [];
  const deps = {
    passKey, env, report: async (row) => { reports.push(row); },
    upstream: async (payload) => {
      sent.push(payload);
      return sse([
        'data: {"model":"fixed-model","choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"ls","arguments":"{}"}}]}}]}\n\n',
        'data: {"model":"fixed-model","choices":[],"usage":{"prompt_tokens":12,"comp',
        'letion_tokens":3}}\n\ndata: [DONE]\n\n',
      ]);
    },
  };
  const first = signPass(szPrivate, { uid: "user-7", tid: "task-7", n: 0 });
  const result = await handleChatCompletions(`Bearer ${first}`, toolRequest, deps);
  assert.equal(result.status, 200);
  let text = "";
  for await (const part of result.stream) text += part;
  assert.equal(text.includes("fixed-model"), false);
  assert.match(text, /"model":"lingqitu-us"/);
  assert.match(text, /"name":"ls"/);
  assert.match(text, /data: \[DONE\]/);
  assert.deepEqual(sent[0], {
    model: "fixed-model", messages: toolRequest.messages, tools: toolRequest.tools, stream: true, stream_options: { include_usage: true },
  });
  assert.deepEqual(reports, [{ uid: "user-7", tid: "task-7", n: 0, ok: true, usage: { prompt_tokens: 12, completion_tokens: 3 } }]);

  assert.equal((await handleChatCompletions(`Bearer ${first}`, toolRequest, deps)).status, 409);
  const second = signPass(szPrivate, { uid: "user-7", tid: "task-7", n: 1 });
  assert.equal((await handleChatCompletions(`Bearer ${second}`, toolRequest, deps)).status, 200);
});

test("the harness route refuses a missing pass, a chosen model, and anything that is not a chat", async () => {
  const deps = { passKey, env, upstream, report: noReport };
  const pass = () => `Bearer ${signPass(szPrivate, { uid: "u", tid: `t-${Math.random()}` })}`;
  assert.equal((await handleChatCompletions("", toolRequest, deps)).status, 401);
  assert.equal((await handleChatCompletions(`Bearer ${"ab".repeat(32)}`, toolRequest, deps)).status, 401);
  assert.equal((await handleChatCompletions(pass(), { ...toolRequest, model: "gpt-other" }, deps)).status, 400);
  assert.equal((await handleChatCompletions(pass(), { messages: [] }, deps)).status, 400);
  assert.equal((await handleChatCompletions(pass(), { messages: [{ role: "admin", content: "x" }] }, deps)).status, 400);
  assert.equal(hostedChatBody({ messages: hi, stream: false }, env).stream, undefined);
});

test("an upstream refusal is relayed only when the harness can act on it, and is reported as not billable", async () => {
  const reports = [];
  const report = async (row) => { reports.push(row); };
  const call = (response) => handleChatCompletions(`Bearer ${signPass(szPrivate, { uid: "u", tid: `t-${Math.random()}` })}`, { messages: hi }, {
    passKey, env, report, upstream: async () => response,
  });
  const long = await call(new Response(JSON.stringify({ error: { message: "maximum context length", code: "context_length_exceeded", param: "x" } }), { status: 400 }));
  assert.deepEqual(long, { status: 400, body: { error: { message: "maximum context length", code: "context_length_exceeded" } } });
  const keyProblem = await call(new Response(JSON.stringify({ error: { message: "Incorrect API key sk-test" } }), { status: 401 }));
  assert.equal(keyProblem.status, 502);
  assert.equal(JSON.stringify(keyProblem.body).includes("sk-test"), false);
  const plain = await call(new Response(JSON.stringify({ model: "fixed-model", usage: { prompt_tokens: 2, completion_tokens: 1 }, choices: [{ message: { content: "ok" } }] })));
  assert.equal(plain.body.model, "lingqitu-us");
  assert.deepEqual(reports.map((row) => row.ok), [false, false, true]);
});
