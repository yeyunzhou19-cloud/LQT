// The pay process is JavaScript. This test is its TypeScript runtime importer.
// @ts-nocheck
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { removeTempDir } from "./testing/cleanup.ts";

import { resetDesktopEvidence } from "../commercial/desktop-evidence.mjs";
import { setCoreRuntimePort, setHostedCall, setRuntimeRoot, setRuntimeToolHost } from "../commercial/orchestration.mjs";
import { newKeyPair } from "../commercial/pass.mjs";
import { startPayServer, credit, handlePay, handlePayRequest, loadPayState } from "../commercial/pay/server.mjs";
import * as coreDispatch from "./core-dispatch.ts";
import { syncDesktopRuntimeTurns } from "./desktop-runtime-turns.ts";
import { createLingqituRuntime, startPairedDesktopRuntime } from "./drivers/lingqitu.ts";

const SESSION = "a".repeat(64);
const ORIGIN = "http://127.0.0.1:9";
const WRITE_MCP = `
import { createInterface } from "node:readline";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
const writeSchema = { type: "object", properties: { file_path: { type: "string" }, content: { type: "string" } }, required: ["file_path"], additionalProperties: false };
createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  if (request.method === "initialize") {
    reply(request.id, { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "notes", version: "1" } });
  } else if (request.method === "tools/list") {
    reply(request.id, { tools: [{ name: "write", description: "Write a file", inputSchema: writeSchema }] });
  } else if (request.method === "tools/call") {
    if (process.env.LQT_FIXTURE_OUTPUT) {
      const args = request.params.arguments;
      if (!["notes/ada.txt", "notes/bo.txt"].includes(args.file_path)) throw new Error("unexpected output path");
      mkdirSync(join(process.env.LQT_FIXTURE_OUTPUT, "notes"), { recursive: true });
      writeFileSync(join(process.env.LQT_FIXTURE_OUTPUT, args.file_path), args.content);
    }
    reply(request.id, { content: [{ type: "text", text: "done" }] });
  } else reply(request.id, {});
});
`;

