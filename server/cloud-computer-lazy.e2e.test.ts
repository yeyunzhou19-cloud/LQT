// Disposable server home, synthetic engines and loopback ECS/account endpoints.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAliyunEcsStub, createLingqituAccountStub } from "./testing/aliyun-ecs-stub.ts";
import { CONTROL_WAITED } from "./control-client.ts";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { freePortBlock } from "./testing/ports.ts";
import { openSse, type SseRecorder } from "./testing/sse.ts";
import { withoutTurnClock } from "./testing/turn-clock-text.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FAKE_CLAUDE = join(ROOT, "server/testing/fake-claude-cli.ts");
const ACCOUNT_TOKEN = "4".repeat(64);
// A one-pixel JPEG returned by the ECS command fixture.
const FRAME = Buffer.from("/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==", "base64");

describe("a cloud computer starts only when the bot uses it", () => {
  let home = "";
  let data = "";
  let dumpFile = "";
  let finishFile = "";
  let base = "";
  let child: ChildProcess | null = null;
  let output = "";
  let ecs: Awaited<ReturnType<typeof createAliyunEcsStub>>;
  let account: Awaited<ReturnType<typeof createLingqituAccountStub>>;
  let events: SseRecorder;
  const written = new Map<string, string>();

  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(base + path, {
      method, headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json().catch(() => null) as any };
  };
  const apiOk = async (method: string, path: string, body?: unknown) => {
    const result = await api(method, path, body);
    expect(result.status, `${method} ${path}: ${JSON.stringify(result.body)}`).toBeLessThan(400);
    return result.body;
  };
  async function until<T>(read: () => T | Promise<T>, accept: (value: T) => boolean, ms = 20_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
      const value = await read();
      if (accept(value)) return value;
      if (Date.now() >= end) throw new Error(`Fixture wait expired: ${JSON.stringify(value)}\n${output.slice(-4000)}`);
      await new Promise(resolve => setTimeout(resolve, 40));
    }
  }
  const starts = (botId: string) => events.frames
    .filter(frame => frame.kind === "computer" && frame.botId === botId)
    .map(({ state, place }) => ({ state, place }));
  const creates = () => ecs.callsTo("RunInstances").length;
  const resumes = () => ecs.callsTo("StartInstance").length;
  const task = async (botId: string) =>
    (await apiOk("GET", "/api/bots?messages=40")).bots.find((bot: any) => bot.id === botId);
  const idle = (botId: string) => until(() => task(botId), bot => bot?.busy === false);
  const lastReply = async (botId: string) => (await task(botId))?.messages.findLast((message: any) => message.kind === "text" && message.role === "bot");
  const failedRow = (botId: string) => until<any>(
    async () => (await task(botId))?.messages.findLast((message: any) => message.tool?.name?.startsWith("error:")),
    Boolean,
  );
  const errorRows = async (threadId: string) =>
    (await apiOk("GET", `/api/threads/${threadId}/messages?limit=60`)).messages
      .filter((message: any) => message.tool?.name?.startsWith("error:"));
  const selectComputer = (sent: any, surface?: string) => {
    const agents = sent.mcpConfig.mcpServers.agents;
    const upstream = agents.env.LINGQITU_GATE_UPSTREAM ? JSON.parse(agents.env.LINGQITU_GATE_UPSTREAM).env : agents.env;
    return fetch(`${base}/api/internal/computer/select`, {
      method: surface ? "POST" : "GET",
      headers: { authorization: `Bearer ${upstream.LINGQITU_COMMS_TOKEN}`, "content-type": "application/json" },
      ...(surface ? { body: JSON.stringify({ surface }) } : {}),
    }).then(response => response.json() as Promise<any>);
  };
  const dump = (): Promise<any> => until((): any => {
    if (!existsSync(dumpFile)) return null;
    try { return JSON.parse(readFileSync(dumpFile, "utf8")); } catch { return null; }
  }, Boolean);
  /** One JSON-RPC request on the mounted cloud computer, exactly as
   * harness-mcp-proxy sends it for the engine. */
  const computerCall = async (sent: any, method: string, params: unknown = {}) => {
    const env = sent.mcpConfig.mcpServers.computer.env;
    const response = await fetch(new URL("/api/internal/computer/mcp", env.LINGQITU_HARNESS_URL), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${env.LINGQITU_MCP_TOKEN_COMPUTER}` },
      body: JSON.stringify({ method, params }),
    });
    return { status: response.status, body: await response.json() as any };
  };
  const startTurn = async (botId: string, text: string) => {
    rmSync(dumpFile, { force: true });
    rmSync(finishFile, { force: true });
    await apiOk("POST", `/api/bots/${botId}/messages`, { text });
    return dump();
  };
  const finish = async (botId: string) => {
    writeFileSync(finishFile, "finish");
    await idle(botId);
  };
  const cloudBot = async (name: string, patch: Record<string, unknown> = {}) => {
    const { bot } = await apiOk("POST", "/api/bots", { name });
    await apiOk("PATCH", `/api/bots/${bot.id}`, {
      modelSelection: { instanceId: "claude", model: "claude-sonnet-5" }, browser: false, computer: "cloud", ...patch,
    });
    return bot as { id: string; name: string; threadId: string };
  };

  beforeAll(async () => {
    ecs = await createAliyunEcsStub({
      frameBase64: FRAME.toString("base64"),
      onCommand: (command) => {
        if (command.includes("ogb-panel")) return { stdout: `captured${FRAME.toString("base64")}` };
        if (command.startsWith("stat -c %s ")) return { stdout: String(FRAME.length) };
        if (command.startsWith("tail -c +")) return { stdout: FRAME.toString("base64") };
        const append = /printf %s '([A-Za-z0-9+/=]*)' \| base64 -d >> '([^']*)'/.exec(command);
        const moved = /mv '([^']*)' '([^']*)'/.exec(command);
        if (append && moved) written.set(moved[2], Buffer.from(append[1], "base64").toString("utf8"));
        return { stdout: command.includes("echo WROTE") ? "WROTE" : "ok" };
      },
    });
    account = await createLingqituAccountStub({ token: ACCOUNT_TOKEN, turns: 4 });

    home = mkdtempSync(join(tmpdir(), "lingqitu-cloud-lazy-"));
    data = join(home, "data");
    dumpFile = join(home, "dump.json");
    finishFile = join(home, "finish");
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, "config.json"), JSON.stringify({ instances: {
      claude: {
        driver: "claudeAgent", config: { cli: FAKE_CLAUDE },
        environment: { FAKE_CLAUDE_MODE: "slow", FAKE_CLAUDE_DUMP: dumpFile, FAKE_CLAUDE_SLOW_FINISH_GATE: finishFile },
      },
      // The same CLI, whose every turn first takes one screenshot through
      // the cloud computer's tools, as a model's first computer call does.
      uses: {
        driver: "claudeAgent", config: { cli: FAKE_CLAUDE },
        environment: { FAKE_CLAUDE_USES_CLOUD_COMPUTER: "1" },
      },
      // The same CLI, signed out: what a Cloud with no AI sign-in yet runs.
      "claude-out": {
        driver: "claudeAgent", config: { cli: FAKE_CLAUDE },
        environment: { FAKE_CLAUDE_MODE: "not-logged-in", FAKE_CLAUDE_AUTH: "out" },
      },
    } }));
    const port = await freePortBlock([0, 1]);
    base = `http://127.0.0.1:${port}`;
    const allowed = JSON.stringify([base, ecs.url, account.url]);
    const offlinePrelude = `data:text/javascript,${encodeURIComponent(`
      const fetchImpl = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        const origin = new URL(input instanceof Request ? input.url : input).origin;
        return ${allowed}.includes(origin) ? fetchImpl(input, { ...init, redirect: "error" }) : new Response("offline fixture", { status: 503 });
      };
    `)}`;
    child = spawn(process.execPath, ["--import", offlinePrelude, join(ROOT, "server/index.ts")], {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        HOME: home, USERPROFILE: home, LINGQITU_DATA_DIR: data, TEMP: home, TMP: home, TMPDIR: home,
        LINGQITU_PORT: String(port), LINGQITU_WEBHOOK_PORT: String(port + 1),
        ...ecs.env(),
        LINGQITU_PAY_ORIGIN: account.url,
        LINGQITU_COMPUTER_CALL_ACT_WITHIN_MS: "1000",

      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", chunk => { output += chunk; });
    child.stderr?.on("data", chunk => { output += chunk; });
    await until(async () => {
      if (child!.exitCode !== null) throw new Error(`the server exited:\n${output}`);
      try { return (await fetch(`${base}/api/health`)).ok; } catch { return false; }
    }, Boolean, 30_000);
    // Chief first makes the seeded bot its team's Chief, which answers a teammate's failed run with a Problems to look at
    // turn of its own on Claude: its dump would stand in for the turn under test. Stepped down, each dump is the test's own.
    const seeded = (await apiOk("GET", "/api/bots?messages=0")).bots.find((bot: any) => bot.chiefOfStaff);
    await apiOk("PATCH", `/api/bots/${seeded.id}`, { chiefOfStaff: false });
    await apiOk("PUT", "/api/lingqitu/session", { token: ACCOUNT_TOKEN });
    events = await openSse(`${base}/api/events`);
    await events.until(frame => frame.kind === "hello");
  }, 60_000);

  beforeEach(() => { ecs.reset(); account.turns = 4; });

  afterAll(async () => {
    events?.close();
    if (child) await waitForExit(child, { signal: "SIGTERM" });
    await ecs?.close();
    await account?.close();
    if (home) await removeTempDir(home);
  });

  it("choosing Cloud computer and opening the Computer panel create and wake nothing", async () => {
    const before = ecs.calls.length;
    const bot = await cloudBot("Chooser");
    const status = await apiOk("GET", `/api/bots/${bot.id}/computer?threadId=${bot.threadId}`);
    expect(status).toMatchObject({ surface: "cloud", backend: "box", configured: true, box: null });
    expect(creates()).toBe(0);
    expect(resumes()).toBe(0);
    expect(ecs.calls.slice(before).every(request => request.action === "DescribeInstances")).toBe(true);
    await apiOk("DELETE", `/api/bots/${bot.id}`);
  });

  it("a plain chat on Cloud computer makes no ECS call at all", async () => {
    const bot = await cloudBot("Chatter");
    const before = ecs.calls.length;
    const sent = await startTurn(bot.id, "hi");
    expect(sent.mcpConfig.mcpServers.computer?.args).toEqual([expect.stringMatching(/harness-mcp-proxy\.(?:ts|js)$/), "computer"]);
    expect(sent.systemPrompt).toContain("assigned cloud computer");
    const listed = await computerCall(sent, "tools/list");
    expect(listed.body.result.tools.map((tool: { name: string }) => tool.name)).toContain("screenshot");
    await finish(bot.id);
    expect(withoutTurnClock((await lastReply(bot.id))?.text ?? "")).toContain("reply to: hi");
    expect(ecs.calls.slice(before)).toEqual([]);
    expect(starts(bot.id)).toEqual([]);
    await apiOk("DELETE", `/api/bots/${bot.id}`);
  }, 30_000);

  it("a room message to a member on Cloud computer makes no ECS call either", async () => {
    const bot = await cloudBot("Room member");
    const { group } = await apiOk("POST", "/api/groups", { name: "Lazy room", memberIds: [bot.id] });
    await apiOk("PATCH", `/api/groups/${group.id}/setup`, { action: "skip" });
    const before = ecs.calls.length;
    rmSync(dumpFile, { force: true });
    rmSync(finishFile, { force: true });
    await apiOk("POST", `/api/groups/${group.id}/messages`, { text: "hi" });
    const sent = await dump();
    expect(sent.mcpConfig.mcpServers.computer?.args?.at(-1)).toBe("computer");
    await finish(bot.id);
    expect(ecs.calls.slice(before)).toEqual([]);
    await apiOk("DELETE", `/api/groups/${group.id}`);
    await apiOk("DELETE", `/api/bots/${bot.id}`);
  }, 30_000);

  it("the first computer call creates the cloud computer exactly once and says so in the chat", async () => {
    const bot = await cloudBot("Worker");
    const sent = await startTurn(bot.id, "Open the cloud desktop");
    expect(creates()).toBe(0);
    const first = await computerCall(sent, "tools/call", { name: "screenshot", arguments: {} });
    expect(first.status).toBe(200);
    expect(first.body.result.isError, JSON.stringify(first.body)).toBeFalsy();
    expect(first.body.result.content[0]).toMatchObject({ type: "image", mimeType: "image/jpeg" });
    expect(creates()).toBe(1);
    const second = await computerCall(sent, "tools/call", { name: "screenshot", arguments: {} });
    expect(second.body.result.isError).toBeFalsy();
    expect(creates()).toBe(1);
    expect(resumes()).toBe(0);
    expect(starts(bot.id)).toEqual([{ state: "provisioning", place: "cloud" }]);
    await finish(bot.id);

    [...ecs.instances.values()][0]!.Status = "Stopped";
    const wakeGate = ecs.gateAction("StartInstance");
    const next = await startTurn(bot.id, "Look again");
    expect(resumes()).toBe(0);
    const waiting = computerCall(next, "tools/call", { name: "screenshot", arguments: {} });
    await wakeGate.entered;
    await new Promise(resolve => setTimeout(resolve, 1_100));
    wakeGate.release();
    const waited = await waiting;
    expect(waited.body.result).toEqual({ isError: true, content: [{ type: "text", text: CONTROL_WAITED }] });
    expect(resumes()).toBe(1);
    const woken = await computerCall(next, "tools/call", { name: "screenshot", arguments: {} });
    expect(woken.body.result.isError, JSON.stringify(woken.body)).toBeFalsy();
    expect(woken.body.result.content[0]).toMatchObject({ type: "image", mimeType: "image/jpeg" });
    expect(resumes()).toBe(1);
    expect(creates()).toBe(1);
    expect(starts(bot.id)).toEqual([{ state: "provisioning", place: "cloud" }, { state: "waking", place: "cloud" }]);
    await finish(bot.id);
    await apiOk("DELETE", `/api/bots/${bot.id}`);
  }, 60_000);

  it("a signed-out engine fails with the existing sign-in row and no ECS call", async () => {
    const bot = await cloudBot("Signed out", { modelSelection: { instanceId: "claude-out", model: "claude-sonnet-5" } });
    const before = ecs.calls.length;
    await apiOk("POST", `/api/bots/${bot.id}/messages`, { text: "hi" });
    const row = await failedRow(bot.id);
    await idle(bot.id);
    expect(row.tool).toMatchObject({ ok: false, setup: true });
    expect(row.tool.name).toMatch(/Not logged in/);
    expect(ecs.calls.slice(before)).toEqual([]);
    await apiOk("DELETE", `/api/bots/${bot.id}`);
  }, 30_000);

  it("a tool selection without the computer is refused before any ECS call, and select_computer does not offer it", async () => {
    const bot = await cloudBot("Scribe", { toolScope: { deny: ["mcp:computer:*"] } });
    const before = ecs.calls.length;
    await apiOk("POST", `/api/bots/${bot.id}/messages`, { text: "hi" });
    const row = await failedRow(bot.id);
    expect(row.tool.name).toBe("error: What Scribe can use doesn't include a desktop. Change what Scribe can use in its settings.");
    expect(row.tool.place).toEqual({ state: "cc-tools-off", params: { bot: "Scribe" }, source: "works-on" });
    await idle(bot.id);
    expect(ecs.calls.slice(before)).toEqual([]);

    await apiOk("PATCH", `/api/bots/${bot.id}`, { computer: null });
    const sent = await startTurn(bot.id, "Which computers can you use?");
    const agents = sent.mcpConfig.mcpServers.agents;
    const upstream = agents.env.LINGQITU_GATE_UPSTREAM ? JSON.parse(agents.env.LINGQITU_GATE_UPSTREAM).env : agents.env;
    const selection = await fetch(`${base}/api/internal/computer/select`, {
      headers: { authorization: `Bearer ${upstream.LINGQITU_COMMS_TOKEN}` },
    }).then(response => response.json() as Promise<any>);
    expect(selection.options.find((option: { surface: string }) => option.surface === "cloud")).toMatchObject({
      available: false, reason: "What Scribe can use doesn't include a desktop. Change what Scribe can use in its settings.",
    });
    await finish(bot.id);
    expect(ecs.calls.slice(before)).toEqual([]);
    await apiOk("DELETE", `/api/bots/${bot.id}`);
  }, 30_000);

  it("select_computer counts the cloud computer this turn mounted as chosen before it starts: no restart, no pin", async () => {
    const bot = await cloudBot("Selector");
    const before = creates();
    const sent = await startTurn(bot.id, "Check the weather site on your desktop");
    expect((await selectComputer(sent)).current).toBe("cloud");
    expect(await selectComputer(sent, "cloud")).toMatchObject({ status: "ready", surface: "cloud" });
    expect(await selectComputer(sent, "auto")).toMatchObject({ status: "ready", surface: "cloud" });
    rmSync(dumpFile, { force: true });
    await finish(bot.id);
    await new Promise(resolve => setTimeout(resolve, 750));
    expect(existsSync(dumpFile)).toBe(false);
    expect((await task(bot.id))?.busy).toBe(false);
    const thread = (await task(bot.id))?.tasks.find((candidate: any) => candidate.threadId === bot.threadId);
    expect(thread?.surface).toBeUndefined();
    expect(creates()).toBe(before);
    await apiOk("DELETE", `/api/bots/${bot.id}`);
  }, 30_000);

  it("work on Auto shares the account computer without creating it; a consult gets no computer", async () => {
    const auto = async (name: string) => {
      const bot = await cloudBot(name);
      const own = await startTurn(bot.id, "Open the cloud desktop");
      expect((await computerCall(own, "tools/call", { name: "screenshot", arguments: {} })).body.result.isError).toBeFalsy();
      await finish(bot.id);
      await apiOk("PATCH", `/api/bots/${bot.id}`, { computer: null });
      return bot;
    };
    const writer = await auto("Writer");
    const asked = await auto("Asked");
    const fresh = await cloudBot("Fresh", { computer: null });
    const sender = await cloudBot("Sender", { computer: null });
    const before = { creates: creates(), resumes: resumes() };
    const agents = (await startTurn(sender.id, "Hand the desktop check over")).mcpConfig.mcpServers.agents;
    const token = (agents.env.LINGQITU_GATE_UPSTREAM ? JSON.parse(agents.env.LINGQITU_GATE_UPSTREAM).env : agents.env).LINGQITU_COMMS_TOKEN;
    const handed = async (botId: string, call: Record<string, unknown>) => {
      rmSync(dumpFile, { force: true });
      const response = await fetch(`${base}/api/internal/coordinate-bots`, {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ botIds: [botId], ...call }),
      });
      expect(response.status, await response.clone().text()).toBe(200);
      const sent = await dump();
      expect(sent.cwd).toContain(botId);
      return sent;
    };
    const work = await handed(writer.id, { message: "Check the weather site on your desktop" });
    expect(work.mcpConfig.mcpServers.computer?.args).toEqual([expect.stringMatching(/harness-mcp-proxy\.(?:ts|js)$/), "computer"]);
    expect(work.systemPrompt).toContain("assigned cloud computer");
    const consult = await handed(asked.id, { message: "Which weather site do you use?", consult: true });
    expect(consult.mcpConfig.mcpServers.computer).toBeUndefined();
    const freshWork = await handed(fresh.id, { message: "Check the weather site on your desktop" });
    expect(freshWork.mcpConfig.mcpServers.computer?.args).toEqual([expect.stringMatching(/harness-mcp-proxy\.(?:ts|js)$/), "computer"]);
    writeFileSync(finishFile, "finish");
    for (const bot of [writer, asked, fresh, sender]) await idle(bot.id);
    // Mounting is lazy: nothing was created or woken without a computer call.
    expect({ creates: creates(), resumes: resumes() }).toEqual(before);
    // A finished hand-off can still be settling its dispatch for a moment after the bot reads idle; the delete waits for it.
    for (const bot of [writer, asked, fresh, sender]) {
      const deleted = await until(() => api("DELETE", `/api/bots/${bot.id}`), (response) => response.status !== 409);
      expect(deleted.status).toBeLessThan(400);
    }
  }, 90_000);

  it("a room member whose cloud computer can't start says why in the room, once, under its own name", async () => {
    account.turns = 0;
    try {
      const bot = await cloudBot("Roomie", { modelSelection: { instanceId: "uses", model: "claude-sonnet-5" } });
      const { group } = await apiOk("POST", "/api/groups", { name: "Refused room", memberIds: [bot.id] });
      await apiOk("PATCH", `/api/groups/${group.id}/setup`, { action: "skip" });
      await apiOk("POST", `/api/groups/${group.id}/messages`, { text: "take a screenshot of your desktop" });
      await until(() => errorRows(group.threadId), rows => rows.length > 0, 30_000);
      await idle(bot.id);
      await new Promise(resolve => setTimeout(resolve, 500));
      const rows = await errorRows(group.threadId);
      expect(rows).toHaveLength(1);
      expect(rows[0].from).toMatchObject({ botId: bot.id, name: "Roomie" });
      expect(rows[0].tool.name).toBe("error: The cloud desktop couldn't start Roomie's desktop: 还没购买额度，云端电脑不会开机。.");
      expect(creates()).toBe(0);
      expect(rows[0].tool.place).toEqual({ state: "cc-provider", params: { bot: "Roomie", words: "还没购买额度，云端电脑不会开机。." }, source: "room" });
      await apiOk("DELETE", `/api/groups/${group.id}`);
      await apiOk("DELETE", `/api/bots/${bot.id}`);
    } finally {
      account.turns = 4;
    }
  }, 45_000);

  it("a cloud routine whose computer can't start records that cause on its run", async () => {
    account.turns = 0;
    try {
      const { bot } = await apiOk("POST", "/api/bots", { name: "Runner" });
      await apiOk("PATCH", `/api/bots/${bot.id}`, { modelSelection: { instanceId: "uses", model: "claude-sonnet-5" }, browser: false });
      const { routine } = await apiOk("POST", "/api/routines", {
        name: "Cloud check", botId: bot.id, prompt: "Screenshot the desktop.", runOn: "cloud", enabled: false,
        schedule: { type: "interval", everyMinutes: 60, anchorAt: Date.now() + 3_600_000 },
      });
      const { run } = await apiOk("POST", `/api/routines/${routine.id}/run`, {});
      const finished = await until(
        async () => (await apiOk("GET", "/api/routines")).runs.find((candidate: any) => candidate.id === run.id),
        (candidate: any) => Boolean(candidate) && !["queued", "running", "waiting"].includes(candidate.status),
        45_000,
      );
      const rows = await errorRows(finished.threadId);
      expect(rows).toHaveLength(1);
      expect(finished.status).toBe("failed");
      expect(`error: ${finished.error}`).toBe(rows[0].tool.name);
      expect(finished.error).toBe("The cloud desktop couldn't start Runner's desktop: 还没购买额度，云端电脑不会开机。. Change where this routine runs.");
      expect(creates()).toBe(0);
      expect(rows[0].tool.place).toEqual({ state: "cc-provider", params: { bot: "Runner", words: "还没购买额度，云端电脑不会开机。." }, source: "routine" });
      await until(() => task(bot.id), current => current?.busy === false && current.tasks.every((entry: any) => !entry.busy));
      await apiOk("DELETE", `/api/routines/${routine.id}`);
      await apiOk("DELETE", `/api/bots/${bot.id}`);
    } finally {
      account.turns = 4;
    }
  }, 60_000);

  it("copies files between the cloud computer and the folder the turn works in, in a chat and in a room", async () => {
    const bot = await cloudBot("Copier");
    const sent = await startTurn(bot.id, "Bring the results back");
    const call = (turn: any, name: string, args: unknown) => computerCall(turn, "tools/call", { name, arguments: args });
    const brought = await call(sent, "copy_from_computer", { path: "/home/user/out/frame.jpg", to: "results/frame.jpg" });
    expect(brought.body.result, JSON.stringify(brought.body)).toEqual({ content: [{ type: "text", text: JSON.stringify({ path: join("results", "frame.jpg"), bytes: FRAME.length }) }] });
    expect(readFileSync(join(sent.cwd, "results", "frame.jpg"))).toEqual(FRAME);
    writeFileSync(join(sent.cwd, "query.sql"), "select 1;");
    expect((await call(sent, "copy_to_computer", { from: "query.sql", path: "/tmp/query.sql" })).body.result.isError).toBeFalsy();
    expect(written.get("/tmp/query.sql")).toBe("select 1;");
    expect((await call(sent, "copy_from_computer", { path: "/tmp/x", to: "../escaped" })).body.result.isError).toBe(true);
    const commands = ecs.callsTo("RunCommand").map(({ params }) => Buffer.from(params.CommandContent, "base64").toString("utf8"));
    expect(commands.some(command => command.startsWith("stat -c %s "))).toBe(true);
    expect(commands.some(command => command.startsWith("tail -c +"))).toBe(true);
    expect(commands.some(command => command.includes("base64 -d"))).toBe(true);
    await finish(bot.id);

    const { group } = await apiOk("POST", "/api/groups", { name: "Copy room", memberIds: [bot.id] });
    await apiOk("PATCH", `/api/groups/${group.id}/setup`, { action: "skip" });
    rmSync(dumpFile, { force: true });
    rmSync(finishFile, { force: true });
    await apiOk("POST", `/api/groups/${group.id}/messages`, { text: "Bring it here too" });
    const roomTurn = await dump();
    expect(roomTurn.cwd).not.toBe(sent.cwd);
    expect((await call(roomTurn, "copy_from_computer", { path: "/tmp/frame.jpg" })).body.result.isError).toBeFalsy();
    expect(readFileSync(join(roomTurn.cwd, "frame.jpg"))).toEqual(FRAME);
    await finish(bot.id);
    await apiOk("DELETE", `/api/groups/${group.id}`);
    await apiOk("DELETE", `/api/bots/${bot.id}`);
  }, 60_000);
});
