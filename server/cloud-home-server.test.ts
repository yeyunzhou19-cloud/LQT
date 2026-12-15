// The full server as a Cloud home over its real HTTP boundary, still sent the LINGQITU_HOSTED_* settings an Admin from before
// Cloud Pro dropped included AI. Disposable home; no network; a synthetic Claude CLI.
import { randomBytes } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { CLOUD_IGNORED_KEYS, cloudHomePlaceRefusal, cloudPairingSignature, cloudRequestSignature } from "./cloud-home.ts";
import { instanceNameFor } from "../commercial/aliyun-computer.mjs";
import { cloudHomePrompt } from "./system-prompt.ts";
import { createAliyunEcsStub, createLingqituAccountStub } from "./testing/aliyun-ecs-stub.ts";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { freePortBlock } from "./testing/ports.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const HOST = "lingqitu-t-0123456789ab.fly.dev";
const secret = randomBytes(32).toString("base64url");
const token = `lingqitu_cloudai_${randomBytes(32).toString("base64url")}`;
const gateway = {
  LINGQITU_HOSTED_MODEL_URL: "https://cloud.example.test/api/cloud/gateway/g0123456789abcdef0123456789abcd",
  LINGQITU_HOSTED_MODEL_TOKEN: token,
  LINGQITU_HOSTED_MODELS: JSON.stringify({ anthropic: [], openai: ["gpt-fixture"], openrouter: ["anthropic/claude-fixture"] }),
};
// Cloud Pro's included voice and decisions.
const included = {
  LINGQITU_CLOUD_VOICE_URL: "https://cloud.example.test/api/cloud/services/voice/v1",
  LINGQITU_CLOUD_VOICE_TOKEN: `lingqitu_voice_${randomBytes(24).toString("base64url")}`,
  LINGQITU_TTS_DEFAULT_VOICE: "preset0voice0id",
  LINGQITU_CLOUD_DECIDER_URL: "https://cloud.example.test/api/cloud/services/decider",
  LINGQITU_CLOUD_DECIDER_TOKEN: `lingqitu_decide_${randomBytes(32).toString("base64url")}`,
};
const ecsSecret = randomBytes(24).toString("hex");
const accountToken = "a".repeat(64);
const includedTokens = [ecsSecret, included.LINGQITU_CLOUD_VOICE_TOKEN, included.LINGQITU_CLOUD_DECIDER_TOKEN];
let home: string;
let base: string;
let child: ChildProcess;
let ecs: Awaited<ReturnType<typeof createAliyunEcsStub>>;
let account: Awaited<ReturnType<typeof createLingqituAccountStub>>;
let log = "";

let ownerToken = "";

/** A request through the edge. Without `remote`, it comes from one of the
 * owner's own devices (paired with the Admin's signed request): on a Cloud
 * home a bare local request is only a service, never the owner. */
async function api(method: string, path: string, options: { body?: unknown; remote?: boolean; headers?: Record<string, string> } = {}) {
  const asOwner = !options.remote && ownerToken !== "";
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      // What the Caddy edge adds to every request it forwards: never the owner.
      ...(options.remote || asOwner ? { host: HOST, "x-forwarded-for": "203.0.113.9", "x-forwarded-proto": "https" } : {}),
      ...(asOwner ? { authorization: `Bearer ${ownerToken}` } : {}),
      ...(options.body === undefined ? {} : { "content-type": "application/json" }),
      ...options.headers,
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  return { status: response.status, headers: response.headers, body: await response.json().catch(() => null) as any };
}

