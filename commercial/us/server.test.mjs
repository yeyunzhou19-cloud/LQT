import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newKeyPair, privateKey, publicKey, readUsage, signPass } from "../pass.mjs";
import {
  completeWithLk666, completeWithOpenAI, flushReports, handleChatCompletions, handleResponses, handleUs, handleVideo, loadUsState, pendingReports, queueUsage,
  saveUsState, usConfigProblems,
} from "./server.mjs";
import { chatAsResponsesBody, hostedResponsesBody, hostedToolSettings } from "./responses.mjs";
import { handleComputerDesktop } from "./computer.mjs";

const shenzhen = newKeyPair();
const us = newKeyPair();
const szPrivate = privateKey(shenzhen.privateKey);
const passKey = publicKey(shenzhen.publicKey);
const usageKey = privateKey(us.privateKey);
const env = {
  OPENAI_API_KEY: "sk-test",
  OPENAI_MODEL: "fixed-model",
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
  queueUsage({ uid: "user-1", tid: "task-1", ok: true, usage: { prompt_tokens: 5, completion_tokens: 2 }, messages: hi }, usageKey);
  queueUsage({ uid: "user-1", tid: "task-2", ok: false }, usageKey);
  assert.equal(await flushReports("https://sz.example", shenzhenHost), false);
  assert.equal(pendingReports(), 2);

  const file = join(mkdtempSync(join(tmpdir(), "us-state-")), "state.json");
  saveUsState(file);
  const snapshot = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(snapshot.outbox.length, 2);
  for (const report of snapshot.outbox) {
    const payload = JSON.parse(Buffer.from(report.split(".")[0], "base64url").toString("utf8"));
    assert.deepEqual(Object.keys(payload).sort(), ["k", "n", "ok", "tid", "uid", "usage", "v"]);
    assert.deepEqual(Object.keys(payload.usage).sort(), ["completion_tokens", "prompt_tokens"]);
  }
  assert.equal(JSON.stringify({ ...snapshot, outbox: [] }).includes(JSON.stringify(hi)), false);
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

test("hosted tools default to web search and images, file search needs vector stores, and a bad list stops the runtime", () => {
  assert.deepEqual(hostedToolSettings({}), { tools: [{ type: "web_search" }, { type: "image_generation" }], problem: null });
  assert.deepEqual(hostedToolSettings({ LINGQITU_US_VECTOR_STORES: "vs_1, vs_2" }).tools.at(-1), { type: "file_search", vector_store_ids: ["vs_1", "vs_2"] });
  assert.deepEqual(hostedToolSettings({ LINGQITU_US_TOOLS: "" }), { tools: [], problem: null });
  assert.deepEqual(hostedToolSettings({ LINGQITU_US_TOOLS: "web_search" }).tools, [{ type: "web_search" }]);
  assert.equal(hostedToolSettings({ LINGQITU_US_TOOLS: "file_search" }).problem, "LINGQITU_US_TOOLS");
  assert.equal(hostedToolSettings({ LINGQITU_US_TOOLS: "web_search,speech" }).problem, "LINGQITU_US_TOOLS");
  const good = {
    OPENAI_API_KEY: "sk", OPENAI_MODEL: "m", LINGQITU_US_STATE: "/tmp/us.json",
    LINGQITU_PASS_VERIFY_KEY: shenzhen.publicKey, LINGQITU_USAGE_SIGNING_KEY: us.privateKey, LINGQITU_PAY_ORIGIN: "https://sz.example",
  };
  assert.deepEqual(usConfigProblems({ ...good, LINGQITU_US_TOOLS: "code_interpreter" }), ["LINGQITU_US_TOOLS"]);
  assert.deepEqual(usConfigProblems({ ...good, LINGQITU_US_DATABASE_URL: "postgresql://lingqitu@127.0.0.1/lingqitu_us" }), ["LINGQITU_US_STATE", "LINGQITU_US_DATABASE_URL"]);
  assert.deepEqual(usConfigProblems({ ...good, LINGQITU_US_STATE: "", LINGQITU_US_DATABASE_URL: "postgresql://lingqitu@127.0.0.1/lingqitu_us" }), []);
  assert.deepEqual(usConfigProblems({ ...good, LINGQITU_LK666_URL: "http://lk666.example/job" }), ["LINGQITU_LK666_URL"]);
});

const sse = (events) => new Response(new ReadableStream({
  start(controller) {
    const text = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
    const encoded = new TextEncoder().encode(text);
    const cut = Math.floor(encoded.length / 2);
    controller.enqueue(encoded.slice(0, cut));
    controller.enqueue(encoded.slice(cut));
    controller.close();
  },
}), { headers: { "content-type": "text/event-stream" } });

const hostTools = [{ type: "web_search" }, { type: "image_generation" }, { type: "file_search", vector_store_ids: ["vs_secret"] }];
const harnessRequest = {
  instructions: "be brief",
  input: [{ role: "user", content: "list files" }],
  tools: [{ type: "function", name: "ls", parameters: { type: "object" }, strict: false }],
  stream: true,
  reasoning: { summary: "auto" },
  store: true,
  previous_response_id: "resp_other",
  user: "dropped",
};
const finished = (output, usage = { input_tokens: 12, output_tokens: 3 }) => ({
  type: "response.completed",
  response: { id: "resp_1", model: "fixed-model", status: "completed", tools: hostTools, output, usage },
});
const callItem = { type: "function_call", id: "fc_1", call_id: "c1", name: "ls", arguments: "{}" };

const collect = async (result) => {
  let text = "";
  for await (const part of result.stream) text += part;
  return text;
};

test("the harness route spends the pass, forces the model and storage off, and adds hosted tools to a turn only", async () => {
  const sent = [];
  const reports = [];
  const deps = {
    passKey, env, hosted: hostTools, report: async (row) => { reports.push(row); },
    upstream: async (payload) => {
      sent.push(payload);
      return sse([
        { type: "response.created", response: { id: "resp_1", model: "fixed-model", tools: hostTools } },
        { type: "response.output_item.done", output_index: 0, item: callItem },
        finished([callItem]),
      ]);
    },
  };
  const turn = signPass(szPrivate, { uid: "user-7", tid: "task-7", n: 0 });
  const result = await handleResponses(`Bearer ${turn}`, harnessRequest, deps);
  assert.equal(result.status, 200);
  const text = await collect(result);
  assert.equal(text.includes("fixed-model"), false);
  assert.equal(text.includes("vs_secret"), false);
  assert.match(text, /"model":"lingqitu-us"/);
  assert.match(text, /"name":"ls"/);
  assert.match(text, /^event: response\.created$/m);
  assert.deepEqual(sent[0], {
    model: "fixed-model",
    instructions: "be brief",
    input: harnessRequest.input,
    stream: true,
    reasoning: { summary: "auto" },
    tools: [...harnessRequest.tools, ...hostTools],
    store: false,
    include: ["reasoning.encrypted_content"],
  });
  assert.deepEqual(reports, [{ uid: "user-7", tid: "task-7", n: 0, ok: true, usage: { prompt_tokens: 12, completion_tokens: 3 } }]);
  assert.equal((await handleResponses(`Bearer ${turn}`, harnessRequest, deps)).status, 409);

  const helper = signPass(szPrivate, { uid: "user-7", tid: "helper-1", kind: "helper" });
  await collect(await handleResponses(`Bearer ${helper}`, { input: "title this", stream: true }, deps));
  assert.equal(sent[1].tools, undefined);
  assert.equal(sent[1].input, "title this");
});

test("the harness route refuses a missing pass, a chosen model, another caller's items and a hosted tool it was not given", async () => {
  const deps = { passKey, env, hosted: hostTools, upstream: async () => { throw new Error("upstream"); }, report: async () => { throw new Error("report"); } };
  const pass = () => `Bearer ${signPass(szPrivate, { uid: "u", tid: `t-${Math.random()}` })}`;
  assert.equal((await handleResponses("", harnessRequest, deps)).status, 401);
  assert.equal((await handleResponses(`Bearer ${"ab".repeat(32)}`, harnessRequest, deps)).status, 401);
  assert.equal((await handleResponses(pass(), { ...harnessRequest, model: "gpt-other" }, deps)).status, 400);
  assert.equal((await handleResponses(pass(), { ...harnessRequest, model: "fixed-model" }, deps)).status, 400);
  assert.equal(hostedResponsesBody({ input: "hi", model: "lingqitu-us" }, env, []).model, "fixed-model");
  assert.equal((await handleResponses(pass(), { input: [] }, deps)).status, 400);
  assert.equal((await handleResponses(pass(), { input: [{ type: "item_reference", id: "msg_other" }] }, deps)).status, 400);
  assert.equal((await handleResponses(pass(), { input: "hi", tools: [{ type: "web_search" }] }, deps)).status, 400);
  assert.equal(hostedResponsesBody({ input: "hi", stream: false }, env, []).stream, undefined);
});

test("an upstream failure is relayed only when the caller can act on it, and is reported as not billable", async () => {
  const reports = [];
  const call = (response, body = { input: "hi" }) => handleResponses(`Bearer ${signPass(szPrivate, { uid: "u", tid: `t-${Math.random()}` })}`, body, {
    passKey, env, report: async (row) => { reports.push(row); }, upstream: async () => response,
  });
  const long = await call(new Response(JSON.stringify({ error: { message: "maximum context length", code: "context_length_exceeded", param: "input" } }), { status: 400 }));
  assert.deepEqual(long, { status: 400, body: { error: { message: "maximum context length", code: "context_length_exceeded", param: "input" } } });
  const keyProblem = await call(new Response(JSON.stringify({ error: { message: "Incorrect API key sk-test" } }), { status: 401 }));
  assert.equal(keyProblem.status, 502);
  assert.equal(JSON.stringify(keyProblem.body).includes("sk-test"), false);
  const midway = await collect(await call(sse([
    { type: "response.created", response: { id: "r", model: "fixed-model" } },
    { type: "response.failed", response: { id: "r", model: "fixed-model", error: { code: "server_error", message: "org-123 internal detail" } } },
  ]), { input: "hi", stream: true }));
  assert.equal(midway.includes("org-123"), false);
  assert.match(midway, /"code":"server_error"/);
  const plain = await call(new Response(JSON.stringify({ id: "r", model: "fixed-model", status: "completed", tools: hostTools, output: [], usage: { input_tokens: 2, output_tokens: 1 } })));
  assert.equal(plain.body.model, "lingqitu-us");
  assert.equal(plain.body.tools, undefined);
  assert.deepEqual(reports.map((row) => row.ok), [false, false, false, true]);
});

const toolRequest = {
  messages: [
    { role: "system", content: "be brief" },
    { role: "user", content: [{ type: "text", text: "what is this" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] },
    { role: "assistant", content: "", tool_calls: [{ id: "c0", type: "function", function: { name: "ls", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "c0", content: "a.txt" },
  ],
  tools: [{ type: "function", function: { name: "ls", parameters: { type: "object" } } }],
  stream: true,
  reasoning_effort: "none",
  max_tokens: 500,
  seed: 1,
};

test("a Chat Completions caller is answered over Responses, without image results it could not show", async () => {
  const sent = [];
  const reports = [];
  const deps = {
    passKey, env, hosted: hostTools, report: async (row) => { reports.push(row); },
    upstream: async (payload) => {
      sent.push(payload);
      return sse([
        { type: "response.created", response: { id: "resp_9", created_at: 1, model: "fixed-model" } },
        { type: "response.output_text.delta", item_id: "m1", delta: "你" },
        { type: "response.output_text.delta", item_id: "m1", delta: "好" },
        { type: "response.output_item.done", output_index: 1, item: callItem },
        finished([callItem], { input_tokens: 9, output_tokens: 4 }),
      ]);
    },
  };
  const result = await handleChatCompletions(`Bearer ${signPass(szPrivate, { uid: "user-8", tid: "task-8" })}`, toolRequest, deps);
  const text = await collect(result);
  assert.deepEqual(sent[0], {
    model: "fixed-model",
    input: [
      { role: "user", content: [{ type: "input_text", text: "what is this" }, { type: "input_image", image_url: "data:image/png;base64,AAAA", detail: "auto" }] },
      { type: "function_call", call_id: "c0", name: "ls", arguments: "{}" },
      { type: "function_call_output", call_id: "c0", output: "a.txt" },
    ],
    instructions: "be brief",
    stream: true,
    max_output_tokens: 500,
    reasoning: { effort: "none" },
    tools: [{ type: "function", name: "ls", description: undefined, parameters: { type: "object" }, strict: false }, hostTools[0], hostTools[2]],
    store: false,
    include: ["reasoning.encrypted_content"],
  });
  const chunks = text.split("\n\n").filter(Boolean);
  assert.equal(chunks.at(-1), "data: [DONE]");
  const rows = chunks.slice(0, -1).map((chunk) => JSON.parse(chunk.replace(/^data: /, "")));
  assert.equal(rows.map((row) => row.choices[0]?.delta?.content ?? "").join(""), "你好");
  assert.deepEqual(rows.find((row) => row.choices[0]?.delta?.tool_calls)?.choices[0].delta.tool_calls, [{ index: 0, id: "c1", type: "function", function: { name: "ls", arguments: "{}" } }]);
  assert.equal(rows.find((row) => row.choices[0]?.finish_reason)?.choices[0].finish_reason, "tool_calls");
  assert.deepEqual(rows.at(-1).usage, { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 });
  assert.equal(rows.every((row) => row.model === "lingqitu-us"), true);
  assert.deepEqual(reports, [{ uid: "user-8", tid: "task-8", n: 0, ok: true, usage: { prompt_tokens: 9, completion_tokens: 4 } }]);

  assert.equal(chatAsResponsesBody({ messages: [{ role: "admin", content: "x" }] }, env, []), null);
  assert.equal((await handleChatCompletions(`Bearer ${signPass(szPrivate, { uid: "u", tid: "t-x" })}`, { ...toolRequest, model: "gpt-other" }, deps)).status, 400);
  const plain = await handleChatCompletions(`Bearer ${signPass(szPrivate, { uid: "u", tid: "t-y" })}`, { messages: hi }, {
    ...deps,
    upstream: async () => new Response(JSON.stringify({ id: "r", status: "completed", model: "fixed-model", output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }], usage: { input_tokens: 1, output_tokens: 1 } })),
  });
  assert.equal(plain.body.choices[0].message.content, "ok");
  assert.equal(plain.body.choices[0].finish_reason, "stop");
  assert.equal(plain.body.model, "lingqitu-us");
});

test("completeWithOpenAI still asks Responses for plain text, and is not what /api/chat calls", async () => {
  const seen = [];
  const result = await completeWithOpenAI([{ role: "system", content: "简短" }, { role: "user", content: "今天天气" }], env, async (url, init) => {
    seen.push({ url, body: JSON.parse(init.body), authorization: init.headers.authorization });
    return new Response(JSON.stringify({
      status: "completed",
      output: [
        { type: "web_search_call", id: "ws_1", status: "completed" },
        { type: "message", content: [{ type: "output_text", text: "晴" }] },
      ],
      usage: { input_tokens: 10, output_tokens: 4 },
    }));
  }, hostTools);
  assert.equal(seen[0].url, "https://api.openai.com/v1/responses");
  assert.equal(seen[0].authorization, "Bearer sk-test");
  assert.equal(seen[0].body.model, "fixed-model");
  assert.equal(seen[0].body.instructions, "简短");
  assert.deepEqual(seen[0].body.tools, [hostTools[0], hostTools[2]]);
  assert.equal(seen[0].body.store, false);
  assert.deepEqual(result, { status: 200, body: { choices: [{ message: { content: "晴" } }], usage: { prompt_tokens: 10, completion_tokens: 4 } }, usage: { prompt_tokens: 10, completion_tokens: 4 } });
  assert.equal((await completeWithOpenAI(hi, {}, async () => { throw new Error("upstream"); })).status, 503);
});

test("a video is submitted and fetched, and a failed submit is reported so the hold can be refunded", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "us-video-")), "state.json");
  loadUsState(join(file, "..", "missing.json"));
  const reports = [];
  const lk = { LINGQITU_LK666_URL: "https://lk666.example/v1/videos", LINGQITU_LK666_KEY: "lk-test" };
  const deps = {
    passKey, env: lk, report: async (row) => { reports.push(row); }, saved: () => saveUsState(file),
    submit: async (job) => ({ upstream: `up-${job.length}`, status: "pending" }),
    fetchJob: async () => ({ status: "pending" }),
  };
  const pass = signPass(szPrivate, { uid: "user-9", tid: "video-1", kind: "video" });
  const opened = await handleVideo("POST", "/api/video", { pass, job: "一段产品视频" }, deps);
  assert.equal(opened.body.status, "pending");
  assert.equal(opened.body.result, undefined);
  assert.equal(readFileSync(file, "utf8").includes("产品视频"), false);
  assert.equal(readFileSync(file, "utf8").includes("lk-test"), false);
  assert.equal((await handleVideo("POST", "/api/video", { pass, job: "一段产品视频" }, deps)).status, 409);
  assert.equal((await handleVideo("POST", "/api/video", { pass: signPass(szPrivate, { uid: "user-9", tid: "turn-1" }), job: "一段产品视频" }, deps)).status, 401);
  assert.equal((await handleResponses(`Bearer ${signPass(szPrivate, { uid: "user-9", tid: "video-2", kind: "video" })}`, { input: "hi" }, { passKey, env, upstream, report: noReport })).status, 401);

  deps.fetchJob = async (upstream) => ({ status: "done", result: `ready:${upstream}` });
  const done = await handleVideo("GET", `/api/video/${opened.body.id}`, {}, deps);
  assert.deepEqual(done.body, { ok: true, id: opened.body.id, status: "done", result: "ready:up-6" });
  assert.deepEqual(reports, [{ uid: "user-9", tid: "video-1", n: 0, ok: true, usage: { prompt_tokens: 0, completion_tokens: 0 } }]);
  loadUsState(file);
  assert.equal((await handleVideo("GET", `/api/video/${opened.body.id}`, {}, deps)).body.status, "done");
  assert.equal(reports.length, 1);

  const failing = signPass(szPrivate, { uid: "user-9", tid: "video-3", kind: "video" });
  const failed = await handleVideo("POST", "/api/video", { pass: failing, job: "另一段" }, { ...deps, submit: async () => null });
  assert.equal(failed.status, 502);
  assert.equal(reports.at(-1).ok, false);
  assert.equal((await handleVideo("POST", "/api/video", { pass: signPass(szPrivate, { uid: "u", tid: "v", kind: "video" }), job: "x" }, { ...deps, env: {} })).status, 503);
});

