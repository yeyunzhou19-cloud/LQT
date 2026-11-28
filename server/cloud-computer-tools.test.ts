// A loopback ECS stands in for the account computer. Commands run only after the signed-in account resolves to that instance.
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAccountComputers, shareAccountComputer } from "./account-computer.ts";
import { setComputerUseDecider } from "./computer-use.ts";
import type { AppConfig } from "./config.ts";
import { CLOUD_DELETE_HOLD_MS } from "./cloud-computer-delete.ts";
import { COMPUTER_PROXY_TIMEOUT_MS, HARNESS_CALL_BUDGET_MS } from "./harness-budget.ts";

const jpeg = "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD8qqKKKAP/2Q==";
let server: Server;
let tools: typeof import("./cloud-computer-tools.ts");
let holdCommand = false;
let commandStarted: (() => void) | undefined;
let instanceId = "bx_23456789";
const calls: Array<{ action: string; instanceId: string | null; command: string }> = [];
const cfg: AppConfig = {} as AppConfig;
const commands = () => calls.filter((call) => call.action === "RunCommand");

function answer(res: import("node:http").ServerResponse, body: unknown) {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const action = url.searchParams.get("Action") ?? "";
    const command = Buffer.from(url.searchParams.get("CommandContent") ?? "", "base64").toString("utf8");
    calls.push({ action, instanceId: url.searchParams.get("InstanceId") ?? url.searchParams.get("InstanceId.1"), command });
    if (action === "DescribeInstances") {
      answer(res, { Instances: { Instance: [{ InstanceId: instanceId, InstanceName: url.searchParams.get("InstanceName"), Status: "Running", PublicIpAddress: { IpAddress: ["203.0.113.10"] } }] } });
      return;
    }
    if (action === "RunCommand") {
      commandStarted?.();
      if (holdCommand) return;
      answer(res, { InvokeId: "inv-tools" });
      return;
    }
    if (action === "DescribeInvocationResults") {
      const shot = calls.some((call) => call.command.includes("ogb-panel"));
      const stdout = shot ? `captured${jpeg}` : "ok\n";
      answer(res, { Invocation: { InvocationResults: { InvocationResult: [{ InvocationStatus: "Success", ExitCode: 0, Output: Buffer.from(stdout).toString("base64") }] } } });
      return;
    }
    res.writeHead(404);
    res.end();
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
  tools = await import("./cloud-computer-tools.ts");
});
beforeEach(() => {
  calls.length = 0;
  holdCommand = false;
  commandStarted = undefined;
  instanceId = "bx_23456789";
  resetAccountComputers();
  shareAccountComputer("acct_tools", ["bot-a"]);
});
afterAll(async () => {
  resetAccountComputers();
  vi.unstubAllEnvs();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const rpc = (request: unknown, gate: { held: boolean; reason?: "person"; blockedReason?: string } = { held: false }, signal = new AbortController().signal, extra: { confirmDelete?: (command: string, signal: AbortSignal) => Promise<boolean> } = {}) => {
  let gated = 0;
  let checks = 0;
  const done = tools.cloudComputerRpc(request as never, {
    cfg, boxId: () => instanceId, signal,
    gate: async () => { gated++; return gate; },
    assertActive: () => { checks++; },
    ...extra,
  });
  return { done, gated: () => gated, checks: () => checks };
};

describe("cloud computer tools", () => {
  it("lists the same fourteen tools for every engine", async () => {
    const listed = await rpc({ method: "tools/list", params: {} }).done as { tools: Array<{ name: string; description: string; inputSchema: { properties: Record<string, { description?: string }> } }> };
    expect(listed.tools.map(tool => tool.name)).toEqual([
      "screenshot", "use_screen", "get_screen_size", "click", "move", "drag", "type_text", "key_press", "scroll", "open_url", "exec", "exec_status",
      "copy_from_computer", "copy_to_computer",
    ]);
    expect(calls).toEqual([]);
    const exec = listed.tools.find(tool => tool.name === "exec")!;
    expect(exec.description).toContain("Completion does not automatically resume this turn or notify a delegator");
    expect(exec.description).toContain("use exec_status with wait_seconds in this turn");
    expect(exec.description).toContain("check its exit code and output");
    expect(exec.description).toContain("report the work as unfinished with the process_id");
    const status = listed.tools.find(tool => tool.name === "exec_status")!;
    expect(status.inputSchema.properties.wait_seconds.description).toContain("A running result can arrive before the full interval");
  });

  it.each([
    ["click", { x: 3, y: 4, button: "right", count: 2 }, "click --repeat 2 --delay 100 3"],
    ["move", { x: 7, y: 8 }, "mousemove --sync 7 8"],
    ["drag", { x: 1, y: 2, to_x: 3, to_y: 4 }, "mousedown 1 mousemove --sync 3 4 mouseup 1"],
    ["scroll", { x: 4, y: 3, direction: "down", amount: 2 }, "click --repeat 2 --delay 80 5"],
    ["key_press", { key: "ctrl+l" }, "key --clearmodifiers"],
    ["type_text", { text: "Unicode: 日本語 ' $(echo unsafe)" }, "base64 -d | xclip"],
    ["open_url", { url: "https://example.com/?a='&b=2" }, "xdg-open"],
    ["exec", { command: "printf hello" }, "printf hello"],
    ["get_screen_size", {}, "getdisplaygeometry"],
  ] as const)("runs %s on the signed-in account's computer", async (name, args, expected) => {
    const call = rpc({ method: "tools/call", params: { name, arguments: args } });
    const result = await call.done as { isError?: boolean; content: Array<{ text?: string }> };
    expect(result.isError).not.toBe(true);
    if (name === "open_url") expect(result.content[0].text).toContain("Page loading is not confirmed");
    expect(call.gated()).toBe(1);
    expect(call.checks()).toBe(2);
    expect(commands()).toHaveLength(1);
    expect(commands()[0].instanceId).toBe("bx_23456789");
    expect(commands()[0].command).toContain("exec env -i");
    expect(commands()[0].command).toContain(expected);
    expect(commands()[0].command).not.toContain("test-secret");
    expect(calls.some((entry) => entry.action === "StartInstance" || entry.action === "RunInstances")).toBe(false);
    if (name === "type_text") expect(commands()[0].command).not.toContain("$(echo unsafe)");
  });

  it("returns native-size screenshots as MCP images", async () => {
    const result = await rpc({ method: "tools/call", params: { name: "screenshot", arguments: {} } }).done;
    expect(result).toEqual({ content: [{ type: "image", mimeType: "image/jpeg", data: Buffer.from(jpeg, "base64").toString("base64") }] });
    expect(commands()[0].command).toContain("ogb-panel.jpg.model.jpg");
    expect(commands()[0].command).not.toContain("-resize");
    expect(commands()[0].instanceId).toBe(instanceId);
  });

  it.each([
    ["a shell fragment in a coordinate", "click", { x: "1; touch marker", y: 4 }],
    ["a file URL", "open_url", { url: "file:///etc/passwd" }],
    ["an extra field", "move", { x: 1, y: 2, after: "rm -rf /" }],
    ["a key with shell syntax", "key_press", { key: "a; reboot" }],
    ["an unknown tool", "computer_exec", { command: "true" }],
    ["non-object arguments", "exec", "true"],
  ])("refuses %s before the control gate or the computer", async (_label, name, args) => {
    const call = rpc({ method: "tools/call", params: { name, arguments: args } });
    const result = await call.done as { isError?: boolean; content: Array<{ text: string }> };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/input schema|Unknown cloud computer tool/);
    expect(call.gated()).toBe(0);
    expect(calls).toHaveLength(0);
    await expect(tools.runCloudComputerTool(cfg, "bx_23456789", name, args as never, new AbortController().signal))
      .resolves.toMatchObject({ isError: true });
    expect(calls).toHaveLength(0);
  });

  it("never opens Reddit in the cloud computer's browser, and says why, before the control gate or the computer", async () => {
    const { REDDIT_REFUSAL } = await import("./browser/egress/reddit.ts");
    for (const url of ["https://www.reddit.com/r/test/", "http://old.reddit.com/", "https://i.redd.it/a.png", "https://reddit.app.link/x", "https://WWW.REDDIT.COM./"]) {
      const call = rpc({ method: "tools/call", params: { name: "open_url", arguments: { url } } });
      expect(await call.done, url).toEqual({ isError: true, content: [{ type: "text", text: REDDIT_REFUSAL }] });
      expect(call.gated()).toBe(0);
      await expect(tools.runCloudComputerTool(cfg, "bx_23456789", "open_url", { url }, new AbortController().signal))
        .resolves.toEqual({ isError: true, content: [{ type: "text", text: REDDIT_REFUSAL }] });
    }
    expect(calls).toHaveLength(0);
    await tools.runCloudComputerTool(cfg, "bx_23456789", "open_url", { url: "https://notreddit.com/" }, new AbortController().signal);
    expect(commands()[0].command).toMatch(/xdg-open .*https:\/\/notreddit\.com\//);
  });

  it.each([
    ["a person holds control", { held: true, reason: "person" as const }, "A person has taken control of this computer"],
    ["another thread owns the seat", { held: true, blockedReason: "Another thread is using this computer." }, "Another thread is using this computer."],
    ["the hold has no reason", { held: true }, "could not confirm that this computer is free"],
  ])("performs nothing on the computer when %s", async (_label, gate, text) => {
    const call = rpc({ method: "tools/call", params: { name: "click", arguments: { x: 3, y: 4 } } }, gate);
    const result = await call.done as { isError?: boolean; content: Array<{ text: string }> };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain(text);
    expect(calls).toHaveLength(0);
  });

  it("acts on the computer the gate started, read only once the gate let the call through", async () => {
    let started: string | undefined;
    const result = await tools.cloudComputerRpc({ method: "tools/call", params: { name: "get_screen_size", arguments: {} } }, {
      cfg, boxId: () => started, signal: new AbortController().signal,
      gate: async () => { started = instanceId = "bx_3456789a"; return { held: false }; }, assertActive: () => {},
    }) as { isError?: boolean };
    expect(result.isError).not.toBe(true);
    expect(commands().map((entry) => entry.instanceId)).toEqual(["bx_3456789a"]);
  });

  it("performs nothing when the gate let a call through and no computer landed", async () => {
    const result = await tools.cloudComputerRpc({ method: "tools/call", params: { name: "exec", arguments: { command: "true" } } }, {
      cfg, boxId: () => null, signal: new AbortController().signal, gate: async () => ({ held: false }), assertActive: () => {},
    }) as { isError?: boolean; content: Array<{ text: string }> };
    expect(result).toEqual({ isError: true, content: [{ type: "text", text: tools.CLOUD_COMPUTER_NOT_READY }] });
    expect(calls).toHaveLength(0);
  });

  it("stops when the turn's capability is gone, before and after the computer acts", async () => {
    const expired = () => { throw Object.assign(new Error("the internal turn capability has expired"), { status: 401 }); };
    await expect(tools.cloudComputerRpc({ method: "tools/list" }, {
      cfg, boxId: () => "bx_23456789", signal: new AbortController().signal, gate: async () => ({ held: false }), assertActive: expired,
    })).rejects.toThrow("expired");
    await expect(tools.cloudComputerRpc({ method: "tools/call", params: { name: "exec", arguments: { command: "true" } } }, {
      cfg, boxId: () => "bx_23456789", signal: new AbortController().signal, gate: async () => ({ held: false }), assertActive: expired,
    })).rejects.toThrow("expired");
    expect(calls).toHaveLength(0);
    await expect(rpc({ method: "resources/read" }).done).rejects.toMatchObject({ status: 400 });
  });

  it("answers a call the gate refused with the refusal, even when the turn ended while it waited", async () => {
    const ended = () => { throw Object.assign(new Error("This bot turn has already ended"), { status: 401 }); };
    const blockedReason = "The cloud computer could not be started: the cloud computer didn't start in time. This call was not performed.";
    const result = await tools.cloudComputerRpc({ method: "tools/call", params: { name: "screenshot", arguments: {} } }, {
      cfg, boxId: () => null, signal: new AbortController().signal, gate: async () => ({ held: true, blockedReason }), assertActive: ended,
    });
    expect(result).toEqual({ isError: true, content: [{ type: "text", text: expect.stringContaining(blockedReason) }] });
    expect(calls).toHaveLength(0);
  });

  it("aborts an in-flight computer command without retrying it", async () => {
    holdCommand = true;
    const started = new Promise<void>((resolve) => { commandStarted = resolve; });
    const abort = new AbortController();
    const running = rpc({ method: "tools/call", params: { name: "exec", arguments: { command: "printf fixture" } } }, { held: false }, abort.signal).done;
    const rejected = expect(running).rejects.toThrow();
    await started;
    abort.abort();
    await rejected;
    expect(commands()).toHaveLength(1);
    server.closeAllConnections();
  });

  it("answers within its call budget, the gate's wait included, when the computer holds a command", async () => {
    holdCommand = true;
    const started = Date.now();
    const result = await tools.cloudComputerRpc({ method: "tools/call", params: { name: "exec", arguments: { command: "sleep 600" } } }, {
      cfg, boxId: () => "bx_23456789", signal: new AbortController().signal, budgetMs: 600, assertActive: () => {},
      gate: async () => { await new Promise(resolve => setTimeout(resolve, 300)); return { held: false }; },
    });
    expect(result).toEqual({ isError: true, content: [{ type: "text", text: (await import("./cloud-computer-background.ts")).EXEC_LATE }] });
    expect(Date.now() - started).toBeGreaterThanOrEqual(550);
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(commands()).toHaveLength(1);
    server.closeAllConnections();
  });

  it("does not click when no screen decider is installed", async () => {
    setComputerUseDecider(null);
    const result = await rpc({ method: "tools/call", params: { name: "use_screen", arguments: { instruction: "open the mail" } } }).done as { isError?: boolean; content: Array<{ text?: string }> };
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("没有点击");
    expect(commands()).toEqual([]);
  });

  it("clicks through the existing computer tool after one screen decision", async () => {
    let step = 0;
    setComputerUseDecider(async () => {
      step += 1;
      return step === 1
        ? { type: "click", x: 3, y: 4, button: "left", password: false }
        : { type: "done", summary: "pressed", password: false };
    });
    try {
      const result = await rpc({ method: "tools/call", params: { name: "use_screen", arguments: { instruction: "press the button" } } }).done as { isError?: boolean; content: Array<{ text?: string }> };
      expect(result.isError).not.toBe(true);
      expect(result.content[0]?.text).toContain("pressed");
      expect(commands().some((call) => call.command.includes("click"))).toBe(true);
    } finally {
      setComputerUseDecider(null);
    }
  });

  it("does not type into a password box the decision marks", async () => {
    setComputerUseDecider(async () => ({ type: "type_text", text: "secret", password: true }));
    try {
      const result = await rpc({ method: "tools/call", params: { name: "use_screen", arguments: { instruction: "sign in" } } }).done as { content: Array<{ text?: string }> };
      expect(result.content[0]?.text).toContain("fill_login");
      expect(commands().some((call) => call.command.includes("xclip"))).toBe(false);
    } finally {
      setComputerUseDecider(null);
    }
  });

  it("does not run a delete on the cloud computer", async () => {
    const result = await rpc({ method: "tools/call", params: { name: "exec", arguments: { command: "rm -rf /tmp/notes" } } }).done as { isError?: boolean; content: Array<{ text?: string }> };
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("点头");
    expect(commands()).toEqual([]);
  });

  it("keeps a delete's wait under the computer proxy and longer than an ordinary call", () => {
    const budget = tools.cloudComputerExecBudgetMs("exec", { command: "rm /tmp/notes" });
    expect(budget).toBeGreaterThan(HARNESS_CALL_BUDGET_MS);
    expect(budget).toBeGreaterThan(CLOUD_DELETE_HOLD_MS);
    expect(budget).toBeLessThan(COMPUTER_PROXY_TIMEOUT_MS);
    expect(tools.cloudComputerExecBudgetMs("exec", { command: "true" })).toBe(HARNESS_CALL_BUDGET_MS);
  });

  it("runs a cloud delete only after the nod, including a background delete", async () => {
    const refused = await rpc({ method: "tools/call", params: { name: "exec", arguments: { command: "rm /tmp/notes" } } }, { held: false }, new AbortController().signal, {
      confirmDelete: async () => false,
    }).done as { isError?: boolean; content: Array<{ text?: string }> };
    expect(refused.isError).toBe(true);
    expect(refused.content[0]?.text).toContain("点头");
    expect(commands()).toEqual([]);

    const allowed = await rpc({ method: "tools/call", params: { name: "exec", arguments: { command: "rm /tmp/notes" } } }, { held: false }, new AbortController().signal, {
      confirmDelete: async (command) => {
        expect(commands()).toEqual([]);
        expect(command).toBe("rm /tmp/notes");
        return true;
      },
    }).done as { isError?: boolean };
    expect(allowed.isError).not.toBe(true);
    expect(commands().some((call) => call.command.includes("rm /tmp/notes"))).toBe(true);

    calls.length = 0;
    const background = await rpc({ method: "tools/call", params: { name: "exec", arguments: { command: "rm /tmp/notes", background: true } } }, { held: false }, new AbortController().signal, {
      confirmDelete: async () => {
        expect(commands()).toEqual([]);
        return true;
      },
    }).done as { isError?: boolean };
    expect(background.isError).not.toBe(true);
    expect(commands().some((call) => call.command.includes("rm /tmp/notes"))).toBe(true);
  });

  it("does not run a delete after the call is aborted", async () => {
    const controller = new AbortController();
    const result = await rpc({ method: "tools/call", params: { name: "exec", arguments: { command: "rm /tmp/notes" } } }, { held: false }, controller.signal, {
      confirmDelete: async (_command, signal) => {
        controller.abort();
        return signal.aborted ? false : true;
      },
    }).done as { isError?: boolean; content: Array<{ text?: string }> };
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("点头");
    expect(commands()).toEqual([]);
  });
});