beforeAll(async () => {
  ecs = await createAliyunEcsStub({ accessKeySecret: ecsSecret });
  account = await createLingqituAccountStub({ token: accountToken, accountId: "cloud-home-fixture", turns: 4 });
  home = mkdtempSync(join(tmpdir(), "lingqitu-cloud-home-server-"));
  const dataDir = join(home, ".lingqitu");
  mkdirSync(dataDir, { recursive: true });
  // A signed-in Claude Code whose turns record the environment they were given.
  // While the hang marker exists, a new turn records itself elsewhere and
  // stays running, so its tool token stays live.
  const cli = join(home, "fixture-claude.mjs");
  // While the failure marker exists, a turn fails the way it says.
  writeFileSync(cli, `#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
if (process.argv[2] === "auth") {
  console.log(JSON.stringify({ loggedIn: true, email: "person@example.test" }));
  process.exit(0);
}
const hang = existsSync(${JSON.stringify(join(home, "hang"))});
if (hang) process.env.FAKE_CLAUDE_MODE = "hang";
const failure = ${JSON.stringify(join(home, "fail.json"))};
if (!hang && existsSync(failure)) Object.assign(process.env, JSON.parse(readFileSync(failure, "utf8")));
if (process.argv[2] !== "--version") process.env.FAKE_CLAUDE_DUMP = ${JSON.stringify(join(home, "spawn"))} + (hang ? "-hang.json" : ".json");
await import(${JSON.stringify(pathToFileURL(join(SERVER_DIR, "testing", "fake-claude-cli.ts")).href)});
`, { mode: 0o755 });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({
    instances: {
      // Pin the fleet's other defaults so this never probes an installed CLI.
      ...Object.fromEntries(["codex", "cursor", "githubCopilot", "openaiCompat", "qwen", "hermes", "pi"].map((id) => [id, { driver: "not-a-real-driver" }])),
      claude: { driver: "claudeAgent", displayName: "Claude", config: { cli } },
    },
  }));
  // Moved here from a Windows PC by a release that left the PC's data folder in memory.
  mkdirSync(join(dataDir, ".backups"));
  writeFileSync(join(dataDir, ".backups", "last-restore.json"), JSON.stringify({ restored: true, id: "7c9e6679-7425-40de-944b-e07fc1f90ae7" }));
  mkdirSync(join(dataDir, "workspaces", "moved"), { recursive: true });
  writeFileSync(join(dataDir, "workspaces", "moved", "MEMORY.md"), "The register is C:\\Users\\Ada\\.lingqitu\\files\\register.xlsx.\n");
  // The web UI's pages (a stand-in for the built app).
  mkdirSync(join(home, "web"));
  writeFileSync(join(home, "web", "index.html"), "<!doctype html><title>lingqitu</title>");
  const port = await freePortBlock([0, 1]);
  base = `http://127.0.0.1:${port}`;
  const allowed = JSON.stringify([ecs.url, account.url]);
  const offlinePrelude = `data:text/javascript,${encodeURIComponent(`
    const fetchImpl = globalThis.fetch;
    const allowed = ${allowed};
    globalThis.fetch = async (input, init) => {
      const origin = new URL(input instanceof Request ? input.url : input).origin;
      return allowed.includes(origin) ? fetchImpl(input, { ...init, redirect: "error" }) : new Response("offline fixture", { status: 503 });
    };
  `)}`;
  child = spawn(process.execPath, ["--import", offlinePrelude, join(SERVER_DIR, "index.ts")], {
    cwd: join(SERVER_DIR, ".."),
    env: {
      PATH: process.env.PATH,
      ...(process.env.PATHEXT ? { PATHEXT: process.env.PATHEXT } : {}),
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      HOME: home, USERPROFILE: home, LINGQITU_DATA_DIR: dataDir, LINGQITU_PORT: String(port), LINGQITU_WEBHOOK_PORT: String(port + 1), LINGQITU_STATIC_DIR: join(home, "web"),
      LINGQITU_CLOUD_ROLE: "home", LINGQITU_CLOUD_MACHINE_ID: "3f9c2a4e-8b1d-4c6e-9a7f-2d5e8c1b0a93", LINGQITU_CLOUD_ADMIN_URL: "https://cloud.example.test",
      LINGQITU_CLOUD_BOOTSTRAP_SECRET: secret, LINGQITU_PUBLIC_URL: `https://${HOST}`,
      ...gateway,
      ...included,
      ...ecs.env(),
      LINGQITU_PAY_ORIGIN: account.url,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk) => { log += chunk; });
  child.stderr?.on("data", (chunk) => { log += chunk; });
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`the Cloud home exited:\n${log}`);
    try { if ((await api("GET", "/api/health")).body?.pid === child.pid) break; } catch {}
    if (Date.now() > deadline) throw new Error(`the Cloud home did not start:\n${log}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  ownerToken = await ownerPairing();
  // Chief first makes the seeded bot its team's Chief, which answers a teammate's failed run with a Problems to look at turn
  // of its own on the same Claude: a second failed turn in the health read. Stepped down, each test's turns are its own.
  const seeded = ((await api("GET", "/api/bots?messages=0")).body.bots as any[]).find((bot) => bot.chiefOfStaff);
  expect((await api("PATCH", `/api/bots/${seeded.id}`, { body: { chiefOfStaff: false } })).status).toBe(200);
}, 30_000);

async function ownerPairing(): Promise<string> {
  const body = JSON.stringify({ label: "lingqitu app (Cloud)", ttlSeconds: 300 });
  const timestamp = String(Math.floor(Date.now() / 1000)), nonce = randomBytes(16).toString("base64url");
  const granted = await api("POST", "/api/cloud/pairing", { remote: true, headers: {
    "content-type": "application/json", "x-lingqitu-cloud-timestamp": timestamp, "x-lingqitu-cloud-nonce": nonce,
    "x-lingqitu-cloud-signature": `v1=${cloudPairingSignature(secret, timestamp, nonce, body)}`,
  }, body: JSON.parse(body) });
  return (await api("POST", "/api/auth/pair", { remote: true, body: { code: granted.body.code } })).body.token as string;
}

afterAll(async () => {
  if (child) await waitForExit(child, { signal: "SIGTERM" });
  await Promise.all([ecs?.close(), account?.close()]);
  if (home) await removeTempDir(home);
});

it("boots with a gateway's settings, says once that it ignores them, and never logs them", () => {
  expect(log.match(/cloud home: ignoring LINGQITU_HOSTED_MODEL_URL, LINGQITU_HOSTED_MODEL_TOKEN, LINGQITU_HOSTED_MODELS: Cloud Pro includes no AI/g)).toHaveLength(1);
  expect(log).not.toContain(token);
  expect(log).not.toContain(secret);
  for (const includedToken of includedTokens) expect(log).not.toContain(includedToken);
});

// Cloud homes are Linux; on Windows the data folder is itself a drive path.
it.skipIf(process.platform === "win32")("rewrites the data folder of the computer it was moved from before anything reads it", () => {
  const dataDir = join(home, ".lingqitu");
  expect(readFileSync(join(dataDir, "workspaces", "moved", "MEMORY.md"), "utf8")).toBe(`The register is ${dataDir}/files/register.xlsx.\n`);
  expect(JSON.parse(readFileSync(join(dataDir, ".backups", "last-restore.json"), "utf8")).pathsRewritten).toBe(true);
});

it("reports the account ECS provider and included voice and decisions without exposing credentials", async () => {
  const status = await api("GET", "/api/config");
  expect(status.status).toBe(200);
  expect(status.body.box).toEqual({ configured: true });
  expect(ecs.calls.every((call) => call.action === "DescribeInstances")).toBe(true);
  const legacy = await api("PUT", "/api/config", { body: { box: { token: "legacy-fixture" } } });
  expect(legacy).toMatchObject({ status: 403, body: { code: "account_computer_managed" } });
  expect(status.body.tts).toMatchObject({ configured: true, ready: true, provider: "elevenlabs", voice: "preset0voice0id", included: true });
  expect(status.body.decider).toEqual({ provider: "jev", configured: true, included: true, enabled: true, jobs: { roomRouting: true } });
  const saved = readFileSync(join(home, ".lingqitu", "config.json"), "utf8");
  for (const includedToken of includedTokens) {
    expect(JSON.stringify(status.body)).not.toContain(includedToken);
    expect(saved).not.toContain(includedToken);
  }
});

it("starts and wakes one ECS instance for the signed-in account through the cloud computer route", async () => {
  const bot = (await api("POST", "/api/bots", { body: { name: "Account computer fixture" } })).body.bot;
  const path = `/api/bots/${bot.id}/computer`;
  try {
    expect((await api("PATCH", `/api/bots/${bot.id}`, { body: { computer: "cloud" } })).status).toBe(200);
    expect((await api("PUT", "/api/lingqitu/session", { body: { token: accountToken } })).status).toBe(200);
    const teamComputers = (await api("GET", "/api/team-computers")).body.computers.length;
    const foreign = instanceNameFor("a-different-account");
    ecs.instances.set(foreign, {
      InstanceId: "i-other", InstanceName: foreign, Status: "Running", PublicIpAddress: { IpAddress: ["203.0.113.11"] },
    });
    const none = await api("GET", "/api/computers/usage");
    expect(none).toMatchObject({ status: 200, body: { cloudComputers: 0, teamComputers } });
    expect(none.headers.get("cache-control")).toBe("private, no-store");
    account.turns = 0;
    expect((await api("POST", `${path}/provision`, { body: {} })).status).not.toBe(200);
    expect(ecs.callsTo("RunInstances")).toHaveLength(0);
    account.turns = 4;

    const created = await api("POST", `${path}/provision`, { body: {} });
    expect(created).toMatchObject({ status: 200, body: { boxId: "i-stub-1", state: "idle" } });
    expect(ecs.callsTo("RunInstances")).toHaveLength(1);
    const counted = await api("GET", "/api/computers/usage");
    expect(counted).toMatchObject({ status: 200, body: { cloudComputers: 1, teamComputers } });
    expect(counted.headers.get("cache-control")).toBe("private, no-store");
    expect(ecs.callsTo("DescribeInstances").some(({ params }) => params.InstanceName === foreign)).toBe(false);
    expect((await api("POST", `${path}/sleep`, { body: {} })).status).toBe(200);
    expect(ecs.callsTo("StopInstance")).toHaveLength(1);
    const woken = await api("POST", `${path}/provision`, { body: {} });
    expect(woken).toMatchObject({ status: 200, body: { boxId: created.body.boxId, state: "idle" } });
    expect(ecs.callsTo("StartInstance")).toHaveLength(1);
    expect(ecs.callsTo("RunInstances")).toHaveLength(1);
  } finally {
    await api("DELETE", `/api/bots/${bot.id}`);
    await api("DELETE", "/api/lingqitu/session");
    ecs.reset();
  }
});

it("blocks account ECS lifecycle changes while a direct turn owns the bot", async () => {
  const { bot } = (await api("POST", "/api/bots", { body: {
    name: "Active computer fixture",
    modelSelection: { instanceId: "claude", model: "claude-sonnet-5" },
    requireAvailableModel: true,
    computer: "off",
  } })).body;
  const botPath = `/api/bots/${bot.id}`;
  const computer = `${botPath}/computer`;
  const dump = join(home, "spawn-hang.json");
  const hang = join(home, "hang");
  let threadId = bot.threadId;
  try {
    expect((await api("PUT", "/api/lingqitu/session", { body: { token: accountToken } })).status).toBe(200);
    expect((await api("PATCH", botPath, { body: { computer: "off" } })).status).toBe(200);
    rmSync(dump, { force: true });
    writeFileSync(hang, "");
    const sent = await api("POST", `${botPath}/messages`, { body: { text: "Hold the direct turn", threadId } });
    expect(sent.status).toBe(202);
    threadId = sent.body.threadId ?? threadId;
    await expect.poll(() => existsSync(dump), { timeout: 15_000 }).toBe(true);
    expect((await api("PATCH", botPath, { body: { computer: "cloud" } })).status).toBe(200);

    const name = instanceNameFor("cloud-home-fixture");
    const instance = {
      InstanceId: "i-active", InstanceName: name, Status: "Running" as const, PublicIpAddress: { IpAddress: ["203.0.113.10"] },
    };
    ecs.instances.set(name, instance);
    const before = ecs.calls.length;
    for (const action of ["provision", "sleep"]) {
      const blocked = await api("POST", `${computer}/${action}`, { body: {} });
      expect(blocked.status, action).toBe(409);
      expect(blocked.body.error, action).toMatch(/active turn.*interrupt/i);
    }
    expect(ecs.calls.slice(before)).toEqual([]);

    expect(await api("POST", `${computer}/join`, { body: {} })).toMatchObject({
      status: 200, body: { state: "idle", joinUrl: "https://203.0.113.10:6901/" },
    });
    ecs.instances.set(name, { ...instance, Status: "Stopped" });
    const sleepingJoin = await api("POST", `${computer}/join`, { body: {} });
    expect(sleepingJoin.status).toBe(409);
    expect(sleepingJoin.body.error).toMatch(/sleeping or starting.*interrupt/i);
    expect(ecs.calls.slice(before).map(({ action }) => action)).toEqual(["DescribeInstances", "DescribeInstances"]);

    expect((await api("POST", `${botPath}/interrupt`, { body: { threadId } })).status).toBe(200);
    await expect.poll(async () => {
      const { bots } = (await api("GET", "/api/bots?messages=0")).body;
      return bots.find((entry: { id: string }) => entry.id === bot.id)?.busy;
    }, { timeout: 15_000 }).toBe(false);
  } finally {
    rmSync(hang, { force: true });
    rmSync(dump, { force: true });
    await api("POST", `${botPath}/interrupt`, { body: { threadId } });
    await api("DELETE", botPath);
    await api("DELETE", "/api/lingqitu/session");
    ecs.reset();
  }
});

it("blocks account ECS lifecycle changes while a room turn owns the bot", async () => {
  const { bot } = (await api("POST", "/api/bots", { body: {
    name: "Room computer fixture",
    modelSelection: { instanceId: "claude", model: "claude-sonnet-5" },
    requireAvailableModel: true,
  } })).body;
  const botPath = `/api/bots/${bot.id}`;
  const dump = join(home, "spawn-hang.json");
  const hang = join(home, "hang");
  let roomPath: string | undefined;
  try {
    expect((await api("PUT", "/api/lingqitu/session", { body: { token: accountToken } })).status).toBe(200);
    expect((await api("PATCH", botPath, { body: { computer: "off" } })).status).toBe(200);
    const created = await api("POST", "/api/groups", { body: { name: "ECS lifecycle race", memberIds: [bot.id] } });
    expect(created.status).toBe(201);
    const roomId = created.body.group.id;
    roomPath = `/api/groups/${roomId}`;
    expect((await api("PATCH", `${roomPath}/setup`, { body: { action: "skip" } })).status).toBe(200);

    rmSync(dump, { force: true });
    writeFileSync(hang, "");
    expect((await api("POST", `${roomPath}/messages`, { body: { text: "Hold the room turn" } })).status).toBe(202);
    const state = async () => {
      const { bots, groups } = (await api("GET", "/api/bots?messages=0")).body;
      return {
        busy: bots.find((entry: { id: string }) => entry.id === bot.id)?.busy,
        roomOwner: groups.find((entry: { id: string }) => entry.id === roomId)?.busyBotId,
      };
    };
    await expect.poll(() => existsSync(dump), { timeout: 15_000 }).toBe(true);
    await expect.poll(async () => (await state()).roomOwner).toBe(bot.id);
    expect((await api("PATCH", botPath, { body: { computer: "cloud" } })).status).toBe(200);

    const before = ecs.calls.length;
    for (const action of ["provision", "sleep"]) {
      const blocked = await api("POST", `${botPath}/computer/${action}`, { body: {} });
      expect(blocked.status, action).toBe(409);
      expect(blocked.body.error, action).toMatch(/active turn.*interrupt/i);
    }
    expect(ecs.calls.slice(before)).toEqual([]);
    expect((await api("POST", `${roomPath}/interrupt`, { body: {} })).status).toBe(200);
    await expect.poll(state, { timeout: 15_000 }).toEqual({ busy: false, roomOwner: null });
  } finally {
    rmSync(hang, { force: true });
    rmSync(dump, { force: true });
    if (roomPath) {
      await api("POST", `${roomPath}/interrupt`, { body: {} });
      await api("DELETE", roomPath);
    }
    await api("DELETE", botPath);
    await api("DELETE", "/api/lingqitu/session");
    ecs.reset();
  }
});

it("pairs the app on a signed request and tells it its first run is the engine sign-in; no gateway models are served", async () => {
  const body = JSON.stringify({ label: "lingqitu app (Cloud)", ttlSeconds: 300 });
  const timestamp = String(Math.floor(Date.now() / 1000)), nonce = randomBytes(16).toString("base64url");
  const granted = await api("POST", "/api/cloud/pairing", { remote: true, headers: {
    "content-type": "application/json", "x-lingqitu-cloud-timestamp": timestamp, "x-lingqitu-cloud-nonce": nonce,
    "x-lingqitu-cloud-signature": `v1=${cloudPairingSignature(secret, timestamp, nonce, body)}`,
  }, body: JSON.parse(body) });
  expect(granted.status, JSON.stringify(granted.body)).toBe(200);
  const paired = await api("POST", "/api/auth/pair", { remote: true, body: { code: granted.body.code } });
  expect(paired.status, JSON.stringify(paired.body)).toBe(200);
  const auth = { authorization: `Bearer ${paired.body.token}` };
  const session = await api("GET", "/api/auth/session", { remote: true, headers: auth });
  expect(session.body).toMatchObject({ kind: "session", scopes: ["admin", "client"], cloudHome: true });
  expect(session.body).not.toHaveProperty("hosted");
  expect((await api("GET", "/api/config", { remote: true, headers: auth })).body.onboarding).not.toHaveProperty("firstTurnAt");
  const { instances } = (await api("GET", "/api/instances", { remote: true, headers: auth })).body;
  expect(instances.map((instance: any) => instance.instanceId)).toContain("claude");
  expect(instances.filter((instance: any) => instance.instanceId.startsWith("included.") || "included" in instance || instance.readOnly)).toEqual([]);
  expect(JSON.stringify(instances)).not.toContain("cloud.example.test");
});

async function mintBrowserSignIn(owner = "ada@example.test"): Promise<string> {
  const body = JSON.stringify({ label: "Web browser (Cloud page)", ttlSeconds: 120, purpose: "browser", owner });
  const timestamp = String(Math.floor(Date.now() / 1000)), nonce = randomBytes(16).toString("base64url");
  const granted = await api("POST", "/api/cloud/pairing", { remote: true, headers: {
    "content-type": "application/json", "x-lingqitu-cloud-timestamp": timestamp, "x-lingqitu-cloud-nonce": nonce,
    "x-lingqitu-cloud-signature": `v1=${cloudPairingSignature(secret, timestamp, nonce, body)}`,
  }, body: JSON.parse(body) });
  expect(granted.status, JSON.stringify(granted.body)).toBe(200);
  expect(granted.body).toMatchObject({ purpose: "browser", credential: expect.stringMatching(/^lingqitu_pair_/) });
  expect(granted.body).not.toHaveProperty("code");
  return granted.body.credential as string;
}
const browserRequest = (body: Record<string, unknown>, cookie?: string) => fetch(`${base}/api/auth/pair`, { method: "POST", headers: {
  host: HOST, "x-forwarded-for": "203.0.113.9", "x-forwarded-proto": "https", "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });

it("signs a browser in from the Cloud page's \"Use in your browser\" into an owner's session, once, and never logs it", async () => {
  const credential = await mintBrowserSignIn();
  expect((await api("POST", "/api/auth/pair", { remote: true, body: { code: credential } })).status).toBe(401);
  expect((await api("POST", "/api/pair", { remote: true, body: { credential } })).status).toBe(401);
  expect((await api("POST", "/api/auth/pair", { remote: true, body: { code: credential, browser: true } })).status).toBe(400);
  for (let i = 0; i < 2; i++) {
    const preview = await browserRequest({ code: credential, browser: true, preview: true });
    expect(preview.status).toBe(200);
    expect(await preview.json()).toEqual({ owner: "ada@example.test", expiresAt: expect.any(Number) });
    expect(preview.headers.get("set-cookie")).toBeNull();
  }
  const signIn = () => browserRequest({ code: credential, label: "Safari on iPad", cookie: true, browser: true, attemptId: randomBytes(12).toString("base64url") });
  const signedIn = await signIn();
  expect(signedIn.status).toBe(200);
  expect(await signedIn.json()).not.toHaveProperty("token");
  const cookie = signedIn.headers.get("set-cookie") ?? "";
  expect(cookie).toMatch(/HttpOnly/);
  expect(cookie).toMatch(/Secure/);
  expect(cookie).toMatch(/SameSite=Lax/);
  const session = await api("GET", "/api/auth/session", { remote: true, headers: { cookie: cookie.split(";")[0] } });
  expect(session.body).toMatchObject({ kind: "session", label: "Safari on iPad", scopes: ["admin", "client"], cloudHome: true, owner: "ada@example.test" });
  const token = cookie.split(";")[0].split("=").slice(1).join("=");
  expect((await api("GET", "/api/auth/session", { remote: true, headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
  const change = (headers: Record<string, string>) => api("POST", "/api/auth/stream-ticket", { remote: true, headers: { cookie: cookie.split(";")[0], ...headers } });
  expect((await change({})).status).toBe(403);
  expect((await change({ "sec-fetch-site": "cross-site" })).status).toBe(403);
  // (fetch sends its own Host here, so this Cloud's origin is the proxied scheme plus the fixture's address)
  expect((await change({ origin: base.replace("http:", "https:") })).status).toBe(200);
  expect((await change({ origin: `https://evil.example`, "sec-fetch-site": "same-origin" })).status).toBe(403);
  expect((await change({ "sec-fetch-site": "same-origin" })).status).toBe(200);
  expect((await signIn()).status).toBe(401);
  expect((await browserRequest({ code: credential, browser: true, preview: true })).status).toBe(401);
  expect(log).not.toContain(credential);
});

