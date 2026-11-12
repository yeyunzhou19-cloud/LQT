// Background commands run on the signed-in account's computer. A loopback ECS stands in for it.
import { createServer, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAccountComputers, shareAccountComputer } from "./account-computer.ts";
import { setComputerTransport } from "./aliyun-computer.ts";
import type { AppConfig } from "./config.ts";

const BOX = "bx_23456789", OTHER_BOX = "bx_3456789a";
type Process = { polls: number; runningFor: number; exitCode: number | null; stdout: string; stderr: string; lost?: boolean };
type Pending = { exit: number; stdout: string; stderr: string; timedOut?: boolean };
let server: Server;
let tools: typeof import("./cloud-computer-tools.ts");
let background: typeof import("./cloud-computer-background.ts");
let journal: typeof import("./boat-delete-journal.ts");
const processes = new Map<string, Process>();
const calls: Array<{ action: string; instanceId: string | null; command: string }> = [];
let servedId = BOX;
let hold = false;
let holdStatusAfterFirst = false;
let pending: Pending = { exit: 0, stdout: "done\n", stderr: "" };
let startReply: { status: number; body: { exitCode?: number; stdout?: string; stderr?: string; ok?: boolean } } | undefined;
let statusReply: { status: number } | undefined;
const cfg = {} as AppConfig;
const commands = () => calls.filter((call) => call.action === "RunCommand");
const statusReads = () => commands().filter((call) => call.command.includes("---STDOUT---"));

function probe(head: string, stdout = "", stderr = "") {
  return `${head}\n---STDOUT---\n${stdout}\n---STDERR---\n${stderr}`;
}

function instanceBody(name = "account") {
  return { Instances: { Instance: [{ InstanceId: servedId, InstanceName: name, Status: "Running", PublicIpAddress: { IpAddress: ["203.0.113.10"] } }] } };
}

function resultBody(value: Pending = pending) {
  return { Invocation: { InvocationResults: { InvocationResult: [{ InvocationStatus: value.timedOut ? "Timeout" : value.exit === 0 ? "Success" : "Failed", ExitCode: value.exit, Output: Buffer.from(value.stdout).toString("base64"), ErrorInfo: value.stderr }] } } };
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const action = url.searchParams.get("Action") ?? "";
    const command = Buffer.from(url.searchParams.get("CommandContent") ?? "", "base64").toString("utf8");
    const instanceId = url.searchParams.get("InstanceId") ?? url.searchParams.get("InstanceId.1");
    calls.push({ action, instanceId, command });
    const send = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (action === "DescribeInstances") return send(200, instanceBody(url.searchParams.get("InstanceName") ?? ""));
    if (action === "DescribeInvocationResults") return send(200, resultBody());
    if (action !== "RunCommand") return send(404, { Code: "Unknown" });
    if (hold) return;
    if (command.includes("echo STARTED")) {
      if (startReply && startReply.status !== 200) return send(startReply.status, { Code: "Failed" });
      if (startReply && (startReply.body.stdout !== undefined || typeof startReply.body.exitCode === "number")) {
        pending = { exit: startReply.body.exitCode ?? 0, stdout: startReply.body.stdout ?? "", stderr: startReply.body.stderr ?? "" };
        return send(200, { InvokeId: "inv-bg" });
      }
      if (startReply) {
        pending = { exit: 0, stdout: "", stderr: "" };
        return send(200, { InvokeId: "inv-bg" });
      }
      const id = /(?:^|\n)id=(\d+)/.exec(command)?.[1] ?? "0";
      processes.set(`${instanceId}:${id}`, { polls: 0, runningFor: 1, exitCode: 0, stdout: "", stderr: "" });
      pending = { exit: 0, stdout: `STARTED ${id}\n`, stderr: "" };
      return send(200, { InvokeId: "inv-bg" });
    }
    if (command.includes("---STDOUT---")) {
      const id = /(?:^|\n)id=(\d+)/.exec(command)?.[1] ?? "0";
      const process = processes.get(`${instanceId}:${id}`);
      if (holdStatusAfterFirst && process && process.polls > 0) return;
      if (statusReply) return send(statusReply.status, { Code: "Failed" });
      if (!process) {
        pending = { exit: 0, stdout: "MISSING\n", stderr: "" };
        return send(200, { InvokeId: "inv-bg" });
      }
      const running = process.polls < process.runningFor;
      const head = !running && process.lost ? "LOST" : running ? "RUNNING" : `EXIT:${process.exitCode ?? 0}`;
      process.polls += 1;
      pending = { exit: 0, stdout: probe(head, process.stdout, process.stderr), stderr: "" };
      return send(200, { InvokeId: "inv-bg" });
    }
    pending = { exit: pending.exit, stdout: pending.stdout, stderr: pending.stderr, timedOut: pending.timedOut };
    send(200, { InvokeId: "inv-bg" });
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
  background = await import("./cloud-computer-background.ts");
  journal = await import("./boat-delete-journal.ts");
  setComputerTransport(((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => globalThis.fetch(input, init)) as typeof fetch);
  shareAccountComputer("acct_bg", ["bot-a"]);
});

