import { createServer, type Server, type ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProviderInstance } from "../contracts.ts";
import { LINGQITU_QUOTA_SPENT } from "../../shared/lingqitu-service.ts";
import { recordEvents } from "../testing/events.ts";
import { createLingqituPasses, createLingqituRuntime, LingqituDriver } from "./lingqitu.ts";

const SESSION = "a".repeat(64);
type Seen = { method: string; path: string; authorization?: string; body: Record<string, unknown> };
const stream = (res: ServerResponse, chunks: unknown[]) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n");
};
const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

describe("灵启途 driver", () => {
  let server: Server;
  let base: string;
  let seen: Seen[];
  let session: string;
  let quotaLeft: boolean;
  let rounds: Array<(res: ServerResponse) => void>;
  let instances: ProviderInstance[];
  let issued: string[];

  beforeEach(async () => {
    seen = [];
    issued = [];
    session = SESSION;
    quotaLeft = true;
    rounds = [];
    instances = [];
    let tasks = 0;
    server = createServer(async (req, res) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      const entry: Seen = { method: req.method ?? "", path: req.url ?? "", authorization: req.headers.authorization, body: text ? JSON.parse(text) : {} };
      seen.push(entry);
      const passFor = (taskId: string) => {
        const pass = `pass-${taskId}-${issued.length}`;
        issued.push(pass);
        return pass;
      };
      if (entry.path === "/api/cloud/tasks") {
        if (!quotaLeft) return json(res, 200, { ok: false, message: "额度已用完。", turns: 0, total: 0 });
        const id = `t${++tasks}`;
        return json(res, 200, { ok: true, task: { id }, pass: passFor(id) });
      }
      const pass = entry.path.match(/^\/api\/cloud\/tasks\/(t\d+)\/pass$/);
      if (pass) return json(res, 200, { ok: true, pass: passFor(pass[1]) });
      if (/^\/api\/cloud\/tasks\/t\d+\/settle$/.test(entry.path)) return json(res, 200, { ok: true });
      if (entry.path === "/v1/chat/completions") {
        if (!issued.includes(entry.authorization?.replace(/^Bearer /, "") ?? "")) return json(res, 401, { error: "pass" });
        if (entry.body.stream !== true) return json(res, 200, { choices: [{ message: { role: "assistant", content: "好的。" }, finish_reason: "stop" }] });
        const next = rounds.shift();
        if (next) return next(res);
        return stream(res, [{ choices: [{ delta: { content: "好的。" }, finish_reason: "stop" }] }]);
      }
      json(res, 404, {});
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("fixture address missing");
    base = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    await Promise.all(instances.map(instance => instance.dispose()));
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  const create = async () => {
    const instance = await createLingqituRuntime(
      { instanceId: "lingqitu-us", displayName: "灵启途", enabled: true, config: {}, environment: {} },
      { origins: { pay: base, us: base }, session: () => session },
    );
    instances.push(instance);
    return instance;
  };
  const toPay = () => seen.filter(entry => entry.path.startsWith("/api/"));

  it("takes endpoints as a choice, never a URL", () => {
    expect(LingqituDriver.defaultConfig()).toEqual({ endpoints: "live" });
    expect(() => LingqituDriver.decodeConfig({ endpoints: "https://elsewhere.example" })).toThrow();
  });

  it("opens one task per turn, spends a fresh pass on every model call and settles when the turn ends", async () => {
    rounds.push(res => stream(res, [{ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "no_such_tool", arguments: "{}" } }] }, finish_reason: "tool_calls" }] }]));
    const instance = await create();
    const recorder = recordEvents(instance.adapter);
    try {
      await instance.adapter.sendTurn({ threadId: "th", text: "帮我整理一下本周的邮件" });
      await recorder.until(event => event.type === "turn.completed");
      await expect.poll(() => toPay().some(entry => entry.path.endsWith("/settle"))).toBe(true);
    } finally { recorder.stop(); }
    expect(toPay().map(entry => `${entry.method} ${entry.path}`)).toEqual([
      "POST /api/cloud/tasks", "POST /api/cloud/tasks/t1/pass", "POST /api/cloud/tasks/t1/settle",
    ]);
    expect(toPay().every(entry => entry.authorization === `Bearer ${SESSION}`)).toBe(true);
    expect(toPay()[0].body).toEqual({ messages: [] });
    const calls = seen.filter(entry => entry.path === "/v1/chat/completions");
    expect(calls.map(entry => entry.authorization)).toEqual(issued.map(pass => `Bearer ${pass}`));
    expect(calls.every(entry => !("model" in entry.body))).toBe(true);
  });

  it("runs helper text outside any turn on its own helper task", async () => {
    const instance = await create();
    expect(await instance.generateText?.("给这段对话起个标题")).toBe("好的。");
    expect(toPay()).toEqual([expect.objectContaining({ path: "/api/cloud/tasks", body: { kind: "helper", messages: [] } })]);
  });

  it("stays unavailable and spends nothing while signed out", async () => {
    session = "";
    const instance = await create();
    expect(await instance.snapshot()).toMatchObject({ state: "unavailable", reason: "请先在灵启途登录。" });
    const recorder = recordEvents(instance.adapter);
    try {
      await instance.adapter.sendTurn({ threadId: "th", text: "你好" });
      const done = await recorder.until(event => event.type === "turn.completed");
      expect(done).toMatchObject({ ok: false });
      expect(JSON.stringify(recorder.events)).toContain("请先在灵启途登录。");
    } finally { recorder.stop(); }
    expect(seen).toEqual([]);
  });

  it("fails a turn refused for an empty balance with the one line the chat offers to buy on", async () => {
    quotaLeft = false;
    const instance = await create();
    const recorder = recordEvents(instance.adapter);
    try {
      await instance.adapter.sendTurn({ threadId: "th", text: "你好" });
      await recorder.until(event => event.type === "turn.completed");
      expect(JSON.stringify(recorder.events)).toContain(LINGQITU_QUOTA_SPENT);
    } finally { recorder.stop(); }
    expect(seen.some(entry => entry.path === "/v1/chat/completions")).toBe(false);
  });

  it("asks to sign in again when Shenzhen no longer knows the session", async () => {
    session = "b".repeat(64);
    const passes = createLingqituPasses(base, () => session, async (url, init) => {
      if (String(url).endsWith("/api/cloud/tasks")) return new Response(JSON.stringify({ ok: false, message: "网络错误，稍后重试" }), { status: 401 });
      return fetch(url, init);
    });
    await expect(passes.next({})).rejects.toThrow("请先在灵启途登录。");
  });

  it("treats a call after the turn has settled as a helper call", async () => {
    const passes = createLingqituPasses(base, () => session);
    const task = {};
    await passes.next(task);
    await passes.settle(task);
    await passes.next(task);
    expect(toPay().map(entry => entry.path)).toEqual(["/api/cloud/tasks", "/api/cloud/tasks/t1/settle", "/api/cloud/tasks"]);
    expect(toPay()[2].body).toEqual({ kind: "helper", messages: [] });
  });
});
