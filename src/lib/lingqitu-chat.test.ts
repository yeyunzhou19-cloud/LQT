import { afterEach, expect, it, vi } from "vitest";

import { completeLingqituChat, loadLingqituArchive, rememberLingqituSession } from "./lingqitu-chat";

const memory = new Map<string, string>();
const localStorage = {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => { memory.set(key, value); },
  removeItem: (key: string) => { memory.delete(key); },
};

afterEach(() => {
  memory.clear();
  vi.unstubAllGlobals();
});

function install(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>) {
  vi.stubGlobal("localStorage", localStorage);
  rememberLingqituSession("ab".repeat(32));
  const calls: { url: string; body: string; authorization: string | null }[] = [];
  vi.stubGlobal("fetch", async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), body: typeof init?.body === "string" ? init.body : "", authorization: new Headers(init?.headers).get("authorization") });
    return fetchImpl(String(url), init);
  });
  return calls;
}

function domestic(url: string): boolean {
  return url.startsWith("http://127.0.0.1:8787/") && !url.includes("us.vgyryo.com") && !url.includes("api.openai.com") && !url.includes(":8788");
}

it("posts the turn to the domestic host and does not call the US gateway", async () => {
  const calls = install(async (url) => {
    if (url.endsWith("/api/chat")) {
      return new Response(JSON.stringify({
        ok: true,
        conversationId: "11111111-1111-4111-8111-111111111111",
        choices: [{ message: { content: "你好" } }],
      }), { headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ ok: true }));
  });
  await expect(completeLingqituChat([{ role: "user", content: "hi" }])).resolves.toEqual({
    ok: true,
    text: "你好",
    conversationId: "11111111-1111-4111-8111-111111111111",
  });
  const chat = calls.find((call) => call.url.endsWith("/api/chat"));
  expect(chat?.url).toBe("http://127.0.0.1:8787/api/chat");
  expect(domestic(chat?.url ?? "")).toBe(true);
  expect(JSON.parse(chat?.body ?? "{}")).toEqual({ message: "hi" });
  expect(chat?.authorization).toBe(`Bearer ${"ab".repeat(32)}`);
  expect(Object.keys(JSON.parse(chat?.body ?? "{}"))).not.toContain("model");
  expect(calls.every((call) => domestic(call.url))).toBe(true);
});

it("continues a stored thread without naming a model", async () => {
  const calls = install(async () => new Response(JSON.stringify({
    ok: true,
    conversationId: "11111111-1111-4111-8111-111111111111",
    choices: [{ message: { content: "接着" } }],
  }), { headers: { "content-type": "application/json" } }));
  await expect(completeLingqituChat([{ role: "user", content: "然后" }], "11111111-1111-4111-8111-111111111111")).resolves.toMatchObject({ ok: true, text: "接着" });
  expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({ message: "然后", conversationId: "11111111-1111-4111-8111-111111111111" });
  expect(calls[0]?.body.includes("op-5-5")).toBe(false);
});

it("reads the same account's thread back from the domestic host", async () => {
  const calls = install(async (url) => {
    if (url.endsWith("/api/conversations")) {
      return new Response(JSON.stringify({ ok: true, conversations: [{ id: "11111111-1111-4111-8111-111111111111", title: "你好" }] }));
    }
    return new Response(JSON.stringify({
      ok: true,
      conversation: { id: "11111111-1111-4111-8111-111111111111", messages: [{ role: "user", content: "你好" }, { role: "assistant", content: "在" }] },
    }));
  });
  await expect(loadLingqituArchive()).resolves.toEqual({
    id: "11111111-1111-4111-8111-111111111111",
    messages: [{ role: "user", content: "你好" }, { role: "assistant", content: "在" }],
  });
  expect(calls.map((call) => call.url)).toEqual([
    "http://127.0.0.1:8787/api/conversations",
    "http://127.0.0.1:8787/api/conversations/11111111-1111-4111-8111-111111111111",
  ]);
  expect(calls.every((call) => domestic(call.url))).toBe(true);
});

it("surfaces the unpaid refusal from the domestic host", async () => {
  const calls = install(async () => new Response(JSON.stringify({ ok: false, message: "还没有购买套餐，这次没有开始对话。" }), {
    status: 200,
    headers: { "content-type": "application/json" },
  }));
  await expect(completeLingqituChat([{ role: "user", content: "hi" }])).resolves.toEqual({ ok: false, message: "还没有购买套餐，这次没有开始对话。" });
  expect(calls.every((call) => domestic(call.url))).toBe(true);
});

it("hides an upstream vendor failure", async () => {
  const calls = install(async () => new Response(JSON.stringify({ ok: false, message: "openai insufficient_quota" }), {
    status: 502,
    headers: { "content-type": "application/json" },
  }));
  await expect(completeLingqituChat([{ role: "user", content: "hi" }])).resolves.toEqual({ ok: false, message: "网络错误，稍后重试" });
  expect(calls.some((call) => call.url.includes("api.openai.com") || call.url.includes("us.vgyryo.com"))).toBe(false);
});
