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
  assert.equal(refused.message, "灵启途使用公司提供的模型，不能接入自己的引擎。");
  assert.equal(store.getItem("lingqitu.ownEngine"), null);
  const turn = await runOwnEngineTurn({
    fetchImpl, payOrigin: PAY, token, engine: engine("openai"), messages: [{ role: "user", content: "你好" }],
  });
  assert.equal(turn.ok, false);
  assert.equal(calls.some((call) => call.href.includes("engine.example.test")), false);
  assert.equal(calls.some((call) => call.href.includes("/api/chat")), false);
  assert.equal(calls.every((call) => !call.body.includes(KEY) && !call.href.includes(KEY)), true);
});

test("a paid account cannot connect a compatible interface or spend quota on one", async () => {
  const created = signUp("own-web-paid@b.c");
  const token = created.body.token;
  const authorization = `Bearer ${token}`;
  credit(created.body.user.id, 5);
  const store = memoryStore();
  const protocols = ["openai", "anthropic", "gemini", "openai_responses"];
  for (const protocol of protocols) {
    const { calls, fetchImpl } = accountFetch(async () => {
      throw new Error("upstream");
    });
    const connected = await connectOwnEngine({
      fetchImpl, payOrigin: PAY, token, engine: engine(protocol), store,
    });
    assert.equal(connected.ok, false, protocol);
    assert.equal(connected.message, "灵启途使用公司提供的模型，不能接入自己的引擎。");
    assert.equal(store.getItem("lingqitu.ownEngine"), null);
    assert.equal(readOwnEngine(store), null);
    const spoken = await runOwnEngineTurn({
      fetchImpl, payOrigin: PAY, token, engine: engine(protocol), messages: [{ role: "user", content: "你好" }],
    });
    assert.equal(spoken.ok, false, protocol);
    assert.equal(calls.some((call) => call.href.includes("engine.example.test")), false);
    assert.equal(calls.some((call) => call.href.includes("/api/chat") || call.href.includes("us.vgyryo.com") || call.href.includes("api.openai.com")), false);
    assert.equal(calls.filter((call) => call.href.startsWith(PAY)).every((call) => !call.body.includes(KEY) && !call.body.includes("你好")), true);
  }
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 5);
  const disk = join(mkdtempSync(join(tmpdir(), "own-web-")), "state.json");
  savePayState(disk);
  const saved = readFileSync(disk, "utf8");
  assert.equal(saved.includes(KEY), false);
  assert.equal(saved.includes("engine.example.test"), false);
  assert.equal(saved.includes("你好"), false);
});

test("a paid account with quota still does not call the user's upstream", async () => {
  const created = signUp("own-web-empty@b.c");
  const token = created.body.token;
  credit(created.body.user.id, 1);
  const { calls, fetchImpl } = accountFetch(async () => new Response(JSON.stringify({
    choices: [{ message: { content: "只用一次" } }],
  }), { status: 200 }));
  const first = await runOwnEngineTurn({
    fetchImpl, payOrigin: PAY, token, engine: engine("openai"), messages: [{ role: "user", content: "你好" }],
  });
  assert.equal(first.ok, false);
  assert.equal(first.message, "灵启途使用公司提供的模型，不能接入自己的引擎。");
  assert.equal(calls.some((call) => call.href.includes("engine.example.test")), false);
  assert.equal(calls.every((call) => !call.body.includes(KEY)), true);
  assert.equal(handlePay("GET", "/api/board", {}, `Bearer ${token}`).body.turns, 1);
});
