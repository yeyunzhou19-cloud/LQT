import { createServer, type Server, type ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProviderInstance } from "../contracts.ts";
import { LINGQITU_QUOTA_SPENT, LINGQITU_UNPAID } from "../../shared/lingqitu-service.ts";
import { recordEvents } from "../testing/events.ts";
import { createLingqituPasses, createLingqituRuntime, LingqituDriver } from "./lingqitu.ts";

const SESSION = "a".repeat(64);
type Seen = { method: string; path: string; authorization?: string; body: Record<string, unknown> };
const stream = (res: ServerResponse, output: Array<Record<string, unknown>>) => {
  const events = [
    { type: "response.created", response: { id: "resp_1", model: "lingqitu-us" } },
    ...output.map((item, index) => ({ type: "response.output_item.done", output_index: index, item })),
    { type: "response.completed", response: { id: "resp_1", model: "lingqitu-us", status: "completed", usage: { input_tokens: 5, output_tokens: 2 } } },
  ];
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
};
const said = (text: string) => ({ type: "message", id: "msg_1", role: "assistant", content: [{ type: "output_text", text }] });
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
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
  let unpaid: boolean;
  let rounds: Array<(res: ServerResponse) => void>;
  let instances: ProviderInstance[];
  let issued: string[];

  beforeEach(async () => {
    seen = [];
    issued = [];
    session = SESSION;
    quotaLeft = true;
    unpaid = false;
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
        if (!quotaLeft) return json(res, 200, { ok: false, message: unpaid ? LINGQITU_UNPAID : "额度已用完。", turns: 0, total: unpaid ? 0 : 70, ...(unpaid ? { paid: false } : {}) });
        const id = `t${++tasks}`;
        return json(res, 200, { ok: true, task: { id }, pass: passFor(id) });
      }
      const pass = entry.path.match(/^\/api\/cloud\/tasks\/(t\d+)\/pass$/);
      if (pass) return json(res, 200, { ok: true, pass: passFor(pass[1]) });
      if (/^\/api\/cloud\/tasks\/t\d+\/settle$/.test(entry.path)) return json(res, 200, { ok: true });
      if (entry.path === "/v1/responses") {
        if (!issued.includes(entry.authorization?.replace(/^Bearer /, "") ?? "")) return json(res, 401, { error: "pass" });
        const next = rounds.shift();
        if (next) return next(res);
        return stream(res, [said("好的。")]);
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
    rounds.push(res => stream(res, [{ type: "function_call", id: "fc_1", call_id: "c1", name: "no_such_tool", arguments: "{}" }]));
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
    const calls = seen.filter(entry => entry.path === "/v1/responses");
    expect(calls.map(entry => entry.authorization)).toEqual(issued.map(pass => `Bearer ${pass}`));
    expect(calls.every(entry => entry.body.model === "lingqitu-us" && entry.body.store === false && entry.body.stream === true)).toBe(true);
    expect(calls.every(entry => !("reasoning" in entry.body))).toBe(true);
    expect(calls[1].body.input).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "function_call", call_id: "c1" }),
      expect.objectContaining({ type: "function_call_output", call_id: "c1" }),
    ]));
  });

  it("shows an image the hosted image tool made as the turn's image", async () => {
    rounds.push(res => stream(res, [
      { type: "image_generation_call", id: "ig_1", status: "completed", result: PIXEL, revised_prompt: "a red dot" },
      said("画好了。"),
    ]));
    const instance = await create();
    const recorder = recordEvents(instance.adapter);
    try {
      await instance.adapter.sendTurn({ threadId: "th", text: "画一个红点" });
      await recorder.until(event => event.type === "turn.completed");
    } finally { recorder.stop(); }
    expect(recorder.events).toContainEqual(expect.objectContaining({ type: "item.completed", itemType: "assistant_image", data: PIXEL, alt: "a red dot" }));
    expect(recorder.events).toContainEqual(expect.objectContaining({ type: "item.completed", itemType: "assistant_text", text: "画好了。" }));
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

  it("does not call the model when the account has never been granted quota", async () => {
    quotaLeft = false;
    unpaid = true;
    const instance = await create();
    const recorder = recordEvents(instance.adapter);
    try {
      await instance.adapter.sendTurn({ threadId: "th", text: "你好" });
      await recorder.until(event => event.type === "turn.completed");
      expect(JSON.stringify(recorder.events)).toContain(LINGQITU_UNPAID);
    } finally { recorder.stop(); }
    expect(seen.some(entry => entry.path === "/v1/responses")).toBe(false);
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
    expect(seen.some(entry => entry.path === "/v1/responses")).toBe(false);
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
