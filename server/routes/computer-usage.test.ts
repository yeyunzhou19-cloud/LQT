import { createServer, type Server } from "node:http";
import type { ServerResponse } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppConfig } from "../config.ts";
import type { RemoteComputerProvider } from "./config.ts";
import type { RouteContext } from "./table.ts";

let api: Server;
let listStatus = 200;
const requests: string[] = [];
let journal: typeof import("../boat-create-idempotency.ts");
let deletions: typeof import("../boat-delete-journal.ts");
let routes: typeof import("./computer-usage.ts");
let requiredScope: typeof import("../request-auth.ts").requiredScope;
let PASS: typeof import("./table.ts").PASS;
let base = "";

const ENV = {
  LINGQITU_ALIYUN_ACCESS_KEY_ID: "LTAI-test",
  LINGQITU_ALIYUN_ACCESS_KEY_SECRET: "test-secret",
  LINGQITU_ALIYUN_IMAGE_ID: "m-desktop",
  LINGQITU_ALIYUN_INSTANCE_TYPE: "ecs.e-c1m2.large",
  LINGQITU_ALIYUN_VSWITCH_ID: "vsw-1",
  LINGQITU_ALIYUN_SECURITY_GROUP_ID: "sg-1",
} as const;

function configure(on: boolean, endpoint = base) {
  for (const [key, value] of Object.entries(ENV)) vi.stubEnv(key, on ? value : "");
  vi.stubEnv("LINGQITU_ALIYUN_ECS_ENDPOINT", on ? endpoint : "");
}

beforeAll(async () => {
  api = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    requests.push(url.searchParams.get("Action") ?? "");
    res.setHeader("content-type", "application/json");
    if (url.searchParams.get("Action") === "DescribeInstances" && listStatus === 200) {
      const name = url.searchParams.get("InstanceName") ?? "computer";
      res.writeHead(200).end(JSON.stringify({ Instances: { Instance: [{ InstanceId: `i-${name.slice(-6)}`, InstanceName: name, Status: "Running", PublicIpAddress: { IpAddress: ["203.0.113.10"] } }] } }));
      return;
    }
    res.writeHead(listStatus === 200 ? 404 : listStatus).end(JSON.stringify({ Code: "Failed" }));
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(api.address() as { port: number }).port}`;
  journal = await import("../boat-create-idempotency.ts");
  deletions = await import("../boat-delete-journal.ts");
  routes = await import("./computer-usage.ts");
  ({ requiredScope } = await import("../request-auth.ts"));
  ({ PASS } = await import("./table.ts"));
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await new Promise<void>((resolve) => api.close(() => resolve()));
});

beforeEach(() => {
  listStatus = 200;
  requests.length = 0;
  configure(false);
});

async function usage(options: { owners?: Array<{ botId: string; name: string; inUse: boolean }>; teams?: number; changing?: RemoteComputerProvider[] } = {}) {
  const sent: Array<{ status: number; body: unknown; headers: Record<string, string> }> = [];
  const headers: Record<string, string> = {};
  const res = { setHeader: (name: string, value: string) => { headers[name] = value; } } as unknown as ServerResponse;
  const handler = routes.createComputerUsageRoutes({
    cfg: {} as AppConfig,
    managedBoatOwners: () => options.owners ?? [],
    teamComputers: { list: () => Array.from({ length: options.teams ?? 0 }, (_, index) => ({ id: `team-${index}` })) as never },
    computerProviderConfigTransitions: new Set(options.changing ?? []),
  });
  const out = await handler({
    res, path: "/api/computers/usage", method: "GET",
    json: ((_res: ServerResponse, status: number, body: unknown) => { sent.push({ status, body, headers: { ...headers } }); }) as RouteContext["json"],
  } as RouteContext);
  expect(out).not.toBe(PASS);
  expect(sent).toHaveLength(1);
  return sent[0]!;
}

describe("GET /api/computers/usage", () => {
  it("is an owner route, never a paired device's", () => {
    expect(requiredScope("GET", "/api/computers/usage")).toBe("admin");
  });

  it("answers only its own path", async () => {
    const handler = routes.createComputerUsageRoutes({
      cfg: {} as AppConfig, managedBoatOwners: () => [], teamComputers: { list: () => [] }, computerProviderConfigTransitions: new Set(),
    });
    for (const [method, path] of [["POST", "/api/computers/usage"], ["GET", "/api/computers/boxes"], ["GET", "/api/computers/usage/x"]]) {
      expect(await handler({ method, path } as RouteContext)).toBe(PASS);
    }
  });

  it("counts no cloud computers when the account computer is not set up, and asks no one", async () => {
    const reply = await usage({ teams: 2 });
    expect(reply).toEqual({ status: 200, body: { cloudComputers: 0, teamComputers: 2 }, headers: { "cache-control": "private, no-store" } });
    expect(requests).toEqual([]);
  });

  it("counts this installation's computers from the account provider and sends nothing else about them", async () => {
    configure(true);
    const { body } = await usage({
      owners: [{ botId: "usage-counted-bot", name: "Research", inUse: false }, { botId: "usage-team-computer", name: "Team box", inUse: false }],
      teams: 1,
    });
    expect(body).toEqual({ cloudComputers: 2, teamComputers: 1 });
    expect(Object.values(body as object).every((value) => Number.isInteger(value))).toBe(true);
    expect(JSON.stringify(body)).not.toMatch(/i-|Research|Team box|Running/);
    expect(requests).toEqual(["DescribeInstances", "DescribeInstances"]);
    expect(requests).not.toContain("RunInstances");
    expect(requests).not.toContain("StartInstance");
  });

  it.each([401, 503])("says it does not know when the provider answers %i", async (status) => {
    configure(true);
    listStatus = status;
    expect((await usage({ owners: [{ botId: "usage-counted-bot", name: "Research", inUse: false }], teams: 1 })).body).toEqual({ cloudComputers: null, teamComputers: 1 });
  });

  it("says it does not know when the provider cannot be reached", async () => {
    configure(true, "http://127.0.0.1:9");
    expect((await usage({ owners: [{ botId: "usage-counted-bot", name: "Research", inUse: false }] })).body).toEqual({ cloudComputers: null, teamComputers: 0 });
  });

  it("does not list while the computer provider is changing", async () => {
    configure(true);
    expect((await usage({ changing: ["box"] })).body).toEqual({ cloudComputers: null, teamComputers: 0 });
    expect(requests).toEqual([]);
  });

  it("never adopts a legacy computer or touches the create and deletion journals", async () => {
    configure(true);
    const before = { creates: journal.boatCreateRecoverySnapshot(), deletions: deletions.boatDeletionSnapshot() };
    const { body } = await usage({ owners: [{ botId: "usage-legacy-bot", name: "Legacy", inUse: false }] });
    expect(body).toEqual({ cloudComputers: 1, teamComputers: 0 });
    expect({ creates: journal.boatCreateRecoverySnapshot(), deletions: deletions.boatDeletionSnapshot() }).toEqual(before);
  });
});