it("replaces a browser's own session when it signs in again, and a lost answer leaves a named session that can be revoked", async () => {
  const cookieOf = (response: Response) => (response.headers.get("set-cookie") ?? "").split(";")[0];
  const first = await browserRequest({ code: await mintBrowserSignIn(), label: "Chrome on Mac", cookie: true, browser: true, attemptId: randomBytes(12).toString("base64url") });
  expect(first.status).toBe(200);
  const firstCookie = cookieOf(first), firstId = ((await first.json()) as any).session.id as string;
  const second = await browserRequest({ code: await mintBrowserSignIn(), label: "Chrome on Mac", cookie: true, browser: true, attemptId: randomBytes(12).toString("base64url") }, firstCookie);
  expect(second.status).toBe(200);
  const secondCookie = cookieOf(second), secondId = ((await second.json()) as any).session.id as string;
  expect((await api("GET", "/api/auth/session", { remote: true, headers: { cookie: firstCookie } })).status).toBe(401);
  const listed = await api("GET", "/api/auth/sessions", { remote: true, headers: { cookie: secondCookie } });
  expect(listed.body.sessions.map((s: any) => s.id)).toContain(secondId);
  expect(listed.body.sessions.map((s: any) => s.id)).not.toContain(firstId);
  const lost = await browserRequest({ code: await mintBrowserSignIn(), label: "Firefox on Chromebook", cookie: true, browser: true, attemptId: randomBytes(12).toString("base64url") });
  const lostId = ((await lost.json()) as any).session.id as string;
  const orphan = (await api("GET", "/api/auth/sessions", { remote: true, headers: { cookie: secondCookie } })).body.sessions.find((s: any) => s.id === lostId);
  expect(orphan).toMatchObject({ label: "Firefox on Chromebook", scopes: ["admin", "client"], owner: "ada@example.test" });
  const revoke = await fetch(`${base}/api/auth/sessions/${lostId}`, { method: "DELETE", headers: { host: HOST, "x-forwarded-for": "203.0.113.9", "x-forwarded-proto": "https",
    "sec-fetch-site": "same-origin", cookie: secondCookie } });
  expect(revoke.status).toBe(200);
  expect((await api("GET", "/api/auth/session", { remote: true, headers: { cookie: cookieOf(lost) } })).status).toBe(401);
});

