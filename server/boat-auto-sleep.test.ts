// Idle sleep stops the signed-in account's computer through the account provider. A loopback ECS stands in for it.
import { createServer, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hostTimeout } from "./testing/host-timeout.ts";

const ACCOUNT = "acct_sleep";
const botId = "auto-sleep-test";
const boxId = "i-sleep";

let api: Server;
let base = "";
let status = "Running";
let stopStatus = 200;
let jobRunning = false;
let pending = "";
const calls: string[] = [];

const stops = () => calls.filter((action) => action === "StopInstance");
const boots = () => calls.filter((action) => action === "RunInstances" || action === "StartInstance");
const waitFor = async (accept: () => boolean, ms = hostTimeout(8_000)) => {
  const end = Date.now() + ms;
  while (!accept()) {
    if (Date.now() > end) throw new Error(`timed out: ${JSON.stringify(calls)}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

beforeAll(async () => {
  api = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const action = url.searchParams.get("Action") ?? "";
    calls.push(action);
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (action === "DescribeInstances") {
      const name = url.searchParams.get("InstanceName") ?? "";
      send(200, { Instances: { Instance: [{ InstanceId: boxId, InstanceName: name, Status: status, PublicIpAddress: { IpAddress: ["203.0.113.40"] } }] } });
      return;
    }
    if (action === "StopInstance") {
      if (stopStatus !== 200) return send(stopStatus, { Code: "Failed" });
      status = "Stopped";
      send(200, {});
      return;
    }
    if (action === "RunCommand") {
      const command = Buffer.from(url.searchParams.get("CommandContent") ?? "", "base64").toString("utf8");
      const id = /(?:^|\n)id=(\d+)/.exec(command)?.[1] ?? "0";
      if (command.includes("echo STARTED")) pending = `STARTED ${id}\n`;
      else if (command.includes("---STDOUT---")) pending = jobRunning ? "RUNNING\n---STDOUT---\n\n---STDERR---\n" : "EXIT:0\n---STDOUT---\n\n---STDERR---\n";
      else pending = "ok\n";
      send(200, { InvokeId: "inv-sleep" });
      return;
    }
    if (action === "DescribeInvocationResults") {
      send(200, { Invocation: { InvocationResults: { InvocationResult: [{ InvocationStatus: "Success", ExitCode: 0, Output: Buffer.from(pending).toString("base64") }] } } });
      return;
    }
    send(404, { Code: "Unknown" });
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(api.address() as { port: number }).port}`;
});

afterAll(async () => {
  api.closeAllConnections();
  await new Promise<void>((resolve) => api.close(() => resolve()));
});

describe("a cloud computer goes to sleep after its idle window", () => {
  let power: ReturnType<typeof import("./host/cloud-computer-power.ts").createCloudComputerPower>;
  let logs: string[];
  let busy: boolean;

  async function powerFor() {
    vi.resetModules();
    vi.stubEnv("LINGQITU_ALIYUN_ACCESS_KEY_ID", "LTAI-test");
    vi.stubEnv("LINGQITU_ALIYUN_ACCESS_KEY_SECRET", "test-secret");
    vi.stubEnv("LINGQITU_ALIYUN_IMAGE_ID", "m-desktop");
    vi.stubEnv("LINGQITU_ALIYUN_INSTANCE_TYPE", "ecs.e-c1m2.large");
    vi.stubEnv("LINGQITU_ALIYUN_VSWITCH_ID", "vsw-1");
    vi.stubEnv("LINGQITU_ALIYUN_SECURITY_GROUP_ID", "sg-1");
    vi.stubEnv("LINGQITU_ALIYUN_ECS_ENDPOINT", base);
    vi.stubEnv("LINGQITU_CLOUD_COMPUTER_IDLE_MS", "1000");
    const { shareAccountComputer } = await import("./account-computer.ts");
    shareAccountComputer(ACCOUNT, [botId]);
    const { createCloudComputerPower } = await import("./host/cloud-computer-power.ts");
    power = createCloudComputerPower({
      cfg: {} as import("./config.ts").AppConfig,
      busy: () => busy,
      claim: () => () => {},
      owners: () => [{ botId, name: "Auto sleep", inUse: busy }],
      routines: () => [],
      routineComputer: () => null,
      broadcast: () => {},
      log: (line) => logs.push(line),
    });
    return power;
  }

  beforeEach(() => {
    calls.length = 0;
    status = "Running";
    stopStatus = 200;
    jobRunning = false;
    pending = "";
    logs = [];
    busy = false;
  });

  afterEach(() => {
    power?.close();
    vi.unstubAllEnvs();
  });

  it("stops the signed-in account's computer and does not boot another", async () => {
    await powerFor();
    power.used(botId);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(stops()).toEqual([]);
    // StopInstances is recorded before sleepBoat resolves and publishes its result.
    await waitFor(() => stops().length === 1 && logs.length > 0);
    expect(boots()).toEqual([]);
    expect(calls).toContain("DescribeInstances");
    expect(status).toBe("Stopped");
    expect(logs.at(-1)).toMatch(/asleep after 1s idle/);
  });

  it("after a restart, finds the computer left on and puts it to sleep", async () => {
    await powerFor();
    await power.armRunning();
    expect(calls.filter((action) => action === "DescribeInstances").length).toBeGreaterThan(0);
    await waitFor(() => stops().length === 1);
    expect(boots()).toEqual([]);
  });

  it("keeps a busy computer on, and leaves one already asleep alone", async () => {
    await powerFor();
    busy = true;
    power.used(botId);
    await new Promise((resolve) => setTimeout(resolve, 3_500));
    expect(calls).toEqual([]);
    busy = false;
    status = "Stopped";
    await waitFor(() => !power.awake());
    expect(stops()).toEqual([]);
    expect(calls).toContain("DescribeInstances");
    expect(boots()).toEqual([]);
  });

  it("stays on while a background command runs and sleeps once it has ended", async () => {
    await powerFor();
    jobRunning = true;
    const background = await import("./cloud-computer-background.ts");
    const started = await background.startInBackground({} as import("./config.ts").AppConfig, boxId, "python3 job.py", new AbortController().signal);
    expect(started.isError).not.toBe(true);
    calls.length = 0;
    power.used(botId);
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(stops()).toEqual([]);
    expect(calls.filter((action) => action === "RunCommand").length).toBeGreaterThan(0);
    expect(power.awake()).toBe(true);
    jobRunning = false;
    await waitFor(() => stops().length === 1);
    expect(boots()).toEqual([]);
  });

  it("logs a refused stop and retries after a longer wait each time", async () => {
    stopStatus = 503;
    await powerFor();
    power.used(botId);
    await waitFor(() => stops().length >= 3 && logs.length >= 3, hostTimeout(12_000));
    for (const line of logs) expect(line).toMatch(/could not go to sleep, retrying in \d+ min/);
    expect(boots()).toEqual([]);
  });
});