test("a screen pass opens the computer on the US host and cannot buy a model call", async () => {
  const pass = signPass(szPrivate, { uid: "acct-1", tid: "dsk-1", kind: "screen" }, 1_000);
  const chat = await handleUs("POST", "/api/chat", { pass, taskId: "dsk-1", messages: hi }, { passKey, complete: upstream, report: noReport, now: 1_000 });
  assert.equal(chat.status, 401);
  const model = await handleResponses(`Bearer ${pass}`, { input: "hi" }, { passKey, env, upstream, report: noReport, now: 1_000 });
  assert.equal(model.status, 401);
  let opened = 0;
  const screen = await handleComputerDesktop("GET", `Bearer ${pass}`, {
    passKey,
    now: 1_000,
    openComputer: async (uid) => {
      opened += 1;
      assert.equal(uid, "acct-1");
      return { joinUrl: "https://203.0.113.10:6901/" };
    },
  });
  assert.equal(screen.status, 200);
  assert.equal(screen.body.url, `https://203.0.113.10:6901/#${pass}`);
  assert.equal(screen.body.accountId, "acct-1");
  const missing = await handleComputerDesktop("GET", "Bearer no", {
    passKey,
    now: 1_000,
    openComputer: async () => { opened += 1; return { joinUrl: "https://203.0.113.10:6901/" }; },
  });
  assert.equal(missing.status, 401);
  assert.equal(opened, 1);
  const unpaid = await handleComputerDesktop("GET", `Bearer ${pass}`, {
    passKey,
    now: 1_000,
    openComputer: async () => { const error = new Error("quota"); error.code = "quota"; throw error; },
  });
  assert.equal(unpaid.status, 402);
  assert.equal(unpaid.body.url, undefined);
});