it("serves its pages to no frame and with no Referer", async () => {
  for (const path of ["/pair", "/", "/settings"]) {
    const page = await fetch(`${base}${path}`, { headers: { host: HOST, "x-forwarded-for": "203.0.113.9", "x-forwarded-proto": "https" } });
    expect(page.status, path).toBe(200);
    expect(page.headers.get("content-type"), path).toBe("text/html");
    expect(page.headers.get("content-security-policy"), path).toBe("frame-ancestors 'none'");
    expect(page.headers.get("x-frame-options"), path).toBe("DENY");
    expect(page.headers.get("referrer-policy"), path).toBe("no-referrer");
  }
});

it("never hands the included tokens or the signing secret to a CLI it probes", async () => {
  // POST /api/cli-test runs `<cli> --version` with a copy of the server's own env, less every shared-list credential.
  const dump = join(home, "cli-env.json");
  const cli = join(home, "dump-env.mjs");
  writeFileSync(cli, `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(dump)}, JSON.stringify(process.env));
console.log("dump-env 1.0.0");
`, { mode: 0o755 });
  const probe = await api("POST", "/api/cli-test", { body: { cli } });
  expect(probe.body, JSON.stringify(probe.body)).toMatchObject({ ok: true, version: "dump-env 1.0.0" });
  const env = JSON.parse(readFileSync(dump, "utf8"));
  // Proves the dump is the server's environment, not an empty one.
  expect(env.LINGQITU_TTS_DEFAULT_VOICE).toBe(included.LINGQITU_TTS_DEFAULT_VOICE);
  for (const key of ["LINGQITU_CLOUD_BOAT_TOKEN", "LINGQITU_CLOUD_VOICE_TOKEN", "LINGQITU_CLOUD_DECIDER_TOKEN", "LINGQITU_CLOUD_BOOTSTRAP_SECRET"]) expect(env).not.toHaveProperty(key);
  for (const value of [...includedTokens, secret]) expect(JSON.stringify(env)).not.toContain(value);
});

