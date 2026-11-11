import { createElement, type Dispatch } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { StoreProvider, useStore, type Action } from "./store";

const memory = new Map<string, string>();
const localStorage = {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => { memory.set(key, value); },
  removeItem: (key: string) => { memory.delete(key); },
  clear: () => { memory.clear(); },
};

function mount() {
  vi.stubGlobal("localStorage", localStorage);
  vi.stubGlobal("window", {});
  let dispatch!: Dispatch<Action>;
  function Capture() { dispatch = useStore().dispatch; return null; }
  renderToStaticMarkup(createElement(StoreProvider, null, createElement(Capture)));
  return dispatch;
}

afterEach(() => {
  memory.clear();
  vi.unstubAllGlobals();
});

it("sends a signed-in chat through the hosted model, including when a local engine could answer", async () => {
  memory.set("lingqitu.session", "ab".repeat(32));
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (path: unknown, init?: RequestInit) => {
    const url = String(path);
    paths.push(url);
    if (url.endsWith("/api/cloud/tasks") && init?.method === "POST") {
      return new Response(JSON.stringify({ ok: true, task: { id: "task-1" }, pass: "pass-1" }));
    }
    if (url.endsWith("/api/chat")) return new Response('data: {"choices":[{"delta":{"content":"你好"}}]}\n\n');
    if (url.endsWith("/settle")) return new Response(JSON.stringify({ ok: true }));
    if (url.endsWith("/lingqitu")) {
      return new Response(JSON.stringify({
        ok: true,
        threadId: "t",
        message: { id: "u1", role: "user", kind: "text", text: "Hello", at: 1, sendId: "s1" },
        reply: { id: "b1", role: "bot", kind: "text", text: "你好", at: 2 },
      }));
    }
    return new Response(JSON.stringify({ bots: [], groups: [], instances: [] }));
  });
  const dispatch = mount();
  dispatch({ type: "send", botId: "lingqitu", threadId: "t", text: "Hello", sendId: "s1" });
  await vi.waitFor(() => expect(paths.some((path) => path.endsWith("/api/chat"))).toBe(true));
  expect(paths.some((path) => path.endsWith("/messages"))).toBe(false);
  const chat = paths.find((path) => path.endsWith("/api/chat"));
  expect(chat?.includes("://vgyryo.com/")).toBe(false);
  expect(chat?.includes("127.0.0.1:8788") || chat?.includes("us.vgyryo.com")).toBe(true);
});

it("does not fall back to the local runtime when the US host refuses the turn", async () => {
  memory.set("lingqitu.session", "ab".repeat(32));
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (path: unknown, init?: RequestInit) => {
    const url = String(path);
    paths.push(url);
    if (url.endsWith("/api/cloud/tasks") && init?.method === "POST") {
      return new Response(JSON.stringify({ ok: false, message: "额度已用完。" }));
    }
    if (url.endsWith("/messages")) return new Response(JSON.stringify({ ok: true }));
    return new Response(JSON.stringify({ bots: [], groups: [], instances: [] }));
  });
  const dispatch = mount();
  dispatch({ type: "send", botId: "lingqitu", threadId: "t", text: "Hello", sendId: "s1" });
  await vi.waitFor(() => expect(paths.some((path) => path.endsWith("/api/cloud/tasks"))).toBe(true));
  expect(paths.some((path) => path.endsWith("/api/chat"))).toBe(false);
  expect(paths.some((path) => path.endsWith("/messages"))).toBe(false);
});