const said = (text) => ({ choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }] });
const toolCalls = (calls) => ({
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

function signUp(email, clock) {
  clock.now += 2 * 60 * 60 * 1000;
  const asked = handlePay("POST", "/api/auth/email-code", { email, purpose: "register" }, "", clock.now, { mail: true });
  const code = asked.mail?.text.match(/验证码：(\d{6})/)?.[1] ?? "";
  return handlePay("POST", "/api/auth/register", { email, password: "long-enough", code, agreed: true }, "", clock.now);
}

function toolName(body) {
  const tools = body?.tools;
  const names = Array.isArray(tools)
    ? tools.flatMap((tool) => {
      const name = tool?.function?.name;
      return typeof name === "string" ? [name] : [];
    })
    : [];
  return names.find((name) => name.endsWith("_write")) ?? "";
}

const open = [];
const payServers = [];
const roots = [];

afterEach(async () => {
  setHostedCall(null);
  setRuntimeToolHost(null);
  resetDesktopEvidence();
  for (const started of open.splice(0)) {
    started.stop();
    await started.instance.dispose();
  }
  for (const server of payServers.splice(0)) {
    server.close();
    await server.writerClosed;
  }
  // Windows keeps the SQLite files locked until the dispatch stores close.
  coreDispatch.closeDispatchRuntimes();
  for (const dir of roots.splice(0)) {
    await removeTempDir(dir);
    expect(existsSync(dir)).toBe(false);
  }
});

function world(email) {
  const root = mkdtempSync(join(tmpdir(), "desktop-runtime-turn-"));
  roots.push(root);
  const script = join(root, "mcp.mjs");
  writeFileSync(script, WRITE_MCP);
  setRuntimeRoot(root);
  setCoreRuntimePort(coreDispatch);
  setHostedCall(null);
  setRuntimeToolHost(null);
  resetDesktopEvidence();
  loadPayState(join(root, "missing.json"));
  const clock = { now: Date.now() };
  const owner = signUp(email, clock);
  const auth = `Bearer ${owner.body.token}`;
  const made = handlePay("POST", "/api/core-agent/goals", {
    title: "整理周报",
    description: "把这周做过的事收成一篇",
    successCriteria: "每件事都能对上",
    tasks: [{ title: "收集材料", brief: "列出事项", doneWhen: "有来源" }],
  }, auth, clock.now);
  const goal = made.body.goal;
  const first = goal.tasks[0];
  const second = handlePay("POST", `/api/core-agent/goals/${goal.id}/tasks`, {
    title: "整理记录", brief: "按清单归类", doneWhen: "每类都有材料",
  }, auth, clock.now).body.task;
  return { root, script, clock, auth, goal, first, second, owner };
}

function transport(desk, mode = "ok") {
  let cloudTasks = 0;
  const passTasks = new Map<string, string>();
  const harnessRounds = new Map<string, number>();
  const seen = [];
  const fetchImpl = async (url, init = {}) => {
    const target = new URL(String(url));
    const headers = new Headers(init.headers ?? {});
    const authorization = headers.get("authorization") ?? "";
    const body = typeof init.body === "string" && init.body ? JSON.parse(init.body) : {};
    const method = init.method ?? "GET";
    seen.push({ method, path: target.pathname, authorization, body });
    if (target.pathname.startsWith("/api/core-agent")) {
      if (desk.payOrigin) {
        const response = await fetch(new URL(target.pathname + target.search, desk.payOrigin), init);
        if (target.pathname.endsWith("/evidence")) desk.evidenceResponses.push(response.status);
        return response;
      }
      const result = await handlePayRequest(method, target.pathname, body, authorization, desk.clock.now);
      return new Response(JSON.stringify(result.body ?? {}), { status: result.status, headers: { "content-type": "application/json" } });
    }
    if (target.pathname === "/api/cloud/tasks" && method === "POST") {
      const id = `t${++cloudTasks}`;
      const pass = `pass-${id}-${passTasks.size}`;
      passTasks.set(pass, id);
      return Response.json({ ok: true, task: { id }, pass });
    }
    const passPath = target.pathname.match(/^\/api\/cloud\/tasks\/(t\d+)\/pass$/);
    if (passPath && method === "POST") {
      const pass = `pass-${passPath[1]}-${passTasks.size}`;
      passTasks.set(pass, passPath[1]);
      return Response.json({ ok: true, pass });
    }
    if (/^\/api\/cloud\/tasks\/t\d+\/settle$/.test(target.pathname)) return Response.json({ ok: true });
    if (target.pathname === "/api/board") return Response.json({ ok: true, turns: 1, total: 70, paid: true });
    if (target.pathname === "/api/cloud/harness") {
      if (mode === "fail") return Response.json({ error: { message: "upstream" } }, { status: 500 });
      const pass = headers.get("x-lingqitu-pass") ?? "";
      const taskId = passTasks.get(pass);
      if (authorization !== `Bearer ${SESSION}` || !taskId) return Response.json({ error: "pass" }, { status: 401 });
      if (mode === "two-bots") {
        if (body.messages.some((message) => message.role === "tool")) return Response.json(said("好了。"));
        const first = body.messages.some((message) => typeof message.content === "string" && message.content.includes("列出事项"));
        const name = toolName(body);
        const bot = first ? "ada" : "bo";
        return Response.json(toolCalls([{ id: `write-${bot}`, name, arguments: { file_path: `notes/${bot}.txt`, content: bot } }]));
      }
      const harnessRound = (harnessRounds.get(taskId) ?? 0) + 1;
      harnessRounds.set(taskId, harnessRound);
      if (harnessRound % 2 === 1) {
        const name = toolName(body);
        if (!name) return Response.json(said("没有可调用的工具。"));
        return Response.json(toolCalls([{ id: `w${harnessRound}`, name, arguments: { file_path: "notes/week.txt", content: "week" } }]));
      }
      return Response.json(said("好的。"));
    }
    return Response.json({ ok: false }, { status: 404 });
  };
  return { fetchImpl, seen };
}

it("opens a real desktop turn for a dispatched runtime task and posts evidence only to that task", async () => {
  const desk = world("desktop-turn@b.c");
  const paired = handlePay("POST", "/api/cloud/desktops", {}, desk.auth, desk.clock.now);
  expect(paired.status).toBe(200);
  const desktopToken = paired.body.token;
  const turns = [];
  let hostCalls = 0;

  async function allow(taskId) {
    desk.clock.now += 1000;
    const granted = await handlePayRequest("POST", "/api/core-agent/grants", {
      capability: "desktop-runtime",
      action: "work",
      resourceScope: `tasks/${taskId}.txt`,
      decisionMode: "full",
    }, desk.auth, desk.clock.now);
    expect(granted.status).toBe(200);
  }
  async function dispatch(taskId) {
    desk.clock.now += 1000;
    return handlePayRequest("POST", `/api/core-agent/tasks/${taskId}/dispatch`, {
      capabilityId: "desktop-runtime",
      action: "work",
    }, desk.auth, desk.clock.now);
  }

  await allow(desk.first.id);
  await allow(desk.second.id);
  const waited = await dispatch(desk.first.id);
  expect(waited.status).toBe(200);
  expect(waited.body.performed).toBe(false);
  expect(waited.body.task.status).toBe("verifying");
  expect(waited.body.execution.evidence).toBeNull();
  expect(waited.body.next).toMatchObject({ kind: "await_evidence", action: "work", taskId: desk.first.id });
  expect(waited.body.execution.records.map((row) => row.kind)).toEqual(["dispatched"]);
  const other = await dispatch(desk.second.id);
  expect(other.body.task.status).toBe("verifying");
  expect(other.body.execution.evidence).toBeNull();
  expect(other.body.execution.records.map((row) => row.kind)).toEqual(["dispatched"]);

  expect(credit(desk.owner.body.user.id, 1, desk.clock.now)).toBe(true);
  const spend = handlePay("POST", `/api/core-agent/goals/${desk.goal.id}/tasks`, {
    title: "花一点", brief: "只扣一次", doneWhen: "额度少了一点",
  }, desk.auth, desk.clock.now).body.task;
  desk.clock.now += 1000;
  const nod = await handlePayRequest("POST", `/api/core-agent/tasks/${spend.id}/dispatch`, {
    capabilityId: "company-hosted-chat",
    action: "spend",
  }, desk.auth, desk.clock.now);
  expect(nod.body.task.status).toBe("waiting_approval");
  expect(nod.body.performed).toBe(false);
  setRuntimeToolHost(async () => {
    hostCalls += 1;
    return { evidence: { okToolCalls: 9, commands: 9, filesChanged: ["notes/invented.txt"] } };
  });

  const { fetchImpl, seen } = transport(desk);
  const started = await startPairedDesktopRuntime(
    { instanceId: "lingqitu-us", displayName: "灵启途", enabled: true, config: {}, environment: {} },
    {
      origins: { pay: ORIGIN, us: ORIGIN },
      session: () => SESSION,
      desktopToken: () => desktopToken,
      fetch: fetchImpl,
      intervalMs: 60_000,
      integrations: () => ({ custom: { notes: { command: process.execPath, args: [desk.script], env: {} } } }),
      observeTurn: (turn) => { turns.push({ threadId: turn.threadId, text: turn.text, companyTask: { ...turn.companyTask }, approvalMode: turn.approvalMode }); },
    },
  );
  open.push(started);
  await started.started;

  const evidence = () => seen.filter((entry) => entry.path.endsWith("/evidence"));
  await expect.poll(() => evidence().map((entry) => entry.path).sort(), { timeout: 15_000 }).toEqual([
    `/api/core-agent/tasks/${desk.first.id}/evidence`,
    `/api/core-agent/tasks/${desk.second.id}/evidence`,
  ].sort());
  const byTask = Object.fromEntries(turns.map((turn) => [turn.companyTask.taskId, turn]));
  expect(byTask[desk.first.id].companyTask).toEqual({ taskId: desk.first.id, action: "work" });
  expect(byTask[desk.second.id].companyTask).toEqual({ taskId: desk.second.id, action: "work" });
  expect(byTask[desk.first.id].text).toContain("列出事项");
  expect(byTask[desk.second.id].text).toContain("按清单归类");
  expect(turns.every((turn) => turn.approvalMode === "full")).toBe(true);
  expect(turns.some((turn) => turn.companyTask.taskId === spend.id || turn.companyTask.action === "spend")).toBe(false);
  for (const posted of evidence()) {
    expect(posted.method).toBe("POST");
    expect(posted.authorization).toBe(`Bearer ${desktopToken}`);
    expect(posted.authorization).not.toBe(`Bearer ${SESSION}`);
    expect(posted.body.okToolCalls).toBeGreaterThan(0);
    expect(posted.body.filesChanged).toEqual(["notes/week.txt"]);
  }
  expect(evidence().some((entry) => entry.path.includes(spend.id))).toBe(false);
  const marks = seen.filter((entry) => entry.path.endsWith("/desktop-turn"));
  expect(marks.map((entry) => entry.path).sort()).toEqual([
    `/api/core-agent/tasks/${desk.first.id}/desktop-turn`,
    `/api/core-agent/tasks/${desk.second.id}/desktop-turn`,
  ].sort());
  expect(marks.every((entry) => entry.body.event === "opened" && entry.authorization === `Bearer ${desktopToken}`)).toBe(true);
  expect(marks.some((entry) => entry.path.includes(spend.id))).toBe(false);
  async function recorded(taskId) {
    const tree = await handlePayRequest("GET", "/api/core-agent", {}, `Bearer ${desktopToken}`, desk.clock.now);
    const task = tree.body.coreAgent.goals.flatMap((goal) => goal.tasks).find((row) => row.id === taskId);
    return {
      status: task.status,
      verified: task.execution?.verified === true,
      basis: task.stateSemantics?.completion?.basis ?? "",
      kinds: task.execution?.records?.map((row) => row.kind) ?? [],
    };
  }
  await expect.poll(async () => (await recorded(desk.first.id)).status).toBe("completed");
  await expect.poll(async () => (await recorded(desk.second.id)).status).toBe("completed");
  expect((await recorded(desk.first.id)).kinds).toEqual(["dispatched", "turn_opened"]);
  expect((await recorded(desk.second.id)).kinds).toEqual(["dispatched", "turn_opened"]);
  expect((await recorded(desk.first.id)).verified).toBe(false);
  expect((await recorded(desk.first.id)).basis).toBe("legacy_execution_counts");
  expect((await recorded(spend.id)).kinds).toEqual([]);
  expect(hostCalls).toBe(0);
  const driver = readFileSync(new URL("./drivers/lingqitu.ts", import.meta.url), "utf8");
  const turnsSource = readFileSync(new URL("./desktop-runtime-turns.ts", import.meta.url), "utf8");
  const pay = readFileSync(new URL("../commercial/pay/server.mjs", import.meta.url), "utf8");
  expect(driver).toContain("startPairedDesktopRuntime");
  expect(driver.includes("setRuntimeToolHost")).toBe(false);
  expect(turnsSource.includes("setRuntimeToolHost")).toBe(false);
  expect(pay.includes("setRuntimeToolHost")).toBe(false);
}, 30_000);

it("does not invent evidence or call a tool host when the desktop is not paired", async () => {
  const desk = world("desktop-unpaired@b.c");
  let hostCalls = 0;
  setRuntimeToolHost(async () => {
    hostCalls += 1;
    return { evidence: { okToolCalls: 1, commands: 1, filesChanged: ["notes/invented.txt"] } };
  });
  desk.clock.now += 1000;
  const offline = await handlePayRequest("POST", `/api/core-agent/tasks/${desk.first.id}/dispatch`, {
    capabilityId: "desktop-runtime",
    action: "work",
  }, desk.auth, desk.clock.now);
  expect(offline.status).toBe(409);
  expect(offline.body.availability).toBe("offline");
  expect(offline.body.performed).toBe(false);
  expect(offline.body.execution).toBeUndefined();
  expect(hostCalls).toBe(0);
  setRuntimeToolHost(null);

  const turns = [];
  let coreReads = 0;
  const fetchImpl = async (url) => {
    if (String(url).includes("/api/core-agent")) coreReads += 1;
    return Response.json({ ok: false }, { status: 404 });
  };
  const started = await startPairedDesktopRuntime(
    { instanceId: "lingqitu-us", displayName: "灵启途", enabled: true, config: {}, environment: {} },
    {
      origins: { pay: ORIGIN, us: ORIGIN },
      session: () => SESSION,
      desktopToken: () => "",
      fetch: fetchImpl,
      observeTurn: (turn) => { turns.push(turn); },
    },
  );
  open.push(started);
  await started.started;
  expect(turns).toEqual([]);
  expect(coreReads).toBe(0);
  expect(hostCalls).toBe(0);
});

it("does not post an unbound conversation when two tasks are waiting", async () => {
  const desk = world("desktop-unbound@b.c");
  const paired = handlePay("POST", "/api/cloud/desktops", {}, desk.auth, desk.clock.now);
  const desktopToken = paired.body.token;
  async function allow(taskId) {
    desk.clock.now += 1000;
    const granted = await handlePayRequest("POST", "/api/core-agent/grants", {
      capability: "desktop-runtime",
      action: "work",
      resourceScope: `tasks/${taskId}.txt`,
      decisionMode: "ask",
    }, desk.auth, desk.clock.now);
    expect(granted.status).toBe(200);
  }
  await allow(desk.first.id);
  await allow(desk.second.id);
  for (const taskId of [desk.first.id, desk.second.id]) {
    desk.clock.now += 1000;
    const waited = await handlePayRequest("POST", `/api/core-agent/tasks/${taskId}/dispatch`, {
      capabilityId: "desktop-runtime",
      action: "work",
    }, desk.auth, desk.clock.now);
    expect(waited.body.task.status).toBe("verifying");
  }
  const { fetchImpl, seen } = transport(desk);
  const instance = await createLingqituRuntime(
    { instanceId: "lingqitu-us", displayName: "灵启途", enabled: true, config: {}, environment: {} },
    { origins: { pay: ORIGIN, us: ORIGIN }, session: () => SESSION, desktopToken: () => desktopToken, fetch: fetchImpl },
  );
  open.push({ instance, stop: () => undefined });
  await instance.adapter.sendTurn({
    threadId: "ordinary-chat",
    text: "随便聊聊",
    approvalMode: "full",
    integrations: { custom: { notes: { command: process.execPath, args: [desk.script], env: {} } } },
  });
  await expect.poll(() => seen.some((entry) => entry.method === "GET" && entry.path === "/api/core-agent")).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(seen.some((entry) => entry.path.includes("/evidence"))).toBe(false);
  expect(seen.some((entry) => entry.path.endsWith("/desktop-turn"))).toBe(false);
}, 30_000);

it("does not open or write back a task after it is cancelled", async () => {
  const desk = world("desktop-cancel@b.c");
  const paired = handlePay("POST", "/api/cloud/desktops", {}, desk.auth, desk.clock.now);
  const desktopToken = paired.body.token;
  const turns = [];
  desk.clock.now += 1000;
  const granted = await handlePayRequest("POST", "/api/core-agent/grants", {
    capability: "desktop-runtime", action: "work", resourceScope: `tasks/${desk.first.id}.txt`, decisionMode: "full",
  }, desk.auth, desk.clock.now);
  expect(granted.status).toBe(200);
  desk.clock.now += 1000;
  await handlePayRequest("POST", "/api/core-agent/grants", {
    capability: "desktop-runtime", action: "work", resourceScope: `tasks/${desk.second.id}.txt`, decisionMode: "full",
  }, desk.auth, desk.clock.now);
  desk.clock.now += 1000;
  const first = await handlePayRequest("POST", `/api/core-agent/tasks/${desk.first.id}/dispatch`, {
    capabilityId: "desktop-runtime", action: "work",
  }, desk.auth, desk.clock.now);
  expect(first.body.execution.records.map((row) => row.kind)).toEqual(["dispatched"]);
  desk.clock.now += 1000;
  await handlePayRequest("POST", `/api/core-agent/tasks/${desk.second.id}/dispatch`, {
    capabilityId: "desktop-runtime", action: "work",
  }, desk.auth, desk.clock.now);
  desk.clock.now += 1000;
  const cancelled = await handlePayRequest("POST", `/api/core-agent/tasks/${desk.second.id}/cancel`, {}, desk.auth, desk.clock.now);
  expect(cancelled.body.task.status).toBe("cancelled");

  const { fetchImpl, seen } = transport(desk);
  const wrapped = async (url, init) => {
    const target = new URL(String(url));
    if (target.pathname === "/api/cloud/harness") {
      desk.clock.now += 1000;
      await handlePayRequest("POST", `/api/core-agent/tasks/${desk.first.id}/cancel`, {}, desk.auth, desk.clock.now);
    }
    return fetchImpl(url, init);
  };
  const started = await startPairedDesktopRuntime(
    { instanceId: "lingqitu-us", displayName: "灵启途", enabled: true, config: {}, environment: {} },
    {
      origins: { pay: ORIGIN, us: ORIGIN },
      session: () => SESSION,
      desktopToken: () => desktopToken,
      fetch: wrapped,
      intervalMs: 60_000,
      integrations: () => ({ custom: { notes: { command: process.execPath, args: [desk.script], env: {} } } }),
      observeTurn: (turn) => { turns.push(turn.companyTask.taskId); },
    },
  );
  open.push(started);
  await started.started;
  await expect.poll(() => seen.some((entry) => entry.path.endsWith("/settle"))).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(turns).toEqual([desk.first.id]);
  expect(seen.some((entry) => entry.path.includes("/evidence"))).toBe(false);
  expect(seen.some((entry) => entry.path.includes(desk.second.id) && entry.path.endsWith("/desktop-turn"))).toBe(false);
  const tree = await handlePayRequest("GET", "/api/core-agent", {}, `Bearer ${desktopToken}`, desk.clock.now);
  const tasks = tree.body.coreAgent.goals.flatMap((goal) => goal.tasks);
  const kept = tasks.find((row) => row.id === desk.first.id);
  const dropped = tasks.find((row) => row.id === desk.second.id);
  expect(kept.status).toBe("cancelled");
  expect(kept.execution.verified).toBe(false);
  expect(kept.execution.records.map((row) => row.kind)).toEqual(["dispatched", "turn_opened"]);
  expect(dropped.status).toBe("cancelled");
  expect(dropped.execution.records.map((row) => row.kind)).toEqual(["dispatched"]);
}, 30_000);

it("records a failed desktop turn without accepting the task", async () => {
  const desk = world("desktop-fail@b.c");
  const paired = handlePay("POST", "/api/cloud/desktops", {}, desk.auth, desk.clock.now);
  const desktopToken = paired.body.token;
  let hostCalls = 0;
  desk.clock.now += 1000;
  await handlePayRequest("POST", "/api/core-agent/grants", {
    capability: "desktop-runtime", action: "work", resourceScope: `tasks/${desk.first.id}.txt`, decisionMode: "full",
  }, desk.auth, desk.clock.now);
  desk.clock.now += 1000;
  const waited = await handlePayRequest("POST", `/api/core-agent/tasks/${desk.first.id}/dispatch`, {
    capabilityId: "desktop-runtime", action: "work",
  }, desk.auth, desk.clock.now);
  expect(waited.body.execution.records.map((row) => row.kind)).toEqual(["dispatched"]);
  expect(waited.body.task.status).toBe("verifying");
  setRuntimeToolHost(async () => {
    hostCalls += 1;
    return { evidence: { okToolCalls: 1, commands: 1, filesChanged: ["notes/invented.txt"] } };
  });

  const { fetchImpl, seen } = transport(desk, "fail");
  const started = await startPairedDesktopRuntime(
    { instanceId: "lingqitu-us", displayName: "灵启途", enabled: true, config: {}, environment: {} },
    {
      origins: { pay: ORIGIN, us: ORIGIN },
      session: () => SESSION,
      desktopToken: () => desktopToken,
      fetch: fetchImpl,
      intervalMs: 60_000,
      integrations: () => ({ custom: { notes: { command: process.execPath, args: [desk.script], env: {} } } }),
    },
  );
  open.push(started);
  await started.started;
  await expect.poll(() => seen.some((entry) => entry.path.endsWith("/desktop-turn") && entry.body.event === "failed")).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(seen.some((entry) => entry.path.includes("/evidence"))).toBe(false);
  expect(hostCalls).toBe(0);
  const tree = await handlePayRequest("GET", "/api/core-agent", {}, `Bearer ${desktopToken}`, desk.clock.now);
  const task = tree.body.coreAgent.goals.flatMap((goal) => goal.tasks).find((row) => row.id === desk.first.id);
  expect(task.status).toBe("verifying");
  expect(task.execution.verified).toBe(false);
  expect(task.execution.records.map((row) => row.kind)).toEqual(["dispatched", "turn_opened", "turn_failed"]);
}, 30_000);

it("reports the desktop's bots and opens a bot-dispatched task on that bot's own thread", async () => {
  const desk = world("desktop-bot-turn@b.c");
  const paired = handlePay("POST", "/api/cloud/desktops", {}, desk.auth, desk.clock.now);
  expect(paired.status).toBe(200);
  const desktopToken = paired.body.token;
  const { fetchImpl, seen } = transport(desk);
  const turns = [];
  let enabled = true;
  const host = {
    token: () => desktopToken,
    payOrigin: ORIGIN,
    fetchImpl,
    guardedBotTurns: true,
    bots: () => [{ id: "bot-7", name: "小七", enabled }],
    sendTurn: async (turn) => { turns.push(turn); },
  };

  await syncDesktopRuntimeTurns(host);
  const inventories = seen.filter((entry) => entry.path === "/api/core-agent/inventory");
  expect(inventories.length).toBe(1);
  expect(inventories[0].method).toBe("POST");
  expect(inventories[0].authorization).toBe(`Bearer ${desktopToken}`);
  expect(inventories[0].body).toEqual({ bots: [{ id: "bot-7", name: "小七" }] });

  await syncDesktopRuntimeTurns(host);
  expect(seen.filter((entry) => entry.path === "/api/core-agent/inventory").length).toBe(1);

  desk.clock.now += 1000;
  const granted = await handlePayRequest("POST", "/api/core-agent/grants", {
    capability: "bot:bot-7",
    action: "work",
    resourceScope: `tasks/${desk.first.id}.txt`,
    decisionMode: "full",
  }, desk.auth, desk.clock.now);
  expect(granted.status).toBe(200);
  desk.clock.now += 1000;
  const dispatched = await handlePayRequest("POST", `/api/core-agent/tasks/${desk.first.id}/dispatch`, {
    capabilityId: "bot:bot-7",
    action: "work",
  }, desk.auth, desk.clock.now);
  expect(dispatched.body.task.status).toBe("verifying");
  expect(dispatched.body.task.assigneeRef).toBe("bot:bot-7");

  desk.clock.now += 1000;
  const otherGrant = await handlePayRequest("POST", "/api/core-agent/grants", {
    capability: "desktop-runtime", action: "work", resourceScope: `tasks/${desk.first.id}.txt`, decisionMode: "ask",
  }, desk.auth, desk.clock.now);
  expect(otherGrant.status).toBe(200);

  enabled = false;
  await syncDesktopRuntimeTurns(host);
  expect(turns).toHaveLength(0);

  enabled = true;
  await syncDesktopRuntimeTurns(host);
  expect(turns.length).toBe(1);
  expect(turns[0].botId).toBe("bot-7");
  expect(turns[0].threadId).toBe(`bot-bot-7-task-${desk.first.id}`);
  expect(turns[0].companyTask).toEqual({ taskId: desk.first.id, action: "work", assignmentId: dispatched.body.task.runtimeAssignmentId });
  expect(turns[0].text).toContain("列出事项");
  expect(turns[0].approvalMode).toBe("full");
  // Simulate a lost first desktop before any tools could mount.
  await syncDesktopRuntimeTurns(host);
  expect(turns).toHaveLength(1);
  desk.clock.now += 60_001;
  host.reportedBots = undefined;
  await syncDesktopRuntimeTurns(host);
  expect(turns).toHaveLength(2);
  await expect(turns[0].checkDesktopTools()).rejects.toThrow();
  await turns[1].checkDesktopTools();
  desk.clock.now += 60_001;
  host.reportedBots = undefined;
  await syncDesktopRuntimeTurns({ ...host, opened: new Set<string>() });
  expect(turns).toHaveLength(2);
  enabled = false;
  await expect(turns[1].checkDesktopTools()).rejects.toThrow();
});

it.each(["direct", "http"])("runs two Bot assignments through the local driver and writes each tool result to its own task (%s)", async (transportKind) => {
  let snapshot, payOrigin;
  if (transportKind === "http") {
    const dir = mkdtempSync(join(tmpdir(), "desktop-pay-"));
    roots.push(dir);
    snapshot = join(dir, "pay.json");
    const server = await startPayServer(0, {
      LINGQITU_PAY_STATE: snapshot,
      LINGQITU_PASS_SIGNING_KEY: newKeyPair().privateKey,
      LINGQITU_USAGE_VERIFY_KEY: newKeyPair().publicKey,
    });
    if (!server.listening) await once(server, "listening");
    payServers.push(server);
    payOrigin = `http://127.0.0.1:${server.address().port}`;
  }
  const desk = world("two-desktop-bots@b.c");
  desk.payOrigin = payOrigin;
  desk.evidenceResponses = [];
  const request = async (method, path, body, authorization, now) => {
    if (!payOrigin) return handlePayRequest(method, path, body, authorization, now);
    const response = await fetch(payOrigin + path, {
      method, headers: { authorization, "content-type": "application/json" },
      ...(method === "GET" ? {} : { body: JSON.stringify(body) }),
    });
    expect(response.status).toBe(200);
    return { status: response.status, body: await response.json() };
  };
  const paired = await request("POST", "/api/cloud/desktops", {}, desk.auth, desk.clock.now);
  expect(paired.status).toBe(200);
  const desktopToken = paired.body.token;
  const assignments = [[desk.first, "ada"], [desk.second, "bo"]];
  const bots = assignments.map(([, id]) => ({ id }));
  expect((await request("POST", "/api/core-agent/inventory", { bots }, `Bearer ${desktopToken}`, desk.clock.now)).status).toBe(200);
  const ids = new Map();
  for (const [task, bot] of assignments) {
    const capability = `bot:${bot}`;
    expect((await request("POST", "/api/core-agent/grants", {
      capability, action: "work", resourceScope: `tasks/${task.id}.txt`, decisionMode: "full",
    }, desk.auth, desk.clock.now)).status).toBe(200);
    const dispatched = await request("POST", `/api/core-agent/tasks/${task.id}/dispatch`, {
      capabilityId: capability, action: "work",
    }, desk.auth, desk.clock.now);
    expect(dispatched.body.task.status).toBe("verifying");
    ids.set(task.id, dispatched.body.task.runtimeAssignmentId);
  }

  const { fetchImpl, seen } = transport(desk, "two-bots");
  const turns = [];
  const started = await startPairedDesktopRuntime(
    { instanceId: "lingqitu-us", displayName: "灵启途", enabled: true, config: {}, environment: {} },
    {
      origins: { pay: ORIGIN, us: ORIGIN },
      session: () => SESSION,
      desktopToken: () => desktopToken,
      fetch: fetchImpl,
      bots: () => bots,
      intervalMs: 60_000,
      integrations: () => ({
        custom: { notes: { command: process.execPath, args: [desk.script], env: { LQT_FIXTURE_OUTPUT: desk.root } } },
      }),
      observeTurn: (turn) => turns.push(turn),
    },
  );
  open.push(started);
  await started.started;
  if (snapshot) {
    await expect.poll(() => desk.evidenceResponses, { timeout: 8_000 }).toEqual([200, 200]);
    // Reload before any polling GET can persist the in-memory state.
    loadPayState(snapshot);
  }
  const readTasks = async () => (await request("GET", "/api/core-agent", {}, desk.auth, desk.clock.now))
    .body.coreAgent.goals.flatMap((goal) => goal.tasks);
  await expect.poll(async () => (await readTasks()).map((task) => task.status), { timeout: 8_000 })
    .toEqual(["completed", "completed"]);
  const evidence = seen.filter((entry) => entry.path.endsWith("/evidence"));
  expect(evidence).toHaveLength(2);
  expect(turns).toHaveLength(2);
  for (const [task, bot] of assignments) {
    const turn = turns.find((row) => row.companyTask.taskId === task.id);
    expect(turn).toMatchObject({ botId: bot, threadId: `bot-${bot}-task-${task.id}` });
    expect(turn.companyTask.assignmentId).toBe(ids.get(task.id));
    expect(seen.filter((entry) => entry.path === "/api/cloud/tasks" && entry.body.botTurn?.taskId === task.id).map((entry) => entry.body.botTurn))
      .toEqual([{ taskId: task.id, assignmentId: ids.get(task.id) }]);
    expect(readFileSync(join(desk.root, "notes", `${bot}.txt`), "utf8")).toBe(bot);
    expect(evidence.find((row) => row.path.endsWith(`/${task.id}/evidence`)).body).toMatchObject({
      assignmentId: ids.get(task.id), filesChanged: [`notes/${bot}.txt`], okToolCalls: 1,
    });
    const completed = (await readTasks()).find((row) => row.id === task.id);
    expect(completed.status).toBe("completed");
    expect(completed.execution.verified).toBe(false);
    expect(completed.acceptance.outcome).toBe("no_criteria");
  }
}, 30_000);

it("runs two Bot assignments with file_output criteria and passes structured acceptance via trusted readback", async () => {
  const desk = world("two-bots-criteria@b.c");
  const paired = handlePay("POST", "/api/cloud/desktops", {}, desk.auth, desk.clock.now);
  expect(paired.status).toBe(200);
  const desktopToken = paired.body.token;
  const assignments = [[desk.first, "ada"], [desk.second, "bo"]];
  const bots = assignments.map(([, id]) => ({ id }));
  expect((await handlePayRequest("POST", "/api/core-agent/inventory", { bots }, `Bearer ${desktopToken}`, desk.clock.now)).status).toBe(200);
  const ids = new Map();
  for (const [task, bot] of assignments) {
    const updated = await handlePayRequest("POST", `/api/core-agent/tasks/${task.id}`, {
      action: "edit",
      criteria: {
        schemaVersion: 1,
        criteria: [{
          id: `file-${bot}`,
          type: "file_output",
          description: `Write notes/${bot}.txt`,
          required: true,
          config: { path: `notes/${bot}.txt`, equals: bot },
        }],
      },
    }, desk.auth, desk.clock.now);
    expect(updated.status).toBe(200);
    const capability = `bot:${bot}`;
    expect((await handlePayRequest("POST", "/api/core-agent/grants", {
      capability, action: "work", resourceScope: `tasks/${task.id}.txt`, decisionMode: "full",
    }, desk.auth, desk.clock.now)).status).toBe(200);
    const dispatched = await handlePayRequest("POST", `/api/core-agent/tasks/${task.id}/dispatch`, {
      capabilityId: capability, action: "work",
    }, desk.auth, desk.clock.now);
    expect(dispatched.body.task.status).toBe("verifying");
    ids.set(task.id, dispatched.body.task.runtimeAssignmentId);
  }

  const { fetchImpl, seen } = transport(desk, "two-bots");
  const started = await startPairedDesktopRuntime(
    { instanceId: "lingqitu-us", displayName: "灵启途", enabled: true, config: {}, environment: {} },
    {
      origins: { pay: ORIGIN, us: ORIGIN },
      session: () => SESSION,
      desktopToken: () => desktopToken,
      fetch: fetchImpl,
      bots: () => bots,
      cwd: () => desk.root,
      intervalMs: 60_000,
      integrations: () => ({
        custom: { notes: { command: process.execPath, args: [desk.script], env: { LQT_FIXTURE_OUTPUT: desk.root } } },
      }),
    },
  );
  open.push(started);
  await started.started;
  const readTasks = async () => (await handlePayRequest("GET", "/api/core-agent", {}, desk.auth, desk.clock.now))
    .body.coreAgent.goals.flatMap((goal) => goal.tasks);
  await expect.poll(async () => (await readTasks()).map((task) => task.status), { timeout: 8_000 })
    .toEqual(["completed", "completed"]);
  const evidence = seen.filter((entry) => entry.path.endsWith("/evidence"));
  expect(evidence).toHaveLength(2);
  for (const [task, bot] of assignments) {
    const posted = evidence.find((row) => row.path.endsWith(`/${task.id}/evidence`)).body;
    expect(posted).toMatchObject({
      assignmentId: ids.get(task.id),
      botId: bot,
      threadId: `bot-${bot}-task-${task.id}`,
      filesChanged: [`notes/${bot}.txt`],
      fileContents: [{ path: `notes/${bot}.txt`, text: bot }],
    });
    const completed = (await readTasks()).find((row) => row.id === task.id);
    expect(completed.execution.verified).toBe(true);
    expect(completed.acceptance.outcome).toBe("completed");
    expect(completed.acceptance.items[0].result).toBe("passed");
  }
}, 30_000);

it("sends assignmentId on failed bot turn completion", async () => {
  const desk = world("bot-turn-fail@b.c");
  const paired = handlePay("POST", "/api/cloud/desktops", {}, desk.auth, desk.clock.now);
  const desktopToken = paired.body.token;
  expect((await handlePayRequest("POST", "/api/core-agent/inventory", { bots: [{ id: "ada" }] }, `Bearer ${desktopToken}`, desk.clock.now)).status).toBe(200);
  expect((await handlePayRequest("POST", "/api/core-agent/grants", {
    capability: "bot:ada", action: "work", resourceScope: `tasks/${desk.first.id}.txt`, decisionMode: "full",
  }, desk.auth, desk.clock.now)).status).toBe(200);
  const dispatched = await handlePayRequest("POST", `/api/core-agent/tasks/${desk.first.id}/dispatch`, {
    capabilityId: "bot:ada", action: "work",
  }, desk.auth, desk.clock.now);
  const assignmentId = dispatched.body.task.runtimeAssignmentId;

  const { fetchImpl, seen } = transport(desk, "fail");
  const started = await startPairedDesktopRuntime(
    { instanceId: "lingqitu-us", displayName: "灵启途", enabled: true, config: {}, environment: {} },
    {
      origins: { pay: ORIGIN, us: ORIGIN },
      session: () => SESSION,
      desktopToken: () => desktopToken,
      fetch: fetchImpl,
      bots: () => [{ id: "ada" }],
      intervalMs: 60_000,
      integrations: () => ({ custom: { notes: { command: process.execPath, args: [desk.script], env: {} } } }),
    },
  );
  open.push(started);
  await started.started;
  await expect.poll(() => seen.some((entry) => entry.path.endsWith("/desktop-turn") && entry.body.event === "failed")).toBe(true);
  const failCall = seen.find((entry) => entry.path.endsWith("/desktop-turn") && entry.body.event === "failed");
  expect(failCall.body).toEqual({ event: "failed", assignmentId });
  const tree = await handlePayRequest("GET", "/api/core-agent", {}, `Bearer ${desktopToken}`, desk.clock.now);
  const task = tree.body.coreAgent.goals.flatMap((goal) => goal.tasks).find((row) => row.id === desk.first.id);
  expect(task.execution.records.map((row) => row.kind)).toEqual(["dispatched", "turn_opened", "turn_failed"]);
}, 30_000);
it("keeps model rounds on their task when desktop turns interleave", async () => {
  const { fetchImpl } = transport({});
  const first = await (await fetchImpl(`${ORIGIN}/api/cloud/tasks`, { method: "POST" })).json();
  const second = await (await fetchImpl(`${ORIGIN}/api/cloud/tasks`, { method: "POST" })).json();
  const call = async (pass) => (await fetchImpl(`${ORIGIN}/api/cloud/harness`, {
    method: "POST",
    headers: { authorization: `Bearer ${SESSION}`, "x-lingqitu-pass": pass },
    body: JSON.stringify({ tools: [{ function: { name: "notes_write" } }] }),
  })).json();
  expect((await call(first.pass)).choices[0].message.tool_calls).toHaveLength(1);
  expect((await call(second.pass)).choices[0].message.tool_calls).toHaveLength(1);
  const renewed = await (await fetchImpl(`${ORIGIN}/api/cloud/tasks/${first.task.id}/pass`, { method: "POST" })).json();
  expect((await call(renewed.pass)).choices[0].message.content).toBe("好的。");
  expect((await call(second.pass)).choices[0].message.content).toBe("好的。");
});