it("does not count a turn that was stopped before it finished", async () => {
  writeFileSync(join(home, "hang"), "");
  const created = await api("POST", "/api/bots", { body: {
    name: "Stopped fixture", modelSelection: { instanceId: "claude", model: "claude-sonnet-5" }, requireAvailableModel: true,
  } });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const botId = created.body.bot.id;
  const dump = join(home, "spawn-hang.json");
  let threadId = created.body.bot.threadId;
  try {
    const sent = await api("POST", `/api/bots/${botId}/messages`, { body: { text: "wait for me", threadId } });
    expect(sent.status).toBe(202);
    threadId = sent.body.threadId ?? threadId;
    await expect.poll(() => existsSync(dump), { timeout: 15_000 }).toBe(true);
  } finally {
    rmSync(join(home, "hang"), { force: true });
    expect((await api("POST", `/api/bots/${botId}/interrupt`, { body: { threadId } })).status).toBe(200);
  }
  const busy = async () => {
    const { bots } = (await api("GET", "/api/bots?messages=10")).body as { bots: Array<{ id: string; busy?: boolean }> };
    return bots.find((bot) => bot.id === botId)?.busy === true;
  };
  await expect.poll(busy, { timeout: 15_000 }).toBe(false);
  expect((await api("GET", "/api/config")).body.onboarding).not.toHaveProperty("firstTurnAt");
  // A later test reads the next hanging turn's own record.
  rmSync(dump, { force: true });
});