function mockComputer(result: (nth: number, init?: RequestInit) => Response | Promise<Response>) {
  let results = 0;
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const action = new URL(String(input)).searchParams.get("Action");
    expect(action).not.toBe("StartInstance");
    expect(action).not.toBe("RunInstances");
    if (action === "DescribeInstances") return Response.json(instanceBody(new URL(String(input)).searchParams.get("InstanceName") ?? ""));
    if (action === "RunCommand") return Response.json({ InvokeId: "inv" });
    results += 1;
    return result(results, init);
  });
}

describe("background status deadlines", () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it("waits out a slow first status read instead of cutting it at the requested wait", async () => {
    vi.useFakeTimers();
    const clock = {
      now: () => Date.now(),
      sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
      timeout: (ms: number) => { const controller = new AbortController(); setTimeout(() => controller.abort(), ms); return controller.signal; },
    };
    mockComputer(() => new Promise((resolve) => setTimeout(() => resolve(Response.json(resultBody({ exit: 0, stdout: probe("EXIT:0", "done"), stderr: "" }))), 1_500)));
    const pendingRead = background.backgroundStatus(cfg, BOX, { process_id: background.processIdOn(BOX, 41), wait_seconds: 1 }, new AbortController().signal, clock);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(json(await pendingRead)).toMatchObject({ status: "finished", exitCode: 0, stdout: "done" });
  });

  it("does not start another read when a delayed sleep passes the deadline", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const clock = {
      now: () => Date.now(),
      sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms + 1_000)),
      timeout: (ms: number) => { const controller = new AbortController(); setTimeout(() => controller.abort(), ms); return controller.signal; },
    };
    const fetchStatus = mockComputer(() => Response.json(resultBody({ exit: 0, stdout: probe("RUNNING", "partial"), stderr: "" })));
    const pendingRead = background.backgroundStatus(cfg, BOX, { process_id: background.processIdOn(BOX, 41), wait_seconds: 1 }, new AbortController().signal, clock);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(fetchStatus.mock.calls.filter(([input]) => new URL(String(input)).searchParams.get("Action") === "DescribeInvocationResults")).toHaveLength(1);
    expect(json(await pendingRead)).toMatchObject({ status: "running", observedAt: "2026-01-01T00:00:00.000Z", note: expect.stringContaining("may have changed") });
  });

  it("propagates cancellation during the final wait", async () => {
    vi.useFakeTimers();
    const clock = {
      now: () => Date.now(),
      sleep: (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, ms);
        signal.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
      }),
      timeout: (ms: number) => { const controller = new AbortController(); setTimeout(() => controller.abort(), ms); return controller.signal; },
    };
    const fetchStatus = mockComputer(() => Response.json(resultBody({ exit: 0, stdout: probe("RUNNING"), stderr: "" })));
    const controller = new AbortController();
    const pendingRead = background.backgroundStatus(cfg, BOX, { process_id: background.processIdOn(BOX, 41), wait_seconds: 1 }, controller.signal, clock);
    const rejected = expect(pendingRead).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersToNextTimerAsync();
    const reads = () => fetchStatus.mock.calls.filter(([input]) => new URL(String(input)).searchParams.get("Action") === "DescribeInvocationResults").length;
    expect(reads()).toBe(2);
    controller.abort();
    await rejected;
    expect(reads()).toBe(2);
  });

  it.each(["finished", "running", "late", "slow", "timeout", "last_timeout", "not_found", "server_error", "malformed"] as const)("checks a short wait on a controlled clock: %s", async (outcome) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const clock = {
      now: () => Date.now(),
      sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
      timeout: (ms: number) => { const controller = new AbortController(); setTimeout(() => controller.abort(), ms); return controller.signal; },
    };
    const fetchStatus = mockComputer(async (nth, init) => {
      if (nth === 1) return Response.json(resultBody({ exit: 0, stdout: probe("RUNNING", outcome === "server_error" ? "x".repeat(4_001) : "partial"), stderr: "" }));
      if (outcome === "slow") return new Promise((resolve) => setTimeout(() => resolve(Response.json(resultBody({ exit: 0, stdout: probe("EXIT:3", "final"), stderr: "" }))), 400));
      if (outcome === "not_found" || outcome === "server_error") return Response.json({ Code: "Failed" }, { status: outcome === "not_found" ? 404 : 503 });
      if (outcome === "malformed") return Response.json(resultBody({ exit: 0, stdout: "???", stderr: "" }));
      if (outcome !== "timeout" && !(outcome === "last_timeout" && nth === 3)) {
        const running = outcome === "running" || outcome === "last_timeout" || (outcome === "late" && Date.now() < Date.parse("2026-01-01T00:00:00.700Z"));
        return Response.json(resultBody({ exit: 0, stdout: probe(running ? "RUNNING" : "EXIT:3", "final"), stderr: "" }));
      }
      return new Promise<Response>((_resolve, reject) => { init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true }); });
    });
    const processId = background.processIdOn(BOX, 41);
    const pendingRead = background.backgroundStatus(cfg, BOX, { process_id: processId, wait_seconds: 1 }, new AbortController().signal, clock);
    await vi.advanceTimersByTimeAsync(1_000);
    const reads = fetchStatus.mock.calls.filter(([input]) => new URL(String(input)).searchParams.get("Action") === "DescribeInvocationResults").length;
    expect(reads).toBe(outcome === "running" || outcome === "late" || outcome === "last_timeout" ? 3 : 2);
    const raw = await pendingRead;
    const result = json(raw);
    if (outcome === "timeout") {
      expect(result).toMatchObject({ status: "running", exitCode: null, stdout: "partial", observedAt: "2026-01-01T00:00:00.000Z", note: expect.stringContaining("may have changed") });
    } else if (outcome === "last_timeout") {
      expect(result).toMatchObject({ status: "running", exitCode: null, stdout: "final", observedAt: "2026-01-01T00:00:00.500Z", note: expect.stringContaining("may have changed") });
    } else if (outcome === "not_found" || outcome === "server_error" || outcome === "malformed") {
      expect(raw.isError).toBe(true);
      expect(result).toMatchObject({ error: expect.any(String), lastObserved: { processId, status: "running", observedAt: "2026-01-01T00:00:00.000Z", stdout: outcome === "server_error" ? "x".repeat(4_000) : "partial", stderr: "", note: expect.stringContaining("may have changed") } });
      if (outcome === "server_error") expect(result.lastObserved.outputCut).toContain("Only the end");
      if (outcome === "not_found") expect(result.error).toContain("no background command");
      if (outcome === "malformed") expect(result.error).toContain("unreadable answer");
    } else {
      expect(result).toMatchObject({ status: outcome === "running" ? "running" : "finished", exitCode: outcome === "running" ? null : 3, stdout: "final" });
      expect(result.observedAt).toBeUndefined();
    }
  });
});

