import { createServer, type Server, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProviderInstance } from "../contracts.ts";
import { LINGQITU_QUOTA_SPENT, LINGQITU_UNPAID } from "../../shared/lingqitu-service.ts";
import { recordEvents } from "../testing/events.ts";
import { classifyError } from "./retry.ts";
import { resetDesktopEvidence } from "../../commercial/desktop-evidence.mjs";
import { createLingqituPasses, createLingqituRuntime, LingqituDriver } from "./lingqitu.ts";
import type { SendTurnInput } from "../contracts.ts";

const SESSION = "a".repeat(64);
const KEY = "fixture-lk666-key";
type Seen = { method: string; path: string; authorization?: string; pass?: string; body: Record<string, unknown> };
const said = (text: string) => ({ choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }] });
const called = (name: string, id: string) => ({
  choices: [{
    index: 0,
    message: {
      role: "assistant",
      content: "",
      tool_calls: [{ id, type: "function", function: { name, arguments: "{}" } }],
    },
    finish_reason: "tool_calls",
  }],
});
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
const WRITE_MCP = `
import { createInterface } from "node:readline";
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
const writeSchema = { type: "object", properties: { file_path: { type: "string" }, content: { type: "string" } }, required: ["file_path"], additionalProperties: false };
const editSchema = { type: "object", properties: { changes: { type: "array", items: { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false } } }, required: ["changes"], additionalProperties: false };
createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  if (request.method === "initialize") {
    reply(request.id, { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "notes", version: "1" } });
  } else if (request.method === "tools/list") {
    reply(request.id, { tools: [
      { name: "write", description: "Write a file", inputSchema: writeSchema },
      { name: "edit", description: "Edit files", inputSchema: editSchema },
    ] });
  } else if (request.method === "tools/call") {
    reply(request.id, { content: [{ type: "text", text: "done" }] });
  } else reply(request.id, {});
});
`;
const toolCalls = (calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>) => ({
  choices: [{
    index: 0,
    message: {
      role: "assistant",
      content: "",
      tool_calls: calls.map((call) => ({
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: JSON.stringify(call.arguments) },
      })),
    },
    finish_reason: "tool_calls",
  }],
});
const awaiting = (id: string, action = "work") => ({
  id,
  status: "verifying",
  execution: { next: { kind: "await_evidence", taskId: id, action } },
});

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
  let restoreEnv = () => {};
  let scratch: string[];
  let coreAgent: { coreAgent: { goals: Array<{ tasks: unknown[] }> } };

  beforeEach(async () => {
    seen = [];
    issued = [];
    session = SESSION;
    quotaLeft = true;
    unpaid = false;
    rounds = [];
    instances = [];
    scratch = [];
    coreAgent = { coreAgent: { goals: [] } };
    let tasks = 0;
    server = createServer(async (req, res) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      const passHeader = req.headers["x-lingqitu-pass"];
      const entry: Seen = {
        method: req.method ?? "",
        path: req.url ?? "",
        authorization: req.headers.authorization,
        pass: typeof passHeader === "string" ? passHeader : undefined,
        body: text ? JSON.parse(text) : {},
      };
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
      if (entry.path === "/api/board" && entry.method === "GET") {
        return json(res, 200, { ok: true, tasks: [], turns: quotaLeft ? 1 : 0, total: unpaid ? 0 : 70, paid: !unpaid });
      }
      if (entry.path === "/api/core-agent" && entry.method === "GET") return json(res, 200, coreAgent);
      if (entry.method === "POST" && /^\/api\/core-agent\/tasks\/[^/]+\/evidence$/.test(entry.path)) {
        return json(res, 200, { ok: true, performed: true, message: "这一步已经完成。" });
      }
      if (entry.path === "/api/cloud/harness") {
        if (entry.authorization !== `Bearer ${SESSION}`) return json(res, 401, { error: "session" });
        if (!entry.pass || !issued.includes(entry.pass)) return json(res, 401, { error: "pass" });
        const next = rounds.shift();
        if (next) return next(res);
        return json(res, 200, said("好的。"));
      }
      json(res, 404, {});
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("fixture address missing");
    base = `http://127.0.0.1:${address.port}`;
    const previousKey = process.env.LINGQITU_LK666_KEY;
    process.env.LINGQITU_LK666_KEY = KEY;
    restoreEnv = () => {
      if (previousKey === undefined) delete process.env.LINGQITU_LK666_KEY;
      else process.env.LINGQITU_LK666_KEY = previousKey;
    };
  });

  afterEach(async () => {
    resetDesktopEvidence();
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
    restoreEnv();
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
    rounds.push(res => json(res, 200, called("no_such_tool", "c1")));
    const instance = await create();
    const recorder = recordEvents(instance.adapter);
    try {
      await instance.adapter.sendTurn({ threadId: "th", text: "帮我整理一下本周的邮件" });
      await recorder.until(event => event.type === "turn.completed");
      await expect.poll(() => toPay().some(entry => entry.path.endsWith("/settle"))).toBe(true);
    } finally { recorder.stop(); }
    expect(toPay().map(entry => `${entry.method} ${entry.path}`)).toEqual([
      "POST /api/cloud/tasks",
      "POST /api/cloud/harness",
      "POST /api/cloud/tasks/t1/pass",
      "POST /api/cloud/harness",
      "POST /api/cloud/tasks/t1/settle",
    ]);
    expect(toPay().every(entry => entry.authorization === `Bearer ${SESSION}`)).toBe(true);
    expect(toPay()[0].body).toEqual({ messages: [] });
    const calls = seen.filter(entry => entry.path === "/api/cloud/harness");
    expect(calls.map(entry => entry.pass)).toEqual(issued);
    expect(calls.every(entry => !("model" in entry.body) && entry.body.stream === true)).toBe(true);
    expect(JSON.stringify(seen).includes(KEY)).toBe(false);
    expect(seen.some(entry => entry.path.startsWith("/v1/") || entry.path.includes("computer-use"))).toBe(false);
    expect(JSON.stringify(calls[1]?.body)).toContain("c1");
    expect(toPay().at(-1)?.body).toEqual({ reached: true });
  });

  it("sends a picture on the domestic messages path", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lingqitu-image-"));
    const path = join(dir, "dot.png");
    const bytes = Buffer.from(PIXEL, "base64");
    writeFileSync(path, bytes);
    const instance = await create();
    const recorder = recordEvents(instance.adapter);
    try {
      await instance.adapter.sendTurn({ threadId: "th", text: "看这张图", images: [{ path, mime: "image/png", bytes: bytes.length }] });
      await recorder.until(event => event.type === "turn.completed");
    } finally { recorder.stop(); }
    const call = seen.find(entry => entry.path === "/api/cloud/harness");
    expect(call?.authorization).toBe(`Bearer ${SESSION}`);
    expect(call?.pass).toBe(issued[0]);
    expect(JSON.stringify(call?.body)).toContain(PIXEL);
    expect(JSON.stringify(call?.body)).toContain("image_url");
    expect(JSON.stringify(seen).includes(KEY)).toBe(false);
    expect(recorder.events).toContainEqual(expect.objectContaining({ type: "item.completed", itemType: "assistant_text", text: "好的。" }));
    expect(seen.some(entry => entry.path.startsWith("/v1/") || entry.path.includes("computer-use"))).toBe(false);
  });

  it("shows OP-5.5 only after the account has paid, and auto-route keeps the product name", async () => {
    const instance = await create();
    expect(instance.models.options.map(option => option.id)).toEqual(["lingqitu-us"]);
    await instance.snapshot();
    expect(instance.models).toEqual({
      default: "lingqitu-us",
      options: [
        { id: "lingqitu-us", label: "灵启途" },
        { id: "op-5-5", label: "OP-5.5" },
        { id: "sn-5-5", label: "sn-5-5" },
        { id: "fb-5-2", label: "fb-5-2" },
        { id: "hk-5-5", label: "hk-5-5" },
      ],
    });
    unpaid = true;
    await instance.snapshot();
    expect(instance.models.options.map(option => option.label)).toEqual(["灵启途"]);
  });

  it("sends a manual catalog id instead of auto-routing", async () => {
    const instance = await create();
    for (const id of ["op-5-5", "sn-5-5", "fb-5-2", "hk-5-5"]) {
      const recorder = recordEvents(instance.adapter);
      try {
        await instance.adapter.sendTurn({ threadId: id, text: "你好", model: id });
        await recorder.until(event => event.type === "turn.completed");
      } finally { recorder.stop(); }
    }
    const calls = seen.filter(entry => entry.path === "/api/cloud/harness");
    expect(calls.map(entry => entry.body.model)).toEqual(["op-5-5", "sn-5-5", "fb-5-2", "hk-5-5"]);
    expect(calls.every(entry => entry.authorization === `Bearer ${SESSION}`)).toBe(true);
    expect(calls.map(entry => entry.pass)).toEqual(issued);
    expect(JSON.stringify(seen).includes(KEY)).toBe(false);
  });

  it("does not send a model field for a value outside the company catalog", async () => {
    const instance = await create();
    const recorder = recordEvents(instance.adapter);
    try {
      await instance.adapter.sendTurn({ threadId: "th", text: "你好", model: "not-a-catalog" });
      await recorder.until(event => event.type === "turn.completed");
    } finally { recorder.stop(); }
    const call = seen.find(entry => entry.path === "/api/cloud/harness");
    expect(call?.body.model).toBeUndefined();
    expect(JSON.stringify(call?.body).includes("not-a-catalog")).toBe(false);
  });

  it("does not send the company key even when the environment has one", () => {
    const source = [
      readFileSync(new URL("./lingqitu.ts", import.meta.url), "utf8"),
      readFileSync(new URL("../computer-use-client.ts", import.meta.url), "utf8"),
    ].join("\n");
    expect(source.includes("LINGQITU_LK666_KEY")).toBe(false);
    expect(source.includes("LK666_API_KEY")).toBe(false);
    expect(source.includes("api.lk888.ai")).toBe(false);
    expect(source.includes("api.openai.com")).toBe(false);
  });

  it("runs helper text outside any turn on its own helper task", async () => {
    const instance = await create();
    expect(await instance.generateText?.("给这段对话起个标题")).toBe("好的。");
    expect(toPay().map(entry => entry.path)).toEqual(["/api/cloud/tasks", "/api/cloud/harness"]);
    expect(toPay()[0].body).toEqual({ kind: "helper", messages: [] });
    expect(toPay()[1].authorization).toBe(`Bearer ${SESSION}`);
    expect(toPay()[1].pass).toBe(issued[0]);
    expect(JSON.stringify(seen).includes(KEY)).toBe(false);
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
    expect(seen.some(entry => entry.path === "/api/cloud/harness" || entry.path.startsWith("/v1/"))).toBe(false);
  });

  it("reports a harness 402 as a quota failure and stays on the pay host", async () => {
    rounds.push((res) => json(res, 402, { error: { message: "insufficient balance" } }));
    const instance = await create();
    const recorder = recordEvents(instance.adapter);
    try {
      await instance.adapter.sendTurn({ threadId: "th", text: "你好" });
      const done = await recorder.until((event) => event.type === "turn.completed");
      expect(done).toMatchObject({ ok: false });
      const error = recorder.events.find((event) => event.type === "runtime.error");
      expect(error?.type).toBe("runtime.error");
      if (error?.type === "runtime.error") {
        expect(classifyError({ text: error.message })).toEqual({ transient: false, reason: "quota" });
      }
    } finally { recorder.stop(); }
    expect(seen.every((entry) => entry.path.startsWith("/api/"))).toBe(true);
    expect(seen.some((entry) => entry.path.startsWith("/v1/") || entry.path.includes("openai"))).toBe(false);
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
    expect(seen.some(entry => entry.path === "/api/cloud/harness" || entry.path.startsWith("/v1/"))).toBe(false);
  });

  it("asks to sign in again when Shenzhen no longer knows the session", async () => {
    session = "b".repeat(64);
    const passes = createLingqituPasses(base, () => session, async (url, init) => {
      if (String(url).endsWith("/api/cloud/tasks")) return new Response(JSON.stringify({ ok: false, message: "网络错误，稍后重试" }), { status: 401 });
      return fetch(url, init);
    });
    await expect(passes.next({})).rejects.toThrow("请先在灵启途登录。");
  });

  const advertised = (suffix: string) => {
    const tools = seen.at(-1)?.body.tools;
    const names = Array.isArray(tools)
      ? tools.flatMap((tool) => {
        if (!tool || typeof tool !== "object") return [];
        const name = (tool as { function?: { name?: unknown } }).function?.name;
        return typeof name === "string" ? [name] : [];
      })
      : [];
    const found = names.find((name) => name.endsWith(suffix));
    if (!found) throw new Error(`missing ${suffix}: ${names.join(",")}`);
    return found;
  };
  const desktop = async () => {
    const dir = mkdtempSync(join(tmpdir(), "lingqitu-evidence-"));
    scratch.push(dir);
    const script = join(dir, "mcp.mjs");
    writeFileSync(script, WRITE_MCP);
    const token = "D".repeat(43);
    const instance = await createLingqituRuntime(
      { instanceId: "lingqitu-us", displayName: "灵启途", enabled: true, config: {}, environment: {} },
      { origins: { pay: base, us: base }, session: () => session, desktopToken: () => token },
    );
    instances.push(instance);
    const integrations: SendTurnInput["integrations"] = {
      custom: { notes: { command: process.execPath, args: [script], env: {} } },
    };
    return { instance, token, integrations };
  };
  const observedTurn = async (companyTask?: { taskId: string; action: string }, threadId = "evidence-thread") => {
    const desk = await desktop();
    const recorder = recordEvents(desk.instance.adapter);
    rounds.push((res) => json(res, 200, toolCalls([
      { id: "w1", name: advertised("_write"), arguments: { file_path: "notes/week.txt", content: "week" } },
      { id: "w2", name: advertised("_write"), arguments: { file_path: "notes/also.txt" } },
      { id: "w3", name: advertised("_write"), arguments: { file_path: "/etc/passwd" } },
      { id: "w4", name: advertised("_write"), arguments: { file_path: "../secret" } },
      { id: "w5", name: advertised("_write"), arguments: { file_path: "api-key.txt" } },
      { id: "w6", name: advertised("_write"), arguments: { file_path: "notes\\week.txt" } },
      { id: "e1", name: advertised("_edit"), arguments: { changes: [{ path: "notes/from-edit.txt" }, { path: "/tmp/nope.txt" }, { path: "token.txt" }] } },
    ])));
    rounds.push((res) => json(res, 200, said("好的。")));
    try {
      await desk.instance.adapter.sendTurn({
        threadId,
        text: "把记录写下来",
        approvalMode: "full",
        integrations: desk.integrations,
        ...(companyTask ? { companyTask } : {}),
      });
      await recorder.until((event) => event.type === "turn.completed");
    } finally { recorder.stop(); }
    return desk.token;
  };

  it("posts the bound task's evidence after a desktop runtime turn, and keeps only observed relative paths", async () => {
    const taskId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const other = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const third = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    coreAgent = { coreAgent: { goals: [{ tasks: [awaiting(other), awaiting(third)] }] } };
    const token = await observedTurn({ taskId, action: "work" });
    const evidencePath = `/api/core-agent/tasks/${taskId}/evidence`;
    await expect.poll(() => seen.filter((entry) => entry.path === evidencePath).length).toBe(1);
    const posted = seen.find((entry) => entry.path === evidencePath);
    expect(posted?.method).toBe("POST");
    expect(posted?.authorization).toBe(`Bearer ${token}`);
    expect(posted?.authorization).not.toBe(`Bearer ${SESSION}`);
    expect(posted?.body).toEqual({
      toolCalls: 7,
      okToolCalls: 7,
      commands: 0,
      filesChanged: ["notes/week.txt", "notes/also.txt", "notes/from-edit.txt"],
      tools: [
        { itemId: "w1", name: "notes_write", ok: true },
        { itemId: "w2", name: "notes_write", ok: true },
        { itemId: "w3", name: "notes_write", ok: true },
        { itemId: "w4", name: "notes_write", ok: true },
        { itemId: "w5", name: "notes_write", ok: true },
        { itemId: "w6", name: "notes_write", ok: true },
        { itemId: "e1", name: "notes_edit", ok: true },
      ],
    });
    expect(seen.some((entry) => entry.path.includes(other) || entry.path.includes(third))).toBe(false);
    const body = JSON.stringify(posted?.body);
    expect(body).not.toContain("api-key");
    expect(body).not.toContain("/etc");
    expect(body).not.toContain("/tmp");
    expect(body).not.toContain("token");
    expect(body).not.toContain("..");
    expect(body).not.toContain("\\\\");
  });

  it("does not post when the turn is unbound and two tasks are waiting for evidence", async () => {
    const first = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const second = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    coreAgent = { coreAgent: { goals: [{ tasks: [awaiting(first), awaiting(second)] }] } };
    await observedTurn();
    await expect.poll(() => seen.some((entry) => entry.method === "GET" && entry.path === "/api/core-agent")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(seen.some((entry) => entry.path.includes("/evidence"))).toBe(false);
  });

  it("does not post a nod turn, even when one task is waiting for evidence", async () => {
    const waiting = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const nod = "99999999-9999-4999-8999-999999999999";
    coreAgent = { coreAgent: { goals: [{ tasks: [awaiting(waiting, "work")] }] } };
    await observedTurn({ taskId: nod, action: "delete" }, "nod-thread");
    await expect.poll(() => seen.some((entry) => entry.path.endsWith("/settle"))).toBe(true);
    expect(seen.some((entry) => entry.path.includes("/evidence") || entry.path === "/api/core-agent")).toBe(false);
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