it("never hands a gateway's settings or the signing secret to an engine", async () => {
  const created = await api("POST", "/api/bots", { body: {
    name: "Cloud fixture", modelSelection: { instanceId: "claude", model: "claude-sonnet-5" }, requireAvailableModel: true,
  } });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  expect((await api("POST", `/api/bots/${created.body.bot.id}/messages`, { body: { text: "hello" } })).status).toBe(202);
  const dump = join(home, "spawn.json");
  await expect.poll(() => existsSync(dump), { timeout: 15_000 }).toBe(true);
  const { env } = JSON.parse(readFileSync(dump, "utf8"));
  expect(env.HOME).toBe(home);
  for (const key of [...CLOUD_IGNORED_KEYS, "LINGQITU_CLOUD_BOOTSTRAP_SECRET", "LINGQITU_CLOUD_BOAT_TOKEN", "LINGQITU_CLOUD_VOICE_TOKEN", "LINGQITU_CLOUD_DECIDER_TOKEN"]) expect(env).not.toHaveProperty(key);
  expect(JSON.stringify(env)).not.toContain(token);
  expect(JSON.stringify(env)).not.toContain(secret);
  for (const includedToken of includedTokens) expect(JSON.stringify(env)).not.toContain(includedToken);
});

it("records when a bot's turn first finished here, once, in the Cloud's own settings", async () => {
  const first = async () => (await api("GET", "/api/config")).body.onboarding?.firstTurnAt as string | undefined;
  await expect.poll(first, { timeout: 15_000 }).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  const recorded = await first();
  expect(JSON.parse(readFileSync(join(home, ".lingqitu", "config.json"), "utf8")).onboarding.firstTurnAt).toBe(recorded);
  const created = await api("POST", "/api/bots", { body: {
    name: "Second fixture", modelSelection: { instanceId: "claude", model: "claude-sonnet-5" }, requireAvailableModel: true,
  } });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const botId = created.body.bot.id;
  expect((await api("POST", `/api/bots/${botId}/messages`, { body: { text: "hello again" } })).status).toBe(202);
  const replied = async () => {
    const { bots } = (await api("GET", "/api/bots?messages=10")).body as { bots: Array<{ id: string; busy?: boolean; messages: Array<{ role: string; kind: string }> }> };
    const bot = bots.find((entry) => entry.id === botId);
    return Boolean(bot && !bot.busy && bot.messages.some((message) => message.role === "bot" && message.kind === "text"));
  };
  await expect.poll(replied, { timeout: 15_000 }).toBe(true);
  expect(await first()).toBe(recorded);
});

