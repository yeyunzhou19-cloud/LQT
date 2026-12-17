// Taking control of a cloud computer while the panel's picture of it is still on its way. The Aliyun ECS stub
// gates RunCommand so each case holds a real screen-capture RPC in flight while take-control and join run.
import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { createAliyunEcsStub, createLingqituAccountStub, type EcsGate } from "./testing/aliyun-ecs-stub.ts";
import { freePortBlock } from "./testing/ports.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FAKE_CLAUDE = join(ROOT, "server/testing/fake-claude-cli.ts");
const ACCOUNT_TOKEN = "4".repeat(64);
const FRAME = Buffer.from("/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==", "base64");

describe("taking control never waits for the screen preview", () => {
  let home = "";
  let base = "";
  let child: ChildProcess | null = null;
  let output = "";
  let ecs: Awaited<ReturnType<typeof createAliyunEcsStub>>;
  let account: Awaited<ReturnType<typeof createLingqituAccountStub>>;
  let captureGate: EcsGate | undefined;
  const shots = () => ecs.callsTo("RunCommand")
    .filter(({ params }) => Buffer.from(params.CommandContent, "base64").toString("utf8").includes("ogb-panel"))
    .map(({ params }) => params["InstanceId.1"]);
  const releaseShots = () => { captureGate?.release(); captureGate = undefined; };

  const api = async (method: string, path: string, body?: unknown, signal?: AbortSignal) => {
    const response = await fetch(base + path, {
      method, signal, headers: { "content-type": "application/json" },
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
      if (Date.now() >= end) throw new Error(`Fixture wait expired: ${JSON.stringify(value)}\n${output.slice(-3000)}`);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }
  const hold = () => {
    captureGate = ecs.gateAction("RunCommand");
    return captureGate;
  };
  const newBot = async (name: string, patch: Record<string, unknown>) => {
    const { bot } = await apiOk("POST", "/api/bots", { name });
    await apiOk("PATCH", `/api/bots/${bot.id}`, { browser: false, modelSelection: { instanceId: "engine", model: "claude-sonnet-5" }, ...patch });
    return bot as { id: string; name: string; threadId: string };
  };

  beforeAll(async () => {
    ecs = await createAliyunEcsStub({ frameBase64: FRAME.toString("base64") });
    account = await createLingqituAccountStub({ token: ACCOUNT_TOKEN, turns: 4 });

    home = mkdtempSync(join(tmpdir(), "lingqitu-take-control-"));
    const data = join(home, "data");
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, "config.json"), JSON.stringify({ instances: { engine: { driver: "claudeAgent", config: { cli: FAKE_CLAUDE } } } }));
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
        ...account.env(),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", chunk => { output += chunk; });
    child.stderr?.on("data", chunk => { output += chunk; });
    await until(async () => {
      if (child!.exitCode !== null) throw new Error(`the server exited:\n${output}`);
      try { return (await fetch(`${base}/api/health`)).ok; } catch { return false; }
    }, Boolean, 30_000);
    await apiOk("PUT", "/api/lingqitu/session", { token: ACCOUNT_TOKEN });
  }, 60_000);

  beforeEach(() => {
    releaseShots();
    ecs.reset();
    account.turns = 4;
  });

  afterEach(releaseShots);

  afterAll(async () => {
    releaseShots();
    if (child) await waitForExit(child, { signal: "SIGTERM" });
    await account?.close();
    await ecs?.close();
    if (home) await removeTempDir(home);
  });

  it("a bot's cloud computer: take control and its desktop link go through; changing the computer still waits", async () => {
    const bot = await newBot("Pip", { computer: "cloud" });
    await apiOk("POST", `/api/bots/${bot.id}/computer/provision`, {});
    hold();
    const preview = `/api/bots/${bot.id}/computer/screenshot?threadId=${bot.threadId}`;
    let previewSettled = false;
    const first = api("POST", preview, {}).then(response => { previewSettled = true; return response; });
    await until(() => shots().length, count => count === 1);
    const second = api("POST", preview, {});

    const took = await api("POST", `/api/bots/${bot.id}/computer/control`, { action: "take" }, AbortSignal.timeout(5_000));
    expect(took.status, `take control waited on the preview: ${JSON.stringify(took.body)}`).toBe(200);
    expect(took.body.held).toBe(true);
    const joined = await api("POST", `/api/bots/${bot.id}/computer/join?threadId=${bot.threadId}`, {}, AbortSignal.timeout(5_000));
    expect(joined.status, `the desktop link waited on the preview: ${JSON.stringify(joined.body)}`).toBe(200);
    expect(joined.body.joinUrl).toMatch(/^https:\/\/203\.0\.113\.10:\d+\/$/);
    const slept = await api("POST", `/api/bots/${bot.id}/computer/sleep`, {});
    expect(slept.status, "putting it to sleep must still wait for the capture").toBe(409);

    expect(previewSettled).toBe(false);
    expect(ecs.callsTo("StopInstance")).toEqual([]);
    releaseShots();
    expect((await first).body.png).toBe(FRAME.toString("base64"));
    expect((await second).body.png).toBe(FRAME.toString("base64"));
    expect(shots(), "two panels watching share one capture").toHaveLength(1);
    expect((await apiOk("POST", `/api/bots/${bot.id}/computer/control`, { action: "release" })).held).toBe(false);
  }, 60_000);

  it("a team's shared computer: the same, from the bot and from the Team map", async () => {
    const requestId = randomUUID();
    await apiOk("POST", "/api/team-computers", { requestId, name: "Ops desktop", acknowledgeCost: true });
    const box = [...ecs.instances.values()][0]!.InstanceId;
    expect(ecs.instances.size).toBe(1);
    expect(ecs.callsTo("RunInstances")).toHaveLength(1);
    const ada = await newBot("Ada", { section: "Ops" });
    await apiOk("PATCH", `/api/team-computers/${requestId}`, { section: "Ops", acknowledgeSharedAccess: true });
    ecs.calls.length = 0;
    hold();
    let previewSettled = false;
    const first = api("POST", `/api/bots/${ada.id}/computer/screenshot?threadId=${ada.threadId}`, {}).then(response => { previewSettled = true; return response; });
    await until(() => shots().length, count => count === 1);
    expect(shots()).toEqual([box]);

    const took = await api("POST", `/api/bots/${ada.id}/computer/control`, { action: "take" }, AbortSignal.timeout(5_000));
    expect(took.status, `take control waited on the preview: ${JSON.stringify(took.body)}`).toBe(200);
    const joined = await api("POST", `/api/bots/${ada.id}/computer/join?threadId=${ada.threadId}`, {}, AbortSignal.timeout(5_000));
    expect(joined.status, `the desktop link waited on the preview: ${JSON.stringify(joined.body)}`).toBe(200);
    expect((await apiOk("POST", `/api/bots/${ada.id}/computer/control`, { action: "release" })).held).toBe(false);
    const lease = randomUUID();
    const map = await api("POST", `/api/team-computers/${requestId}/control`, { action: "take", controlLeaseId: lease }, AbortSignal.timeout(5_000));
    expect(map.status, `the Team map's take waited on the preview: ${JSON.stringify(map.body)}`).toBe(200);
    expect(map.body.owned).toBe(true);
    const mapJoined = await api("POST", `/api/team-computers/${requestId}/join`, {}, AbortSignal.timeout(5_000));
    expect(mapJoined.status, `the Team map's desktop link waited on the preview: ${JSON.stringify(mapJoined.body)}`).toBe(200);
    expect(mapJoined.body.joinUrl).toMatch(/^https:\/\/203\.0\.113\.10:\d+\/$/);
    await apiOk("POST", `/api/team-computers/${requestId}/control`, { action: "release", controlLeaseId: lease });
    const botSleep = await api("POST", `/api/bots/${ada.id}/computer/sleep`, {});
    expect(botSleep.status, "the bot's sleep must wait for the pending capture").toBe(409);
    const mapSleep = await api("POST", `/api/team-computers/${requestId}/sleep`, {});
    expect(mapSleep.status, "the Team map's sleep must wait for the pending capture").toBe(409);

    expect(previewSettled).toBe(false);
    expect(ecs.callsTo("StopInstance")).toEqual([]);
    releaseShots();
    expect((await first).status).toBe(200);
  }, 60_000);
});
