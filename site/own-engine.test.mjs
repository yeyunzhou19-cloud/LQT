import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { credit, handlePay, savePayState } from "../commercial/pay/server.mjs";
import { connectOwnEngine, ownEngineBaseUrl, readOwnEngine, runOwnEngineTurn } from "./public/app/own-engine.js";

const KEY = "fixture-user-key";
const PAY = "http://127.0.0.1:8787";

function signUp(email) {
  const asked = handlePay("POST", "/api/auth/email-code", { email, purpose: "register" }, "", Date.now(), { mail: true });
  const code = asked.mail.text.match(/验证码：(\d{6})/)[1];
  return handlePay("POST", "/api/auth/register", { email, password: "long-enough", code, agreed: true }, "");
}

function memoryStore() {
  const items = new Map();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => { items.set(key, value); },
    removeItem: (key) => { items.delete(key); },
  };
}

function accountFetch(upstream) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const href = String(url);
    const body = init?.body ? String(init.body) : "";
    calls.push({ href, body, authorization: init?.headers?.authorization ?? "" });
    const parsed = new URL(href);
    if (parsed.origin === PAY) {
      const result = handlePay(init?.method ?? "GET", parsed.pathname, body ? JSON.parse(body) : {}, init?.headers?.authorization ?? "");
      return new Response(JSON.stringify(result.body), { status: result.status, headers: { "content-type": "application/json" } });
    }
    return upstream(href, init, calls);
  };
  return { calls, fetchImpl };
}

const engine = (protocol, baseUrl = "https://engine.example.test/v1") => ({
  name: "我的接口",
  baseUrl,
  protocol,
  model: "my-model",
  key: KEY,
});

function upstreamBody(protocol) {
  if (protocol === "anthropic") return { content: [{ type: "text", text: "从你的接口回来" }] };
  if (protocol === "gemini") return { candidates: [{ content: { parts: [{ text: "从你的接口回来" }] } }] };
  if (protocol === "openai_responses") return { output_text: "从你的接口回来" };
  return { choices: [{ message: { content: "从你的接口回来" } }] };
}

test("addresses stay https, without credentials, and loopback only when a test asks for it", () => {
  assert.equal(ownEngineBaseUrl("https://engine.example.test/v1"), "https://engine.example.test/v1");
  assert.equal(ownEngineBaseUrl("https://user:secret@engine.example.test/v1"), "");
  assert.equal(ownEngineBaseUrl("https://engine.example.test/v1?token=secret"), "");
  assert.equal(ownEngineBaseUrl("http://engine.example.test/v1"), "");
  assert.equal(ownEngineBaseUrl("https://10.1.2.3/v1"), "");
  assert.equal(ownEngineBaseUrl("https://169.254.169.254/"), "");
  assert.equal(ownEngineBaseUrl("http://127.0.0.1:9/v1"), "");
  assert.equal(ownEngineBaseUrl("http://127.0.0.1:9/v1", true), "http://127.0.0.1:9/v1");
  const source = readFileSync(new URL("./public/app/own-engine.js", import.meta.url), "utf8");
  assert.equal(source.includes("routeLk666Chat"), false);
  assert.equal(source.includes("op-5-5"), false);
  assert.equal(source.includes("api.openai.com"), false);
  assert.equal(source.includes("us.vgyryo.com"), false);
});

