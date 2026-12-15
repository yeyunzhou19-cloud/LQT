// Turn tools and the computer routes reach the account's Aliyun instance. A stopped quota sends no boot request.
import { createServer, type Server } from "node:http";
import type { ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { instanceNameFor } from "../commercial/aliyun-computer.mjs";
import { resetAccountComputers, shareAccountComputer } from "./account-computer.ts";
import { setComputerQuotaCheck } from "./aliyun-computer.ts";
import type { AppConfig } from "./config.ts";
import { createComputerRoutes, type ComputerRouteDeps } from "./routes/computers.ts";
import type { RouteContext } from "./routes/table.ts";

const ACCOUNT = "acct_turn";
const jpeg = "aGVsbG8=";
let server: Server;
let tools: typeof import("./cloud-computer-tools.ts");
let computer: typeof import("./aliyun-computer.ts");
let turns = 0;
let status = "Running";
const calls: string[] = [];
const instances = new Map<string, { InstanceId: string; InstanceName: string; Status: string }>();

function bootCalls() {
  return calls.filter((action) => action === "RunInstances" || action === "StartInstance");
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const action = url.searchParams.get("Action") ?? "";
    calls.push(action);
    const send = (body: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (action === "DescribeInstances") {
      const name = url.searchParams.get("InstanceName") ?? "";
      const row = instances.get(name);
      send({ Instances: { Instance: row ? [{ ...row, PublicIpAddress: { IpAddress: ["203.0.113.20"] } }] : [] } });
      return;
    }
    if (action === "RunInstances") {
      const name = url.searchParams.get("InstanceName") ?? "";
      instances.set(name, { InstanceId: `i-${instances.size + 1}`, InstanceName: name, Status: "Running" });
      send({ InstanceIdSets: { InstanceIdSet: [instances.get(name)!.InstanceId] } });
      return;
    }
    if (action === "StartInstance" || action === "StopInstance") {
      for (const row of instances.values()) {
        if (row.InstanceId === url.searchParams.get("InstanceId")) row.Status = action === "StartInstance" ? "Running" : "Stopped";
      }
      send({});
      return;
    }
    if (action === "DeleteInstance") {
      for (const [name, row] of instances) if (row.InstanceId === url.searchParams.get("InstanceId")) instances.delete(name);
      send({});
      return;
    }
    if (action === "RunCommand") {
      const command = Buffer.from(url.searchParams.get("CommandContent") ?? "", "base64").toString("utf8");
      const stdout = command.includes("ogb-panel") ? `captured${jpeg}` : command.includes("printf hello") ? "hello\n" : "ok\n";
      (server as Server & { last?: string }).last = stdout;
      send({ InvokeId: "inv-turn" });
      return;
    }
    if (action === "DescribeInvocationResults") {
      const stdout = (server as Server & { last?: string }).last ?? "";
      send({ Invocation: { InvocationResults: { InvocationResult: [{ InvocationStatus: "Success", ExitCode: 0, Output: Buffer.from(stdout).toString("base64") }] } } });
      return;
    }
    res.writeHead(404).end(JSON.stringify({ Code: "Unknown" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  vi.stubEnv("LINGQITU_ALIYUN_ACCESS_KEY_ID", "LTAI-test");
  vi.stubEnv("LINGQITU_ALIYUN_ACCESS_KEY_SECRET", "test-secret");
  vi.stubEnv("LINGQITU_ALIYUN_IMAGE_ID", "m-desktop");
  vi.stubEnv("LINGQITU_ALIYUN_INSTANCE_TYPE", "ecs.e-c1m2.large");
  vi.stubEnv("LINGQITU_ALIYUN_VSWITCH_ID", "vsw-1");
  vi.stubEnv("LINGQITU_ALIYUN_SECURITY_GROUP_ID", "sg-1");
  vi.stubEnv("LINGQITU_ALIYUN_ECS_ENDPOINT", `http://127.0.0.1:${port}`);
  tools = await import("./cloud-computer-tools.ts");
  computer = await import("./aliyun-computer.ts");
});

beforeEach(() => {
  calls.length = 0;
  instances.clear();
  turns = 0;
  status = "Running";
  resetAccountComputers();
  shareAccountComputer(ACCOUNT, ["bot-a", "bot-b"]);
  setComputerQuotaCheck((id) => id === ACCOUNT && turns > 0);
  const name = instanceNameFor(ACCOUNT);
  instances.set(name, { InstanceId: "i-account", InstanceName: name, Status: status });
});

afterAll(async () => {
  setComputerQuotaCheck(() => false);
  resetAccountComputers();
  vi.unstubAllEnvs();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function routes() {
  let claims = 0;
  const deps = {
    cfg: {} as AppConfig,
    store: { bot: () => null, bots: [], sections: [] },
    teamComputers: {
      get: () => undefined,
      list: () => [],
      create: (name: string, requestId: string) => ({ id: "11111111-1111-4111-8111-111111111111", name, requestId, section: null, createdAt: 1 }),
      assign: () => {},
      setProblem: () => {},
    },
    computerProviderConfigTransitions: new Set(),
    managedBoatOwners: () => [{ botId: "bot-a", name: "Ada", inUse: false }],
    claimTeamComputerLifecycle: () => () => {},
    claimBoatInventoryRequest: () => () => {},
    claimManagedBoatMutation: () => { claims += 1; return () => {}; },
    cloudComputerUsed: () => {},
    teamComputerInUse: () => false,
    botHasActiveTurn: () => false,
    routines: () => null,
  } as unknown as ComputerRouteDeps;
  return { handler: createComputerRoutes(deps), claims: () => claims };
}

async function call(handler: ReturnType<typeof createComputerRoutes>, method: string, path: string, body?: unknown) {
  const sent: Array<{ status: number; body: unknown }> = [];
  await handler({
    req: { headers: { "content-type": "application/json" } } as RouteContext["req"],
    auth: { kind: "loopback", scopes: ["admin"] } as RouteContext["auth"],
    res: { setHeader() {} } as unknown as ServerResponse,
    url: new URL(`http://127.0.0.1${path}`),
    path, method,
    json: ((_res, status, response) => { sent.push({ status, body: response }); }) as RouteContext["json"],
    readBody: (async () => body) as RouteContext["readBody"],
  } as RouteContext);
  return sent.at(-1);
}

describe("turn tools and computer routes", () => {
  it.each([false, true])("keeps a shared account computer occupied regardless of owner order (%s)", async (busyFirst) => {
    const idle = { botId: "bot-a", name: "Ada", inUse: false };
    const busy = { botId: "bot-b", name: "Ben", inUse: true };
    const owners = busyFirst ? [busy, idle] : [idle, busy];
    const inventory = await computer.listManagedBoats({}, owners);
    expect(inventory.instances).toHaveLength(1);
    expect(inventory.instances[0]).toMatchObject({ boxId: "i-account", ownerBotId: ACCOUNT, inUse: true });
    expect(calls.filter((action) => action === "DescribeInstances")).toHaveLength(1);
    const claim = vi.fn();
    await expect(computer.sleepManagedBoat({}, owners, "i-account", claim)).rejects.toMatchObject({ status: 409 });
    await expect(computer.deleteManagedBoat({}, owners, "i-account", instanceNameFor(ACCOUNT), claim)).rejects.toMatchObject({ status: 409 });
    expect(claim).not.toHaveBeenCalled();
    expect(calls).not.toContain("StopInstance");
    expect(calls).not.toContain("DeleteInstance");
  });

  it("does not import the old computer provider for live calls", () => {
    for (const file of [
      "server/cloud-computer-tools.ts",
      "server/cloud-computer-files.ts",
      "server/cloud-computer-background.ts",
      "server/routes/computers.ts",
      "server/routes/computer-frames.ts",
      "server/routes/computer-usage.ts",
      "server/host/meetings-host.ts",
    ]) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/from ["'](?:\.\.\/)?boat\.ts["']/);
    }
  });

  it("runs a turn command on the signed-in account's instance when turns remain", async () => {
    turns = 4;
    const boxId = "i-account";
    const shot = await tools.cloudComputerRpc({ method: "tools/call", params: { name: "screenshot", arguments: {} } }, {
      cfg: {} as AppConfig, boxId: () => boxId, signal: new AbortController().signal,
      gate: async () => ({ held: false }), assertActive: () => {},
    });
    expect(shot).toMatchObject({ content: [{ type: "image", data: jpeg }] });
    const ran = await computer.runCommand({} as AppConfig, boxId, "printf hello");
    expect(ran.stdout).toBe("hello\n");
    expect(calls).toContain("RunCommand");
    expect(bootCalls()).toEqual([]);
    await expect(computer.runCommand({} as AppConfig, "i-other", "true")).rejects.toThrow(/no computer/);
    expect(calls.filter((action) => action === "RunCommand").length).toBe(2);
  });

  it("does not boot the computer for a turn tool when turns are gone", async () => {
    turns = 0;
    instances.get(instanceNameFor(ACCOUNT))!.Status = "Stopped";
    calls.length = 0;
    await expect(tools.cloudComputerRpc({ method: "tools/call", params: { name: "screenshot", arguments: {} } }, {
      cfg: {} as AppConfig, boxId: () => "i-account", signal: new AbortController().signal,
      gate: async () => ({ held: false }), assertActive: () => {},
    })).rejects.toThrow(/archived/);
    expect(bootCalls()).toEqual([]);
    expect(calls).toContain("DescribeInstances");
    expect(calls).not.toContain("RunCommand");
  });

  it("creates, lists, sleeps and deletes through the account provider when turns remain", async () => {
    turns = 4;
    instances.clear();
    calls.length = 0;
    const { handler, claims } = routes();
    const created = await call(handler, "POST", "/api/team-computers", { name: "Desk", acknowledgeCost: true, requestId: randomUUID() });
    expect(created?.status).toBe(201);
    expect(calls).toContain("RunInstances");
    const listed = await call(handler, "GET", "/api/computers/boxes");
    const body = listed?.body as { instances: Array<{ boxId: string; name: string }> };
    expect(body.instances).toHaveLength(1);
    expect(body.instances[0].name).toBe(instanceNameFor(ACCOUNT));
    const slept = await call(handler, "POST", `/api/computers/boxes/${body.instances[0].boxId}/sleep`, {});
    expect(slept?.status).toBe(200);
    expect(calls).toContain("StopInstance");
    const removed = await call(handler, "POST", `/api/computers/boxes/${body.instances[0].boxId}/delete`, { confirmName: body.instances[0].name });
    expect(removed?.status).toBe(202);
    expect(calls).toContain("DeleteInstance");
    expect(claims()).toBeGreaterThan(0);
    expect(calls).not.toContain("StartInstance");
  });

  it("does not ask the provider to boot when creating a computer with no turns", async () => {
    turns = 0;
    instances.clear();
    calls.length = 0;
    const { handler } = routes();
    await expect(call(handler, "POST", "/api/team-computers", { name: "Desk", acknowledgeCost: true, requestId: randomUUID() })).rejects.toMatchObject({ code: "quota" });
    expect(bootCalls()).toEqual([]);
    expect(calls).toEqual([]);
  });
});
