// The pay process is JavaScript. This test is its only TypeScript importer.
// @ts-nocheck
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { credit, handlePay, savePayState } from "../../commercial/pay/server.mjs";
import { connectOwnEngine, readOwnEngine, runOwnEngineTurn } from "./own-engine";

const KEY = "fixture-user-key";
const PAY = "http://127.0.0.1:8787";

function signUp(email: string) {
  const asked = handlePay("POST", "/api/auth/email-code", { email, purpose: "register" }, "", Date.now(), { mail: true }) as {
    mail: { text: string };
    body: { token: string; user: { id: string } };
  };
  const code = asked.mail.text.match(/验证码：(\d{6})/)?.[1] ?? "";
  return handlePay("POST", "/api/auth/register", { email, password: "long-enough", code, agreed: true }, "") as {
    body: { token: string; user: { id: string } };
  };
}

function memoryStore() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value); },
    removeItem: (key: string) => { items.delete(key); },
  };
}

const engine = { name: "桌面上的接口", baseUrl: "https://desktop.example.test/v1", protocol: "anthropic", model: "desk-model", key: KEY };

function routed(upstream: (href: string, init: RequestInit) => Promise<Response>) {
  const calls: { href: string; body: string }[] = [];
  const fetchImpl = async (url: unknown, init?: RequestInit) => {
    const href = String(url);
    const body = typeof init?.body === "string" ? init.body : "";
    calls.push({ href, body });
    if (href.startsWith(PAY)) {
      const result = handlePay(init?.method ?? "GET", new URL(href).pathname, body ? JSON.parse(body) : {}, new Headers(init?.headers).get("authorization") ?? "") as {
        status: number;
        body: unknown;
      };
      return new Response(JSON.stringify(result.body), { status: result.status, headers: { "content-type": "application/json" } });
    }
    return upstream(href, init ?? {});
  };
  return { calls, fetchImpl };
}

it("does not store a key or call upstream when the account service is unreachable", async () => {
  const store = memoryStore();
  const down = () => Promise.reject(new Error("down"));
  const refused = await connectOwnEngine({
    fetchImpl: down, payOrigin: PAY, token: "a".repeat(64), engine, store,
  });
  expect(refused).toEqual({ ok: false, message: "网络错误，稍后重试" });
  expect(store.getItem("lingqitu.ownEngine")).toBeNull();
  const turn = await runOwnEngineTurn({
    fetchImpl: down, payOrigin: PAY, token: "a".repeat(64), engine, messages: [{ role: "user", content: "你好" }],
  });
  expect(turn).toEqual({ ok: false, message: "网络错误，稍后重试" });
});

it("refuses an unpaid desktop session before the user's endpoint, and keeps the key out of the account service", async () => {
  const created = signUp("own-desk-unpaid@b.c");
  const store = memoryStore();
  const { calls, fetchImpl } = routed(() => Promise.reject(new Error("upstream")));
  const refused = await connectOwnEngine({ fetchImpl, payOrigin: PAY, token: created.body.token, engine, store });
  expect(refused.ok).toBe(false);
  expect(store.getItem("lingqitu.ownEngine")).toBeNull();
  const turn = await runOwnEngineTurn({
    fetchImpl, payOrigin: PAY, token: created.body.token, engine, messages: [{ role: "user", content: "你好" }],
  });
  expect(turn).toMatchObject({ ok: false });
  expect(calls.some((call) => call.href.includes("desktop.example.test"))).toBe(false);
  expect(calls.some((call) => call.href.includes("/api/chat") || call.href.includes("api.openai.com") || call.href.includes("us.vgyryo.com"))).toBe(false);
  expect(calls.every((call) => !call.body.includes(KEY))).toBe(true);
});

it("does not connect an endpoint or spend quota for a paid desktop session", async () => {
  const created = signUp("own-desk-paid@b.c");
  credit(created.body.user.id, 1);
  const store = memoryStore();
  const { calls, fetchImpl } = routed(() => Promise.reject(new Error("upstream")));
  const connected = await connectOwnEngine({ fetchImpl, payOrigin: PAY, token: created.body.token, engine, store });
  expect(connected).toEqual({ ok: false, message: "灵启途使用公司提供的模型，不能接入自己的引擎。" });
  expect(JSON.stringify(connected)).not.toContain(KEY);
  expect(readOwnEngine(store)).toBeNull();
  const spoken = await runOwnEngineTurn({
    fetchImpl, payOrigin: PAY, token: created.body.token, engine, messages: [{ role: "user", content: "你好" }],
  });
  expect(spoken.ok).toBe(false);
  const board = handlePay("GET", "/api/board", {}, `Bearer ${created.body.token}`) as { body: { turns: number } };
  expect(board.body.turns).toBe(1);
  expect(calls.some((call) => call.href.includes("desktop.example.test") || call.href.includes("/api/chat") || call.href.includes("us.vgyryo.com"))).toBe(false);
  expect(calls.filter((call) => call.href.startsWith(PAY)).every((call) => !call.body.includes(KEY) && !call.body.includes("你好"))).toBe(true);
  const file = join(mkdtempSync(join(tmpdir(), "own-desk-")), "state.json");
  savePayState(file);
  const disk = readFileSync(file, "utf8");
  expect(disk.includes(KEY)).toBe(false);
  expect(disk.includes("desktop.example.test")).toBe(false);
  expect(disk.includes("你好")).toBe(false);
});
