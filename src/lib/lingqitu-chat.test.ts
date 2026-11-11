import { afterEach, expect, it, vi } from "vitest";

import { completeLingqituChat, rememberLingqituSession } from "./lingqitu-chat";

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

it("opens a Shenzhen task and streams the completion only to the US host", async () => {
  const calls = install(async (url) => {
    if (url.endsWith("/api/cloud/tasks") && !url.endsWith("/settle")) {
      return new Response(JSON.stringify({ ok: true, task: { id: "task-1" }, pass: "pass-1", turns: 2, total: 0 }));
    }
    if (url.endsWith("/api/chat")) return new Response('data: {"choices":[{"delta":{"content":"你好"}}]}\n\n', { headers: { "content-type": "text/event-stream" } });
    return new Response(JSON.stringify({ ok: true }));
  });
  await expect(completeLingqituChat([{ role: "user", content: "hi" }])).resolves.toEqual({ ok: true, text: "你好" });
  const chat = calls.find((call) => call.url.endsWith("/api/chat"));
  expect(chat?.url.includes("127.0.0.1:8788") || chat?.url.includes("us.vgyryo.com")).toBe(true);
  expect(chat?.url.includes("://vgyryo.com/")).toBe(false);
  expect(JSON.parse(chat?.body ?? "{}")).toEqual({
    messages: [{ role: "user", content: "hi" }],
    pass: "pass-1",
    taskId: "task-1",
  });
  expect(chat?.authorization).toBeNull();
  expect(chat?.body.includes("ab".repeat(32))).toBe(false);
  expect(Object.keys(JSON.parse(chat?.body ?? "{}"))).not.toContain("model");
  expect(calls.some((call) => call.url.endsWith("/settle"))).toBe(true);
  const toShenzhen = calls.filter((call) => !call.url.endsWith("/api/chat"));
  expect(toShenzhen.length).toBeGreaterThan(0);
  expect(toShenzhen.some((call) => call.body.includes("hi") || call.body.includes("你好"))).toBe(false);
});

it("stops before the US host when Shenzhen refuses the task", async () => {
  const calls = install(async () => new Response(JSON.stringify({ ok: false, message: "额度已用完。", turns: 0, total: 0 })));
  await expect(completeLingqituChat([{ role: "user", content: "hi" }])).resolves.toEqual({ ok: false, message: "额度已用完。" });
  expect(calls.some((call) => call.url.endsWith("/api/chat"))).toBe(false);
});

it("hides an upstream vendor failure", async () => {
  const calls = install(async (url) => {
    if (url.endsWith("/api/cloud/tasks") && !url.endsWith("/settle")) return new Response(JSON.stringify({ ok: true, task: { id: "task-1" }, pass: "pass-1" }));
    if (url.endsWith("/api/chat")) return new Response(JSON.stringify({ error: { message: "openai insufficient_quota" } }), { status: 402, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ ok: true }));
  });
  await expect(completeLingqituChat([{ role: "user", content: "hi" }])).resolves.toEqual({ ok: false, message: "网络错误，稍后重试" });
  expect(calls.some((call) => call.url.endsWith("/settle"))).toBe(true);
});
