// Copies go through the account computer's command channel. The working folder's path checks still happen before any request.
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAccountComputers, shareAccountComputer } from "./account-computer.ts";
import type { AppConfig } from "./config.ts";

const BOX = "bx_23456789";
const MiB = 1024 * 1024;
let server: Server;
let files: typeof import("./cloud-computer-files.ts");
let tools: typeof import("./cloud-computer-tools.ts");
let journal: typeof import("./boat-delete-journal.ts");
const calls: Array<{ action: string; command: string }> = [];
const disk = new Map<string, { bytes: Buffer; reportedSize?: number }>();
const staging = new Map<string, Buffer>();
let duringRead: (() => void) | undefined;
let stall: Promise<void> | undefined;
let root: string;
let folder: string;
let outside: string;
const own: AppConfig = {} as AppConfig;
const signal = () => new AbortController().signal;
const commands = () => calls.filter((call) => call.action === "RunCommand");

function apply(command: string): { exit: number; stdout: string } {
  const stat = /stat -c %s '([^']*)'/.exec(command);
  if (stat && !command.includes("base64 -d")) {
    const file = disk.get(stat[1]);
    if (!file) return { exit: 1, stdout: "" };
    return { exit: 0, stdout: `${file.reportedSize ?? file.bytes.length}\n` };
  }
  const read = /tail -c \+(\d+) '([^']*)' \| head -c (\d+)/.exec(command);
  if (read) {
    duringRead?.();
    const file = disk.get(read[2]);
    if (!file) return { exit: 1, stdout: "" };
    const start = Number(read[1]) - 1;
    return { exit: 0, stdout: file.bytes.subarray(start, start + Number(read[3])).toString("base64") };
  }
  if (command.includes("base64 -d") || command.includes("echo WROTE")) {
    const trunc = /: > '([^']*)'/.exec(command);
    if (trunc) staging.set(trunc[1], Buffer.alloc(0));
    const append = /printf %s '([A-Za-z0-9+/=]*)' \| base64 -d >> '([^']*)'/.exec(command);
    if (append) staging.set(append[2], Buffer.concat([staging.get(append[2]) ?? Buffer.alloc(0), Buffer.from(append[1], "base64")]));
    const moved = /mv '([^']*)' '([^']*)'/.exec(command);
    if (moved) {
      disk.set(moved[2], { bytes: staging.get(moved[1]) ?? Buffer.alloc(0) });
      staging.delete(moved[1]);
    }
    return { exit: 0, stdout: command.includes("echo WROTE") ? "WROTE\n" : "" };
  }
  return { exit: 1, stdout: "" };
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const action = url.searchParams.get("Action") ?? "";
    const command = Buffer.from(url.searchParams.get("CommandContent") ?? "", "base64").toString("utf8");
    calls.push({ action, command });
    const send = (body: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (action === "DescribeInstances") {
      send({ Instances: { Instance: [{ InstanceId: BOX, InstanceName: url.searchParams.get("InstanceName"), Status: "Running", PublicIpAddress: { IpAddress: ["203.0.113.10"] } }] } });
      return;
    }
    if (action === "RunCommand") {
      await stall;
      const ran = apply(command);
      send({ InvokeId: "inv-copy" });
      (server as Server & { last?: { exit: number; stdout: string } }).last = ran;
      return;
    }
    if (action === "DescribeInvocationResults") {
      const ran = (server as Server & { last?: { exit: number; stdout: string } }).last ?? { exit: 1, stdout: "" };
      send({ Invocation: { InvocationResults: { InvocationResult: [{ InvocationStatus: ran.exit === 0 ? "Success" : "Failed", ExitCode: ran.exit, Output: Buffer.from(ran.stdout).toString("base64") }] } } });
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture did not bind");
  vi.stubEnv("LINGQITU_ALIYUN_ACCESS_KEY_ID", "LTAI-test");
  vi.stubEnv("LINGQITU_ALIYUN_ACCESS_KEY_SECRET", "test-secret");
  vi.stubEnv("LINGQITU_ALIYUN_IMAGE_ID", "m-desktop");
  vi.stubEnv("LINGQITU_ALIYUN_INSTANCE_TYPE", "ecs.e-c1m2.large");
  vi.stubEnv("LINGQITU_ALIYUN_VSWITCH_ID", "vsw-1");
  vi.stubEnv("LINGQITU_ALIYUN_SECURITY_GROUP_ID", "sg-1");
  vi.stubEnv("LINGQITU_ALIYUN_ECS_ENDPOINT", `http://127.0.0.1:${address.port}`);
  files = await import("./cloud-computer-files.ts");
  tools = await import("./cloud-computer-tools.ts");
  journal = await import("./boat-delete-journal.ts");
});
beforeEach(() => {
  calls.length = 0;
  disk.clear();
  staging.clear();
  duringRead = undefined;
  stall = undefined;
  resetAccountComputers();
  shareAccountComputer("acct_files", ["bot-a"]);
  root = mkdtempSync(join(tmpdir(), "lingqitu-computer-files-"));
  folder = join(root, "folder");
  outside = join(root, "outside");
  mkdirSync(folder);
  mkdirSync(outside);
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });
afterAll(async () => {
  resetAccountComputers();
  vi.unstubAllEnvs();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const leftovers = (dir = folder) => readdirSync(dir, { recursive: true }).map(String).filter((name) => name.endsWith(".part"));
const plenty = { freeBytes: () => 64 * 1024 * MiB };
const from = (path: string, to?: string, options: Parameters<typeof files.copyFromComputer>[5] = plenty) =>
  files.copyFromComputer(own, BOX, folder, { path, ...(to === undefined ? {} : { to }) }, signal(), options);
const to = (fromPath: string, path: string) => files.copyToComputer(own, BOX, folder, { from: fromPath, path }, signal());

describe("copy_from_computer", () => {
  it("reads the file from the account computer and lands it in the working folder", async () => {
    disk.set("/home/user/out/result.json", { bytes: Buffer.from('{"rows":3}') });
    await expect(from("/home/user/out/result.json")).resolves.toEqual({ path: "result.json", bytes: 10 });
    expect(readFileSync(join(folder, "result.json"), "utf8")).toBe('{"rows":3}');
    expect(commands().some((call) => call.command.includes("/home/user/out/result.json"))).toBe(true);
    expect(calls.some((call) => call.action === "RunInstances" || call.action === "StartInstance")).toBe(false);
    await expect(from("/home/user/out/result.json", "data/2026/rows.json")).resolves.toEqual({ path: join("data", "2026", "rows.json"), bytes: 10 });
    expect(readFileSync(join(folder, "data", "2026", "rows.json"), "utf8")).toBe('{"rows":3}');
  });

  it("writes a file in parts and removes the part when the destination is no longer safe", async () => {
    disk.set("/tmp/big.bin", { bytes: Buffer.alloc(20 * 1024, 7) });
    let sawPart = false;
    duringRead = () => { sawPart = leftovers().length > 0; };
    await expect(from("/tmp/big.bin")).resolves.toEqual({ path: "big.bin", bytes: 20 * 1024 });
    expect(sawPart).toBe(true);
    expect(readFileSync(join(folder, "big.bin")).equals(Buffer.alloc(20 * 1024, 7))).toBe(true);
    expect(commands().filter((call) => call.command.includes("tail -c")).length).toBeGreaterThan(1);
    expect(leftovers()).toEqual([]);
  });

  it("replaces a file already there, and a link there is replaced rather than followed", async () => {
    disk.set("/tmp/a.csv", { bytes: Buffer.from("new") });
    writeFileSync(join(folder, "a.csv"), "old");
    symlinkSync(join(outside, "missing.csv"), join(folder, "dangling.csv"));
    await from("/tmp/a.csv");
    expect(readFileSync(join(folder, "a.csv"), "utf8")).toBe("new");
    await expect(from("/tmp/a.csv", "dangling.csv")).resolves.toMatchObject({ bytes: 3 });
    expect(existsSync(join(outside, "missing.csv"))).toBe(false);
    expect(readFileSync(join(folder, "dangling.csv"), "utf8")).toBe("new");
    expect(leftovers()).toEqual([]);
  });

  it.each([
    ["a parent step", "../escaped.json", /without "\.\."/],
    ["a parent step further in", "data/../../escaped.json", /without "\.\."/],
    ["an absolute path", "/etc/escaped.json", /relative to your working folder/],
    ["a Windows absolute path", "C:\\escaped.json", /relative to your working folder/],
    ["the folder itself", ".", /not the folder itself/],
    ["the secret folder", ".lingqitu-secrets/token.txt", /holds a secret/],
  ])("refuses %s before asking the computer", async (_label, place, message) => {
    disk.set("/tmp/x", { bytes: Buffer.from("x") });
    expect(await from("/tmp/x", place)).toEqual({ error: expect.stringMatching(message) });
    expect(calls).toEqual([]);
    expect(existsSync(join(root, "escaped.json"))).toBe(false);
  });

  it("refuses a link that leads out of the folder, to a folder or to a file", async () => {
    disk.set("/tmp/x", { bytes: Buffer.from("x") });
    symlinkSync(outside, join(folder, "linked"));
    writeFileSync(join(outside, "file.txt"), "untouched");
    symlinkSync(join(outside, "file.txt"), join(folder, "file.txt"));
    for (const place of ["linked/escaped.json", "linked/deeper/escaped.json", "file.txt"]) {
      expect(await from("/tmp/x", place)).toEqual({ error: `${place} leads outside your working folder.` });
    }
    expect(readdirSync(outside)).toEqual(["file.txt"]);
    expect(readFileSync(join(outside, "file.txt"), "utf8")).toBe("untouched");
    expect(calls).toEqual([]);
  });

  it("refuses a link made while the file was on its way, a dangling one, and a folder in the file's place", async () => {
    disk.set("/tmp/x", { bytes: Buffer.from("x") });
    duringRead = () => symlinkSync(outside, join(folder, "late"));
    expect(await from("/tmp/x", "late/escaped.json")).toEqual({ error: "late/escaped.json leads outside your working folder." });
    duringRead = undefined;
    symlinkSync(join(outside, "not-yet"), join(folder, "dangling"));
    expect(await from("/tmp/x", "dangling/escaped.json")).toEqual({ error: "dangling/escaped.json cannot be made in your working folder." });
    mkdirSync(join(folder, "taken"));
    expect(await from("/tmp/x", "taken")).toEqual({ error: "taken is a folder in your working folder; name a file instead." });
    expect(readdirSync(outside)).toEqual([]);
    expect(leftovers()).toEqual([]);
  });

  it("refuses a file that would not fit on the disk, or is over 2 GiB", async () => {
    disk.set("/tmp/declared.bin", { bytes: Buffer.alloc(2 * MiB) });
    disk.set("/tmp/huge.bin", { bytes: Buffer.alloc(16), reportedSize: 2 * 1024 * MiB + 1 });
    expect(await from("/tmp/declared.bin", undefined, { freeBytes: () => 200 * MiB })).toEqual({
      error: "Not enough space for /tmp/declared.bin: it needs 2.0 MiB with 256.0 MiB kept free, and the working folder's disk has 200.0 MiB free.",
    });
    expect(await from("/tmp/huge.bin")).toEqual({ error: expect.stringMatching(/^\/tmp\/huge\.bin is 2\.0 GiB; a copy moves at most 2 GiB\./) });
    expect(readdirSync(folder)).toEqual([]);
    expect(commands().every((call) => call.command.startsWith("stat "))).toBe(true);
  });

  it("says a missing file is not on the computer, and refuses a path outside its home and temporary folders", async () => {
    expect(await from("/tmp/missing.txt")).toEqual({ error: "/tmp/missing.txt is not on the cloud computer." });
    calls.length = 0;
    expect(await from("/etc/passwd")).toEqual({ error: "/etc/passwd is not on the cloud computer." });
    expect(calls).toEqual([]);
  });
});

describe("copy_to_computer", () => {
  it("sends the file in parts and replaces the computer's file only at the end", async () => {
    const bytes = Buffer.alloc(20 * 1024, 4);
    writeFileSync(join(folder, "big.bin"), bytes);
    await expect(to("big.bin", "/tmp/big.bin")).resolves.toEqual({ path: "/tmp/big.bin", bytes: bytes.length });
    expect(disk.get("/tmp/big.bin")?.bytes.equals(bytes)).toBe(true);
    expect(commands().filter((call) => call.command.includes("base64 -d")).length).toBeGreaterThan(1);
    expect(calls.some((call) => call.action === "StartInstance" || call.action === "RunInstances")).toBe(false);
  });

  it("refuses a file over 2 GiB before asking the computer, saying the limit", async () => {
    const file = join(folder, "huge.bin");
    closeSync(openSync(file, "w"));
    truncateSync(file, 2 * 1024 * MiB + 1);
    expect(await to("huge.bin", "/tmp/huge.bin")).toEqual({ error: expect.stringMatching(/^huge\.bin is 2\.0 GiB; a copy moves at most 2 GiB\./) });
    expect(calls).toEqual([]);
  });

  it("reads nothing outside the folder, under its secret folder, or that is not a file", async () => {
    writeFileSync(join(outside, "secret.txt"), "private");
    symlinkSync(join(outside, "secret.txt"), join(folder, "linked.txt"));
    symlinkSync(outside, join(folder, "linked"));
    mkdirSync(join(folder, ".lingqitu-secrets"));
    writeFileSync(join(folder, ".lingqitu-secrets", "token"), "secret");
    mkdirSync(join(folder, "dir"));
    for (const [source, message] of [
      ["../outside/secret.txt", /without "\.\."/],
      [join(outside, "secret.txt"), /relative to your working folder/],
      ["linked.txt", /leads outside/],
      ["linked/secret.txt", /leads outside/],
      [".lingqitu-secrets/token", /holds a secret/],
      ["dir", /is not a file/],
      ["missing.txt", /is not in your working folder/],
    ] as const) {
      expect(await to(source, "/tmp/x"), source).toEqual({ error: expect.stringMatching(message) });
    }
    expect(calls).toEqual([]);
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("private");
  });
});

describe("as cloud computer tools", () => {
  const rpc = (name: string, args: unknown, options: { folderOf?: () => string | null | undefined; budgetMs?: number } = {}) => {
    let gated = 0;
    const done = tools.cloudComputerRpc({ method: "tools/call", params: { name, arguments: args } }, {
      cfg: own, boxId: () => BOX, folder: options.folderOf ?? (() => folder), signal: signal(), budgetMs: options.budgetMs,
      gate: async () => { gated++; return { held: false }; }, assertActive: () => {},
    }) as Promise<{ isError?: boolean; content: Array<{ text: string }> }>;
    return { done, gated: () => gated };
  };

  it("lists both copies, and runs them after the control gate", async () => {
    const listed = await tools.cloudComputerRpc({ method: "tools/list" }, { cfg: own, boxId: () => BOX, signal: signal(), gate: async () => ({ held: false }), assertActive: () => {} });
    expect(("tools" in listed ? listed.tools : []).map((tool) => tool.name).slice(-2)).toEqual(["copy_from_computer", "copy_to_computer"]);
    disk.set("/tmp/a.txt", { bytes: Buffer.from("abc") });
    const call = rpc("copy_from_computer", { path: "/tmp/a.txt" });
    expect(await call.done).toEqual({ content: [{ type: "text", text: JSON.stringify({ path: "a.txt", bytes: 3 }) }] });
    expect(call.gated()).toBe(1);
  });

  it("stops a copy that outlasts its budget, says nothing changed, and leaves nothing behind", async () => {
    disk.set("/tmp/slow.bin", { bytes: Buffer.alloc(MiB) });
    writeFileSync(join(folder, "slow.txt"), "slow");
    let release!: () => void;
    stall = new Promise((resolve) => { release = resolve; });
    for (const [name, args] of [["copy_from_computer", { path: "/tmp/slow.bin" }], ["copy_to_computer", { from: "slow.txt", path: "/tmp/slow.txt" }]] as const) {
      expect(await rpc(name, args, { budgetMs: 300 }).done).toEqual({ isError: true, content: [{ type: "text", text: tools.CLOUD_COMPUTER_COPY_LATE }] });
    }
    release();
    expect(leftovers()).toEqual([]);
    expect(existsSync(join(folder, "slow.bin"))).toBe(false);
  });

  it("gives copies nine minutes, and every other call two", async () => {
    const { COMPUTER_COPY_BUDGET_MS, COMPUTER_PROXY_TIMEOUT_MS, HARNESS_CALL_BUDGET_MS, HARNESS_PROXY_TIMEOUTS_MS } = await import("./harness-budget.ts");
    expect([COMPUTER_COPY_BUDGET_MS, HARNESS_CALL_BUDGET_MS]).toEqual([540_000, 120_000]);
    expect(["copy_from_computer", "copy_to_computer", "exec", "screenshot"].map(tools.cloudComputerCallBudgetMs)).toEqual([540_000, 540_000, 120_000, 120_000]);
    expect(HARNESS_PROXY_TIMEOUTS_MS.computer).toBe(COMPUTER_PROXY_TIMEOUT_MS);
    expect(COMPUTER_PROXY_TIMEOUT_MS).toBeGreaterThan(COMPUTER_COPY_BUDGET_MS);
  });

  it.each([
    ["no path", "copy_from_computer", {}],
    ["an extra field", "copy_from_computer", { path: "/tmp/a", overwrite: false }],
    ["no destination", "copy_to_computer", { from: "a.txt" }],
  ])("refuses %s before the gate", async (_label, name, args) => {
    const call = rpc(name, args);
    expect(await call.done).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("input schema") }] });
    expect(call.gated()).toBe(0);
    expect(calls).toEqual([]);
  });

  it("copies nothing when the turn has no working folder", async () => {
    expect(await rpc("copy_to_computer", { from: "a.txt", path: "/tmp/a" }, { folderOf: () => undefined }).done)
      .toEqual({ isError: true, content: [{ type: "text", text: "This turn has no working folder to copy into or out of." }] });
    expect(calls).toEqual([]);
  });

  it("touches no computer that is being deleted", async () => {
    journal.prepareBoatDeletion({ boxId: "bx_3456789a", name: "ogb-bot-abc123", ownerBotId: "bot-1" });
    writeFileSync(join(folder, "a.txt"), "a");
    try {
      await expect(files.copyFromComputer(own, "bx_3456789a", folder, { path: "/tmp/a" }, signal())).rejects.toThrow(/being deleted/);
      await expect(files.copyToComputer(own, "bx_3456789a", folder, { from: "a.txt", path: "/tmp/a" }, signal())).rejects.toThrow(/being deleted/);
      expect(calls).toEqual([]);
    } finally {
      journal.retireBoatDeletion("bx_3456789a");
    }
  });
});