test("an entitled web chat is answered by lk666, and a later backup is still a successful turn", async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    const href = String(url);
    seen.push({ url: href, body: JSON.parse(init.body), authorization: init.headers.authorization });
    assert.equal(new URL(href).hostname === "api.openai.com" || new URL(href).hostname === "us.vgyryo.com", false);
    if (seen.length === 1) return { ok: false, status: 502, text: async () => "no" };
    return { ok: true, status: 200, text: async () => JSON.stringify({ content: [{ type: "text", text: "好" }] }) };
  };
  const pass = signPass(szPrivate, { uid: "user-1", tid: "task-lk" });
  const reports = [];
  const result = await handleUs("POST", "/api/chat", {
    messages: hi,
    taskId: "task-lk",
    pass,
    key: "caller-supplied-key",
    model: undefined,
  }, {
    passKey,
    complete: (messages) => completeWithLk666(messages, { LINGQITU_LK666_KEY: "fixture-lk666-key", OPENAI_API_KEY: "sk-test" }, fetchImpl),
    report: async (row) => { reports.push(row); },
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.choices[0].message.content, "好");
  assert.equal(result.body.model, undefined);
  assert.equal(JSON.stringify(result.body).includes("op-5-5"), false);
  assert.equal(JSON.stringify(result.body).includes("sn-5-5"), false);
  assert.equal(JSON.stringify(result.body).includes("fixture-lk666-key"), false);
  assert.equal(JSON.stringify(result.body).includes("sk-test"), false);
  assert.deepEqual(seen.map((call) => call.body.model), ["op-5-5", "sn-5-5"]);
  assert.equal(seen[0].url, "https://api.lk888.ai/v1/messages");
  assert.equal(seen[1].url, "https://api.lk888.ai/v1/messages");
  assert.equal(seen[0].authorization, "Bearer fixture-lk666-key");
  assert.equal(JSON.stringify(seen).includes("caller-supplied-key"), false);
  assert.equal(JSON.stringify(seen).includes("sk-test"), false);
  assert.equal(reports[0].ok, true);

  const source = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(source, /complete: \(messages\) => completeWithLk666\(messages, env, fetch\)/);
  assert.equal(/complete:\s*\(messages(?:,\s*pass)?\)\s*=>\s*completeWithOpenAI/.test(source), false);
  assert.match(source, /export async function completeWithOpenAI/);
  const failed = await completeWithLk666(hi, { LINGQITU_LK666_KEY: "fixture-lk666-key" }, async () => ({ ok: false, status: 503, text: async () => "fixture-lk666-key" }));
  assert.equal(failed.status, 502);
  assert.equal(failed.body.error.message, "云端对话暂不可用");
  assert.equal(JSON.stringify(failed).includes("fixture-lk666-key"), false);
  assert.equal(/op-5-5|sn-5-5|fb-5-2|hk-5-5/.test(JSON.stringify(failed)), false);
});