it("offers its bots the browser and cloud computers only, and tells them they cannot see the person's computer", async () => {
  const status = await api("GET", "/api/config");
  expect(status.body).toMatchObject({ cloudHome: true, features: { browser: true } });
  const dump = join(home, "spawn-hang.json");
  rmSync(dump, { force: true });
  writeFileSync(join(home, "hang"), "");
  const created = await api("POST", "/api/bots", { body: {
    name: "Desk fixture", modelSelection: { instanceId: "claude", model: "claude-sonnet-5" }, requireAvailableModel: true,
  } });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const botId = created.body.bot.id;
  let threadId = created.body.bot.threadId;
  try {
    const sent = await api("POST", `/api/bots/${botId}/messages`, { body: { text: "list the files on my desktop", threadId } });
    expect(sent.status).toBe(202);
    threadId = sent.body.threadId ?? threadId;
    await expect.poll(() => existsSync(dump), { timeout: 15_000 }).toBe(true);
    const { systemPrompt, mcpConfig } = JSON.parse(readFileSync(dump, "utf8"));
    expect(systemPrompt).toContain(cloudHomePrompt(true, [], [], true));
    expect(systemPrompt).toContain("check list_shared_computers");
    expect(systemPrompt).toContain("call ask_for_computer");
    expect(systemPrompt).toContain("never do it on their cloud computer or in the built-in browser instead unless they ask you to");
    expect(systemPrompt).not.toMatch(/Local VM is an isolated desktop|user's host|host desktop|select an available Local VM/);
    const agents = mcpConfig.mcpServers.agents;
    expect(agents.env.LINGQITU_CLOUD_HOME).toBe("1");
    const preview = (await api("GET", `/api/bots/${botId}/system-prompt`)).body.sections as Array<{ id: string; text: string }>;
    expect(preview.find((section) => section.id === "cloud-home")?.text).toBe(cloudHomePrompt(true, [], [], true));
    const upstream = agents.env.LINGQITU_GATE_UPSTREAM ? JSON.parse(agents.env.LINGQITU_GATE_UPSTREAM).env : agents.env;
    expect(upstream.LINGQITU_COMMS_TOKEN).toBeTruthy();
    const select = (surface?: string) => fetch(`${base}/api/internal/computer/select`, {
      method: surface === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${upstream.LINGQITU_COMMS_TOKEN}`, ...(surface === undefined ? {} : { "content-type": "application/json" }) },
      ...(surface === undefined ? {} : { body: JSON.stringify({ surface }) }),
    });
    const listing = await select();
    expect(listing.status).toBe(200);
    const listed = await listing.json() as { canSelect: boolean; options: Array<{ surface: string }> };
    expect(listed.canSelect).toBe(true);
    expect(listed.options.map((option) => option.surface)).toEqual(["cloud", "browser"]);
    expect(JSON.stringify(listed)).not.toMatch(/this computer|Local VM|container runtime/i);
    for (const surface of ["local", "vm"] as const) {
      const refused = await select(surface);
      expect(refused.status).toBe(409);
      expect(((await refused.json()) as { error: string }).error).toBe(cloudHomePlaceRefusal(surface));
    }
  } finally {
    rmSync(join(home, "hang"), { force: true });
    rmSync(dump, { force: true });
    expect((await api("POST", `/api/bots/${botId}/interrupt`, { body: { threadId } })).status).toBe(200);
  }
});

it("refuses a bot still set to this computer or a Local VM, saying what is true on a Cloud home", async () => {
  for (const computer of ["local", "vm"] as const) {
    const created = await api("POST", "/api/bots", { body: {
      name: `Earlier ${computer} fixture`, modelSelection: { instanceId: "claude", model: "claude-sonnet-5" }, requireAvailableModel: true,
    } });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const botId = created.body.bot.id;
    expect((await api("PATCH", `/api/bots/${botId}`, { body: { computer } })).status).toBe(200);
    expect((await api("POST", `/api/bots/${botId}/messages`, { body: { text: "list the files on my desktop" } })).status).toBe(202);
    const failure = async () => {
      const { bots } = (await api("GET", "/api/bots?messages=10")).body as { bots: Array<{ id: string; messages: Array<{ kind: string; tool?: { name: string; ok: boolean } }> }> };
      return bots.find((bot) => bot.id === botId)?.messages.find((message) => message.kind === "activity" && message.tool?.ok === false)?.tool?.name;
    };
    await expect.poll(failure, { timeout: 15_000 }).toBe(`error: ${cloudHomePlaceRefusal(computer)}`);
  }
});

it("tells the Admin's signed health read a failed turn's code, never its words, the bot's name or the request", async () => {
  const words = "You've hit your weekly limit · resets for ada.lovelace@example.test on Secret Merger Plans";
  writeFileSync(join(home, "fail.json"), JSON.stringify({ FAKE_CLAUDE_MODE: "usage-limit", FAKE_CLAUDE_API_ERROR: words }));
  let botId = "";
  try {
    const created = await api("POST", "/api/bots", { body: {
      name: "Tallyspoon Ops", modelSelection: { instanceId: "claude", model: "claude-sonnet-5" }, requireAvailableModel: true,
    } });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    botId = created.body.bot.id;
    expect((await api("POST", `/api/bots/${botId}/messages`, { body: { text: "Draft the ACME layoffs memo" } })).status).toBe(202);
  } finally {
    await expect.poll(async () => {
      const { bots } = (await api("GET", "/api/bots?messages=10")).body as { bots: Array<{ id: string; messages: Array<{ kind: string; tool?: { ok: boolean } }> }> };
      return bots.find((bot) => bot.id === botId)?.messages.some((message) => message.kind === "activity" && message.tool?.ok === false);
    }, { timeout: 15_000 }).toBe(true);
    rmSync(join(home, "fail.json"), { force: true });
  }
  const read = async (key = secret) => {
    const target = "/api/cloud/health?after=0", timestamp = String(Math.floor(Date.now() / 1000)), nonce = randomBytes(16).toString("base64url");
    return api("GET", target, { remote: true, headers: { "x-lingqitu-cloud-timestamp": timestamp, "x-lingqitu-cloud-nonce": nonce,
      "x-lingqitu-cloud-signature": `v1=${cloudRequestSignature(key, timestamp, nonce, "GET", target, "")}` } });
  };
  await expect.poll(async () => (await read()).body.incidents?.some((incident: { botId: string }) => incident.botId === botId), { timeout: 15_000 }).toBe(true);
  const report = await read();
  expect(report.status).toBe(200);
  expect(report.body).toMatchObject({ v: 1, turns: { failed24h: expect.any(Number) }, engines: expect.arrayContaining([expect.objectContaining({ kind: "claudeAgent", used: true })]) });
  expect(report.body.incidents).toContainEqual(expect.objectContaining({ kind: "turn", code: "quota", engine: "claudeAgent", botId, count: 1 }));
  for (const planted of ["weekly limit", "ada.lovelace@example.test", "Secret Merger Plans", "Tallyspoon Ops", "Draft the ACME", "person@example.test"]) {
    expect(JSON.stringify(report.body), planted).not.toContain(planted);
  }
  expect(log).not.toContain("ada.lovelace@example.test");
  expect((await read("W".repeat(43))).status).toBe(401);
  expect((await api("GET", "/api/cloud/health?after=0", { remote: true })).status).toBe(401);
});