test("an unreachable account service does not store the key or call the user's upstream", async () => {
  const store = memoryStore();
  const down = async () => { throw new Error("down"); };
  const refused = await connectOwnEngine({
    fetchImpl: down, payOrigin: PAY, token: "a".repeat(64), engine: engine("openai"), store,
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.message, "网络错误，稍后重试");
  assert.equal(store.getItem("lingqitu.ownEngine"), null);
  const turn = await runOwnEngineTurn({
    fetchImpl: down, payOrigin: PAY, token: "a".repeat(64), engine: engine("openai"), messages: [{ role: "user", content: "你好" }],
  });
  assert.equal(turn.ok, false);
  assert.equal(turn.message, "网络错误，稍后重试");
});

test("an unpaid account cannot connect or start an own-engine turn, and the key stays off the account service", async () => {
  const created = signUp("own-web-unpaid@b.c");
  const token = created.body.token;
  const store = memoryStore();
  const { calls, fetchImpl } = accountFetch(() => { throw new Error("upstream"); });
  const refused = await connectOwnEngine({ fetchImpl, payOrigin: PAY, token, engine: engine("openai"), store });
  assert.equal(refused.ok, false);
  assert.equal(refused.message, "购买后才能接入自己的引擎。");
  assert.equal(store.getItem("lingqitu.ownEngine"), null);
  const turn = await runOwnEngineTurn({
    fetchImpl, payOrigin: PAY, token, engine: engine("openai"), messages: [{ role: "user", content: "你好" }],
  });
  assert.equal(turn.ok, false);
  assert.equal(calls.some((call) => call.href.includes("engine.example.test")), false);
  assert.equal(calls.some((call) => call.href.includes("/api/chat")), false);
  assert.equal(calls.every((call) => !call.body.includes(KEY) && !call.href.includes(KEY)), true);
});

test("a paid account connects a compatible interface and a turn holds, then charges or refunds", async () => {
  const created = signUp("own-web-paid@b.c");
  const token = created.body.token;
  const authorization = `Bearer ${token}`;
  credit(created.body.user.id, 5);
  const store = memoryStore();
  const protocols = [
    ["openai", "https://engine.example.test/v1", "https://engine.example.test/v1/chat/completions"],
    ["anthropic", "https://engine.example.test/v1", "https://engine.example.test/v1/messages"],
    ["gemini", "https://engine.example.test/v1beta", "https://engine.example.test/v1beta/models/my-model:generateContent"],
    ["openai_responses", "https://engine.example.test/v1", "https://engine.example.test/v1/responses"],
  ];
  for (const [protocol, baseUrl, expected] of protocols) {
    const seen = [];
    const { calls, fetchImpl } = accountFetch(async (href, init) => {
      seen.push(href);
      assert.equal(href, expected);
      assert.equal(init.headers.authorization, `Bearer ${KEY}`);
      assert.equal(JSON.stringify(init.body).includes("op-5-5"), false);
      return new Response(JSON.stringify(upstreamBody(protocol)), { status: 200, headers: { "content-type": "application/json" } });
    });
    const connected = await connectOwnEngine({
      fetchImpl, payOrigin: PAY, token, engine: engine(protocol, baseUrl), store,
    });
    assert.equal(connected.ok, true, protocol);
    assert.equal(connected.engine.name, "我的接口");
    assert.equal(JSON.stringify(connected).includes(KEY), false);
    assert.equal(seen.length, 0, protocol);
    const before = handlePay("GET", "/api/board", {}, authorization).body.turns;
    const spoken = await runOwnEngineTurn({
      fetchImpl, payOrigin: PAY, token, engine: readOwnEngine(store), messages: [{ role: "user", content: "你好" }],
    });
    assert.deepEqual(spoken, { ok: true, text: "从你的接口回来", name: "我的接口" });
    assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, before - 1);
    assert.equal(calls.some((call) => call.href.endsWith("/api/chat")), false);
    assert.equal(calls.filter((call) => call.href.startsWith(PAY)).every((call) => !call.body.includes(KEY)), true);
    const disk = join(mkdtempSync(join(tmpdir(), "own-web-")), "state.json");
    savePayState(disk);
    assert.equal(readFileSync(disk, "utf8").includes(KEY), false);
  }
  const turns = handlePay("GET", "/api/board", {}, authorization).body.turns;
  const missed = [];
  const failing = accountFetch(async (href) => {
    missed.push(href);
    throw new Error("offline");
  });
  const refunded = await runOwnEngineTurn({
    fetchImpl: failing.fetchImpl, payOrigin: PAY, token, engine: engine("openai"), messages: [{ role: "user", content: "再来" }],
  });
  assert.equal(refunded.ok, false);
  assert.equal(missed.length, 1);
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, turns);
});

test("an exhausted paid account does not call the user's upstream", async () => {
  const created = signUp("own-web-empty@b.c");
  const token = created.body.token;
  credit(created.body.user.id, 1);
  const { calls, fetchImpl } = accountFetch(async () => new Response(JSON.stringify({
    choices: [{ message: { content: "只用一次" } }],
  }), { status: 200 }));
  const first = await runOwnEngineTurn({
    fetchImpl, payOrigin: PAY, token, engine: engine("openai"), messages: [{ role: "user", content: "你好" }],
  });
  assert.equal(first.ok, true);
  const before = calls.length;
  const second = await runOwnEngineTurn({
    fetchImpl, payOrigin: PAY, token, engine: engine("openai"), messages: [{ role: "user", content: "还有" }],
  });
  assert.equal(second.ok, false);
  assert.equal(second.message, "额度已用完。");
  assert.equal(calls.slice(before).some((call) => call.href.includes("engine.example.test")), false);
});
