import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import { computerOwnerForBot, resetAccountComputers } from "./account-computer.ts";
import { installAccountComputerSync, refreshAccountComputer } from "./account-computer-session.ts";
import { provisionBoat, setComputerBootCheck, setComputerQuotaCheck } from "./aliyun-computer.ts";

const TOKEN = "a".repeat(64);
const SECRET = "test-secret";
const ENV_KEYS = [
  "LINGQITU_ALIYUN_ACCESS_KEY_ID",
  "LINGQITU_ALIYUN_ACCESS_KEY_SECRET",
  "LINGQITU_ALIYUN_IMAGE_ID",
  "LINGQITU_ALIYUN_INSTANCE_TYPE",
  "LINGQITU_ALIYUN_VSWITCH_ID",
  "LINGQITU_ALIYUN_SECURITY_GROUP_ID",
  "LINGQITU_ALIYUN_REGION",
  "LINGQITU_ALIYUN_ECS_ENDPOINT",
] as const;

describe("signed-in account computer", () => {
  let turns = 0;
  let calls: string[] = [];
  let stop = () => {};
  let server: ReturnType<typeof createServer> | null = null;

  afterEach(async () => {
    stop();
    setComputerBootCheck(async () => {});
    setComputerQuotaCheck(() => false);
    await refreshAccountComputer({ token: "" });
    resetAccountComputers();
    for (const key of ENV_KEYS) delete process.env[key];
    if (server) await new Promise((resolve) => server?.close(resolve));
    server = null;
  });

  it("the desktop server binds bots from the signed-in session and starts through the Aliyun provider", () => {
    const index = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
    const power = readFileSync(new URL("./host/cloud-computer-power.ts", import.meta.url), "utf8");
    expect(index).toContain('from "./aliyun-computer.ts"');
    expect(index).toContain("installAccountComputerSync");
    expect(index).not.toContain('from "./boat.ts"');
    expect(power).toContain('from "../aliyun-computer.ts"');
    expect(power).not.toContain('from "../boat.ts"');
  });

  it("binds every bot to the signed-in account and refuses to boot until turns are above zero", async () => {
    const instances = new Map<string, { InstanceId: string; InstanceName: string; Status: string; PublicIpAddress: { IpAddress: string[] } }>();
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const params = Object.fromEntries(url.searchParams);
      calls.push(String(params.Action));
      if (params.Action === "DescribeInstances") {
        const row = params.InstanceName ? instances.get(String(params.InstanceName)) : undefined;
        res.writeHead(200).end(JSON.stringify({ Instances: { Instance: row ? [row] : [] } }));
        return;
      }
      if (params.Action === "RunInstances") {
        const name = String(params.InstanceName);
        instances.set(name, {
          InstanceId: "i-account",
          InstanceName: name,
          Status: "Running",
          PublicIpAddress: { IpAddress: ["203.0.113.10"] },
        });
        res.writeHead(200).end("{}");
        return;
      }
      res.writeHead(400).end(JSON.stringify({ Code: "Unknown" }));
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as { port: number }).port;
    Object.assign(process.env, {
      LINGQITU_ALIYUN_ACCESS_KEY_ID: "LTAI-test",
      LINGQITU_ALIYUN_ACCESS_KEY_SECRET: SECRET,
      LINGQITU_ALIYUN_IMAGE_ID: "m-desktop",
      LINGQITU_ALIYUN_INSTANCE_TYPE: "ecs.e-c1m2.large",
      LINGQITU_ALIYUN_VSWITCH_ID: "vsw-1",
      LINGQITU_ALIYUN_SECURITY_GROUP_ID: "sg-1",
      LINGQITU_ALIYUN_REGION: "us-west-1",
      LINGQITU_ALIYUN_ECS_ENDPOINT: `http://127.0.0.1:${port}`,
    });
    const pay: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/api/auth/me")) return Response.json({ ok: true, user: { id: "acct_1" } });
      if (url.endsWith("/api/board")) return Response.json({ ok: true, tasks: [], turns, total: turns });
      return new Response("", { status: 404 });
    };
    stop = installAccountComputerSync(() => ({ token: TOKEN, botIds: ["bot-a", "bot-b"] }), {
      payOrigin: "http://127.0.0.1:9",
      fetch: pay,
    });
    await refreshAccountComputer();
    expect(computerOwnerForBot("bot-a")).toBe("acct_1");
    expect(computerOwnerForBot("bot-b")).toBe("acct_1");
    expect(computerOwnerForBot("bot-new")).toBe("acct_1");

    calls = [];
    await expect(provisionBoat({} as never, "bot-a", "Ada")).rejects.toMatchObject({ code: "quota" });
    expect(calls).toEqual([]);

    turns = 4;
    const started = await provisionBoat({} as never, "bot-b", "Bo");
    const again = await provisionBoat({} as never, "bot-new", "New");
    expect(started.boxId).toBe(again.boxId);
    expect(calls.filter((action) => action === "RunInstances")).toEqual(["RunInstances"]);
  });
});
