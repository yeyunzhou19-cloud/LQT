// The real server and fake Claude CLI against loopback account and ECS fixtures, with shorter start deadlines.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { createAliyunEcsStub, createLingqituAccountStub } from "./testing/aliyun-ecs-stub.ts";
import { freePortBlock } from "./testing/ports.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FAKE_CLAUDE = join(ROOT, "server/testing/fake-claude-cli.ts");
const SESSION_TOKEN = "4".repeat(64);
/** One computer call waits this long on a start; the whole start, this long. */
const CALL_WAIT_MS = 1_500;
const START_BUDGET_MS = 20_000;
const STILL_STARTING = "The cloud computer is still starting. This call was not performed. Take a fresh screenshot in a moment.";

describe("a slow cloud computer start", () => {
  let home = "";
  let dumpFile = "";
  let finishFile = "";
  let base = "";
  let child: ChildProcess | null = null;
  let output = "";
  let ecs: Awaited<ReturnType<typeof createAliyunEcsStub>>;
  let account: Awaited<ReturnType<typeof createLingqituAccountStub>>;

  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(base + path, {
      method, headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const parsed = await response.json().catch(() => null) as any;
    expect(response.status, `${method} ${path}: ${JSON.stringify(parsed)}`).toBeLessThan(400);
    return parsed;
  };
  async function until<T>(read: () => T | Promise<T>, accept: (value: T) => boolean, ms = 20_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
      const value = await read();
      if (accept(value)) return value;
      if (Date.now() >= end) throw new Error(`Fixture wait expired: ${JSON.stringify(value)}\n${output.slice(-4000)}`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  const creates = () => ecs.callsTo("RunInstances").length;
  const task = async (botId: string) => (await api("GET", "/api/bots?messages=40")).bots.find((bot: any) => bot.id === botId);
  const failedRows = async (botId: string) => (await task(botId))?.messages.filter((message: any) => message.tool?.name?.startsWith("error:")) ?? [];
  const startTurn = async (botId: string, text: string, threadId?: string) => {
    rmSync(dumpFile, { force: true });
    if (!threadId) rmSync(finishFile, { force: true });
    await api("POST", `/api/bots/${botId}/messages`, { text, ...(threadId ? { threadId } : {}) });
    return until((): any => {
      if (!existsSync(dumpFile)) return null;
      try { return JSON.parse(readFileSync(dumpFile, "utf8")); } catch { return null; }
    }, Boolean);
  };
  const screenshot = async (sent: any) => {
    const env = sent.mcpConfig.mcpServers.computer.env;
    const response = await fetch(new URL("/api/internal/computer/mcp", env.LINGQITU_HARNESS_URL), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${env.LINGQITU_MCP_TOKEN_COMPUTER}` },
      body: JSON.stringify({ method: "tools/call", params: { name: "screenshot", arguments: {} } }),
    });
    const body = await response.json() as any;
    expect(body.result, `${response.status} ${JSON.stringify(body)}\n${output.slice(-3000)}`).toBeDefined();
    return body.result as { isError?: boolean; content: Array<{ type: string; text?: string }> };
  };
  const cloudBot = async (name: string) => {
    const { bot } = await api("POST", "/api/bots", { name });
    await api("PATCH", `/api/bots/${bot.id}`, { modelSelection: { instanceId: "claude", model: "claude-sonnet-5" }, browser: false, computer: "cloud" });
    return bot as { id: string; threadId: string };
  };

  beforeAll(async () => {
    ecs = await createAliyunEcsStub();
    account = await createLingqituAccountStub({ token: SESSION_TOKEN, turns: 4 });

    home = mkdtempSync(join(tmpdir(), "lingqitu-cloud-slow-"));
    const data = join(home, "data");
    dumpFile = join(home, "dump.json");
    finishFile = join(home, "finish");
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, "config.json"), JSON.stringify({ instances: {
      claude: {
        driver: "claudeAgent", config: { cli: FAKE_CLAUDE },
        environment: { FAKE_CLAUDE_MODE: "slow", FAKE_CLAUDE_DUMP: dumpFile, FAKE_CLAUDE_SLOW_FINISH_GATE: finishFile },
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
        LINGQITU_COMPUTER_CALL_WAIT_MS: String(CALL_WAIT_MS),
        LINGQITU_CLOUD_COMPUTER_START_BUDGET_MS: String(START_BUDGET_MS),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", chunk => { output += chunk; });
    child.stderr?.on("data", chunk => { output += chunk; });
    await until(async () => {
      if (child!.exitCode !== null) throw new Error(`the server exited:\n${output}`);
      try { return (await fetch(`${base}/api/health`)).ok; } catch { return false; }
    }, Boolean, 30_000);
    await api("PUT", "/api/lingqitu/session", { token: SESSION_TOKEN });
  }, 60_000);

  beforeEach(() => ecs.reset());

  afterAll(async () => {
    await ecs?.close();
    await account?.close();
    if (child) await waitForExit(child, { signal: "SIGTERM" });
    if (home) await removeTempDir(home);
  });

  it("a call that outwaits its share is told the computer is still starting; a later call works, one create", async () => {
    const gate = ecs.gateAction("RunInstances");
    const bot = await cloudBot("Slow starter");
    const sent = await startTurn(bot.id, "Open the cloud desktop");
    expect(await screenshot(sent)).toEqual({ isError: true, content: [{ type: "text", text: STILL_STARTING }] });
    expect(creates()).toBe(1);

    gate.release();
    const later = await until(() => screenshot(sent), result => !result.isError, 20_000);
    expect(later.content[0]).toMatchObject({ type: "image" });
    expect(creates()).toBe(1);
    writeFileSync(finishFile, "finish");
    await until(() => task(bot.id), current => current?.busy === false);
    expect(await failedRows(bot.id)).toEqual([]);
    await api("DELETE", `/api/bots/${bot.id}`);
  }, 45_000);

  it("a call that cannot reach ECS is told to try again, and a later call in the same turn claims the computer", async () => {
    const bot = await cloudBot("Unreachable starter");
    const before = creates();
    ecs.dropRequests("DescribeInstances", 1);
    const sent = await startTurn(bot.id, "Open the cloud desktop");
    const first = await screenshot(sent);
    expect(first.isError).toBe(true);
    expect(first.content[0]?.text).toMatch(/^This turn could not reach the cloud computer just now \(.+\)\. This call was not performed; try it again in a moment\.$/);
    expect(ecs.callsTo("DescribeInstances")).toHaveLength(1);
    expect(creates()).toBe(before);
    const later = await until(() => screenshot(sent), result => !result.isError, 20_000);
    expect(later.content[0]).toMatchObject({ type: "image" });
    expect(creates()).toBe(before + 1);
    writeFileSync(finishFile, "finish");
    await until(() => task(bot.id), current => current?.busy === false);
    expect(await failedRows(bot.id)).toEqual([]);
    await api("DELETE", `/api/bots/${bot.id}`);
  }, 45_000);

  it("while another conversation has the computer, a call says so, not that it is starting", async () => {
    const bot = await cloudBot("Shared starter");
    const first = await startTurn(bot.id, "Open the cloud desktop");
    await until(() => screenshot(first), result => !result.isError, 20_000);
    // A second conversation of the same bot, while the first holds the computer.
    const { task: sibling } = await api("POST", `/api/bots/${bot.id}/tasks`, { title: "Second look" });
    const second = await startTurn(bot.id, "Look at the cloud desktop too", sibling.threadId);
    const answer = await screenshot(second);
    expect(answer.isError).toBe(true);
    expect(answer.content[0]?.text).toMatch(/^Another thread is using this computer\. This call was not performed\./);
    writeFileSync(finishFile, "finish");
    await until(() => task(bot.id), current => current?.busy === false && current.tasks.every((entry: any) => !entry.busy), 30_000);
    await api("DELETE", `/api/bots/${bot.id}`);
  }, 60_000);

  it("a start that stalls ends at the start budget with one row that says it didn't start, and the turn ends", async () => {
    ecs.gateAction("RunInstances");
    try {
      const bot = await cloudBot("Stuck starter");
      const sent = await startTurn(bot.id, "Open the cloud desktop");
      const started = Date.now();
      expect(await screenshot(sent)).toEqual({ isError: true, content: [{ type: "text", text: STILL_STARTING }] });
      expect(creates()).toBe(1);
      const [row] = await until(() => failedRows(bot.id), found => found.length > 0, START_BUDGET_MS + 15_000);
      expect(Date.now() - started).toBeGreaterThanOrEqual(START_BUDGET_MS - CALL_WAIT_MS - 1_000);
      expect(row.tool.name).toBe("error: Stuck starter's cloud desktop didn't start. Try again.");
      expect(row.tool.place).toEqual({ state: "cc-no-start", params: { bot: "Stuck starter" }, source: "works-on" });
      await until(() => task(bot.id), current => current?.busy === false, 20_000);
      expect(await failedRows(bot.id)).toHaveLength(1);
      await api("DELETE", `/api/bots/${bot.id}`);
    } finally {
      ecs.reset();
    }
  }, 60_000);

  it("a start that fails while a call waits on it answers that call with the reason, not a refusal for an ended turn", async () => {
    ecs.failAction("RunInstances", { status: 422, code: "InvalidImage", message: "the sandbox image is unavailable" });
    try {
      const bot = await cloudBot("Refused starter");
      const sent = await startTurn(bot.id, "Open the cloud desktop");
      const answer = await screenshot(sent);
      expect(answer.isError).toBe(true);
      expect(answer.content[0]?.text).toMatch(/^The cloud computer could not be started: .*云端电脑暂时打不开.*\. This call was not performed\./);
      const [row] = await until(() => failedRows(bot.id), found => found.length > 0);
      expect(row.tool.place).toMatchObject({ params: { bot: "Refused starter" } });
      await until(() => task(bot.id), current => current?.busy === false, 20_000);
      await api("DELETE", `/api/bots/${bot.id}`);
    } finally {
      ecs.failAction("RunInstances", null);
    }
  }, 45_000);
});