afterAll(async () => {
  resetAccountComputers();
  vi.unstubAllEnvs();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  calls.length = 0;
  processes.clear();
  hold = false;
  holdStatusAfterFirst = false;
  startReply = undefined;
  statusReply = undefined;
  pending = { exit: 0, stdout: "done\n", stderr: "" };
  servedId = BOX;
  shareAccountComputer("acct_bg", ["bot-a"]);
});

type Result = { isError?: boolean; content: Array<{ type: string; text: string }> };
const json = (result: unknown) => JSON.parse((result as Result).content[0].text);

describe("background commands", () => {
  const call = (name: string, args: unknown, boxId = BOX, budgetMs?: number) => {
    servedId = boxId;
    let gated = 0, checks = 0;
    const done = tools.cloudComputerRpc({ method: "tools/call", params: { name, arguments: args } }, {
      cfg, boxId: () => boxId, signal: new AbortController().signal, ...(budgetMs ? { budgetMs } : {}),
      gate: async () => { gated++; return { held: false }; }, assertActive: () => { checks++; },
    }) as Promise<Result>;
    return { done, gated: () => gated, checks: () => checks };
  };
  const start = async (boxId = BOX) => json(await call("exec", { command: "python3 job.py > out.csv", background: true }, boxId).done).processId as string;

  it("starts a command detached, through the gate, and answers at once with a process id", async () => {
    const started = call("exec", { command: "python3 job.py > out.csv", background: true });
    const result = await started.done;
    expect(result.isError).not.toBe(true);
    expect(json(result)).toMatchObject({ processId: expect.stringMatching(new RegExp(background.PROCESS_ID_PATTERN)), status: "running" });
    expect(json(result).next).toContain("completion will not automatically resume this turn or notify a delegator");
    expect(json(result).next).toContain("use exec_status with wait_seconds in this turn");
    expect([started.gated(), started.checks()]).toEqual([1, 2]);
    expect(commands()).toHaveLength(1);
    expect(commands()[0].instanceId).toBe(BOX);
    expect(commands()[0].command).toContain("exec env -i");
    expect(commands()[0].command).toContain("python3 job.py > out.csv");
    expect(calls.some((entry) => entry.action === "StartInstance" || entry.action === "RunInstances")).toBe(false);
  });

  it("reports a running command, then its exit code and output once it finishes", async () => {
    const processId = await start();
    const process = processes.get(`${BOX}:${processId.split("-")[1]}`)!;
    Object.assign(process, { exitCode: 3, stdout: "rows: 1200\n", stderr: "warning: slow disk\n" });
    expect(json(await call("exec_status", { process_id: processId }).done)).toEqual({ processId, status: "running", exitCode: null, stdout: "rows: 1200\n", stderr: "warning: slow disk\n" });
    const finished = await call("exec_status", { process_id: processId }).done;
    expect(finished.isError).not.toBe(true);
    expect(json(finished)).toEqual({ processId, status: "finished", exitCode: 3, stdout: "rows: 1200\n", stderr: "warning: slow disk\n" });
    expect(statusReads()).toHaveLength(2);
  });

  it.each([0, 3])("keeps one background command through terminal exit %i", async (exitCode) => {
    const processId = await start();
    Object.assign(processes.get(`${BOX}:${processId.split("-")[1]}`)!, { runningFor: 1, exitCode, stdout: "receipt" });
    expect(json(await call("exec_status", { process_id: processId }).done)).toMatchObject({ status: "running", exitCode: null });
    expect(json(await call("exec_status", { process_id: processId, wait_seconds: 1 }).done)).toMatchObject({ status: "finished", exitCode, stdout: "receipt" });
    expect(commands().filter((entry) => entry.command.includes("echo STARTED"))).toHaveLength(1);
  });

  it("waits for the command to finish when asked, polling the computer rather than the bot", async () => {
    const processId = await start();
    Object.assign(processes.get(`${BOX}:${processId.split("-")[1]}`)!, { runningFor: 2, stdout: "loaded\n" });
    expect(json(await call("exec_status", { process_id: processId, wait_seconds: 30 }).done)).toMatchObject({ status: "finished", exitCode: 0, stdout: "loaded\n" });
    expect(statusReads()).toHaveLength(3);
  });

  it("stops waiting when the wait is over and says the command is still running", async () => {
    const processId = await start();
    processes.get(`${BOX}:${processId.split("-")[1]}`)!.runningFor = 100;
    expect(json(await call("exec_status", { process_id: processId, wait_seconds: 3 }).done)).toMatchObject({ status: "running", exitCode: null });
  });

  it("bounds a stalled follow-up status read by the requested wait", async () => {
    const processId = await start();
    processes.get(`${BOX}:${processId.split("-")[1]}`)!.stdout = "partial output";
    holdStatusAfterFirst = true;
    const result = await call("exec_status", { process_id: processId, wait_seconds: 3 }).done;
    expect(result.isError).not.toBe(true);
    expect(json(result)).toMatchObject({ status: "running", stdout: "partial output", observedAt: expect.any(String), note: expect.stringContaining("may have changed") });
    expect(statusReads()).toHaveLength(2);
    server.closeAllConnections();
  });

  it("propagates cancellation during a follow-up status read", async () => {
    const processId = await start();
    holdStatusAfterFirst = true;
    const controller = new AbortController();
    const pendingRead = background.backgroundStatus(cfg, BOX, { process_id: processId, wait_seconds: 1 }, controller.signal);
    await expect.poll(() => statusReads().length).toBe(2);
    controller.abort();
    await expect(pendingRead).rejects.toMatchObject({ name: "AbortError" });
    server.closeAllConnections();
  });

  it("returns only the end of long output, and never half a character", async () => {
    const processId = await start();
    const stdout = "😀".repeat(3_000) + "END", stderr = "e".repeat(5_000) + "LAST";
    Object.assign(processes.get(`${BOX}:${processId.split("-")[1]}`)!, { runningFor: 0, stdout, stderr });
    const status = json(await call("exec_status", { process_id: processId }).done);
    expect(status.stdout).toBe("😀".repeat(1_998) + "END");
    expect(status.stderr).toBe("e".repeat(background.STDERR_TAIL_CHARS - 4) + "LAST");
    expect(status.outputCut).toMatch(/Only the end of the output/);
  });

  it("refuses a process id from another computer without asking either computer", async () => {
    const theirs = await start(OTHER_BOX);
    calls.length = 0;
    const read = call("exec_status", { process_id: theirs });
    const refused = await read.done;
    expect(refused).toEqual({ isError: true, content: [{ type: "text", text: expect.stringContaining("not from this cloud computer") }] });
    expect(read.gated()).toBe(1);
    const forged = `bg-${theirs.split("-")[1]}-00000000`;
    expect((await call("exec_status", { process_id: forged }).done).content[0].text).toContain("not from this cloud computer");
    await expect(background.backgroundStatus(cfg, BOX, { process_id: theirs }, new AbortController().signal)).resolves.toMatchObject({ isError: true });
    expect(calls).toEqual([]);
    expect(json(await call("exec_status", { process_id: theirs }, OTHER_BOX).done)).toMatchObject({ processId: theirs, status: "running" });
  });

  it.each([
    ["a bare number", "exec_status", { process_id: "42" }],
    ["a process id with shell syntax", "exec_status", { process_id: "bg-42-0000000a; reboot" }],
    ["a wait past the cap", "exec_status", { process_id: "bg-42-0000000a", wait_seconds: 61 }],
    ["an extra field", "exec_status", { process_id: "bg-42-0000000a", command: "true" }],
    ["a background flag that is not a boolean", "exec", { command: "true", background: "yes" }],
  ])("refuses %s before the gate or the computer", async (_label, name, args) => {
    const refused = call(name, args);
    expect(await refused.done).toEqual({ isError: true, content: [{ type: "text", text: expect.stringMatching(/input schema/) }] });
    expect(refused.gated()).toBe(0);
    expect(calls).toEqual([]);
  });

  it("says when the computer no longer knows the process, or lost track of it", async () => {
    expect((await call("exec_status", { process_id: background.processIdOn(BOX, 7) }).done).content[0].text).toContain("no background command with that process_id");
    const processId = await start();
    Object.assign(processes.get(`${BOX}:${processId.split("-")[1]}`)!, { runningFor: 0, lost: true, exitCode: null });
    expect(json(await call("exec_status", { process_id: processId }).done)).toMatchObject({ status: "lost", exitCode: null, note: expect.stringContaining("lost track") });
  });

  it("does not start or read a command on a computer that is being deleted", async () => {
    const processId = await start();
    journal.prepareBoatDeletion({ boxId: BOX, name: "account-computer", ownerBotId: null });
    try {
      calls.length = 0;
      await expect(call("exec", { command: "true", background: true }).done).rejects.toMatchObject({ status: 409 });
      await expect(call("exec_status", { process_id: processId }).done).rejects.toMatchObject({ status: 409 });
      expect(calls).toEqual([]);
    } finally { journal.retireBoatDeletion(BOX); }
  });

  it("says a start may have happened when the computer failed mid-way, and never retries it", async () => {
    startReply = { status: 502, body: {} };
    const result = await call("exec", { command: "make all", background: true }).done;
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("may have started");
    startReply = { status: 409, body: {} };
    expect((await call("exec", { command: "make all", background: true }).done).content[0].text).not.toContain("may have started");
    expect(commands()).toHaveLength(2);
  });

  it("reports the result when the computer ran a background command to the end instead", async () => {
    startReply = { status: 200, body: { exitCode: 2, stdout: "x".repeat(5_000), stderr: "boom" } };
    const result = await call("exec", { command: "make all", background: true }).done;
    expect(result.isError).toBe(true);
    expect(json(result)).toMatchObject({ status: "finished", exitCode: 2, stdout: "x".repeat(background.STDOUT_TAIL_CHARS), stderr: "boom", note: expect.stringContaining("to the end") });
    startReply = { status: 200, body: { ok: true } };
    expect((await call("exec", { command: "make all", background: true }).done).content[0].text).toContain("did not say which process it started");
    expect(commands()).toHaveLength(2);
  });

  describe("keeping the computer awake", () => {
    beforeEach(async () => {
      servedId = BOX;
      await background.backgroundCommandRunning(cfg, BOX);
      servedId = OTHER_BOX;
      await background.backgroundCommandRunning(cfg, OTHER_BOX);
      servedId = BOX;
      calls.length = 0;
    });

    it("while a background command runs, and not once it has ended", async () => {
      const processId = await start();
      processes.get(`${BOX}:${processId.split("-")[1]}`)!.runningFor = 2;
      expect(await background.backgroundCommandRunning(cfg, BOX)).toBe(true);
      expect(await background.backgroundCommandRunning(cfg, BOX)).toBe(true);
      expect(await background.backgroundCommandRunning(cfg, OTHER_BOX)).toBe(false);
      expect(await background.backgroundCommandRunning(cfg, BOX)).toBe(false);
      expect(statusReads()).toHaveLength(3);
      calls.length = 0;
      expect(await background.backgroundCommandRunning(cfg, BOX)).toBe(false);
      expect(calls).toEqual([]);
    });

    it("not after exec_status saw the command end", async () => {
      const processId = await start();
      processes.get(`${BOX}:${processId.split("-")[1]}`)!.runningFor = 0;
      expect(json(await call("exec_status", { process_id: processId }).done)).toMatchObject({ status: "finished" });
      calls.length = 0;
      expect(await background.backgroundCommandRunning(cfg, BOX)).toBe(false);
      expect(calls).toEqual([]);
    });

    it("while the computer cannot say, but never past the cap", async () => {
      await start();
      statusReply = { status: 503 };
      expect(await background.backgroundCommandRunning(cfg, BOX)).toBe(true);
      const now = Date.now();
      vi.spyOn(Date, "now").mockReturnValue(now + background.BACKGROUND_KEEPS_AWAKE_MS);
      calls.length = 0;
      expect(await background.backgroundCommandRunning(cfg, BOX)).toBe(false);
      expect(calls).toEqual([]);
    });
  });

  it("tells the bot a plain exec that ran out of time may still be running, and not to repeat it blindly", async () => {
    hold = true;
    const late = await call("exec", { command: "sleep 600" }, BOX, 400).done;
    expect(late).toEqual({ isError: true, content: [{ type: "text", text: background.EXEC_LATE }] });
    expect(background.EXEC_LATE).toMatch(/may still be running.*do not run it again blindly.*background: true.*exec_status/s);
    server.closeAllConnections();
    hold = false;
    pending = { exit: 1, stdout: "", stderr: "", timedOut: true };
    expect(await call("exec", { command: "sleep 600" }).done).toEqual({ isError: true, content: [{ type: "text", text: background.EXEC_LATE }] });
  });

  it("answers a late start or status read with what is safe to do next", async () => {
    hold = true;
    expect((await call("exec", { command: "make all", background: true }, BOX, 300).done).content[0].text).toMatch(/did not confirm the start.*may have started/);
    server.closeAllConnections();
    hold = false;
    hold = true;
    expect((await call("exec_status", { process_id: background.processIdOn(BOX, 41) }, BOX, 300).done).content[0].text).toMatch(/Nothing was changed; call exec_status again/);
    server.closeAllConnections();
    hold = true;
    expect((await call("get_screen_size", {}, BOX, 300).done).content[0].text).toBe(tools.CLOUD_COMPUTER_LATE);
    server.closeAllConnections();
  });
});
