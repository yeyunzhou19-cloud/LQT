/** In-memory Aliyun ECS RPC double plus the 灵启途 sign-in/quota double, for e2e tests that boot
 * the real desktop server against the account-computer provider (server/aliyun-computer.ts →
 * commercial/aliyun-computer.mjs). The ECS double speaks the exact response shapes the client
 * parses: instances listed by exact InstanceName, `Code` in the body means provider failure,
 * command output is base64, and RunCommand is polled through DescribeInvocationResults.
 * Nothing here talks to the network beyond its own loopback listener, and a request that hits
 * a gate, a fault, or a hidden instance behaves the way the real cloud does — the point is that
 * tests exercise server behavior, not stub behavior. */

import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";

export type EcsInstanceStatus = "Pending" | "Starting" | "Running" | "Stopping" | "Stopped";

export interface EcsStubInstance {
  InstanceId: string;
  InstanceName: string;
  Status: EcsInstanceStatus;
  PublicIpAddress: { IpAddress: string[] };
}

export interface EcsCall {
  at: number;
  method: string;
  action: string;
  params: Record<string, string>;
}

/** One RunCommand outcome. `pendingPolls` keeps DescribeInvocationResults answering
 * "Running" that many times first, so slow-command and timeout paths stay reachable. */
export interface EcsCommandResult {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  status?: "Success" | "Failed" | "Error" | "Timeout" | "Cancelled" | "Stopped" | "PartialFailed";
  pendingPolls?: number;
}

export interface EcsFault {
  /** HTTP status of the error reply; the client also fails any body carrying a Code. */
  status?: number;
  code?: string;
  message?: string;
  /** Apply the state change first, then answer with the error — a lost response after a
   * successful mutation, which is what create/delete recovery paths must reconcile. */
  applyState?: boolean;
}

export interface EcsGate {
  /** Resolves once a request for the gated action has arrived and is being held. */
  entered: Promise<void>;
  /** Lets the held request (and any later ones, unless re-gated) continue. */
  release(): void;
}

export interface AliyunEcsStubOptions {
  /** Public IP every instance reports; the desktop join URL is built from it. */
  publicIp?: string;
  /** Status a RunInstances create lands in. Transitional states promote to Running. */
  createStatus?: EcsInstanceStatus;
  /** Describes of a Pending/Starting instance needed before it reports Running. */
  promoteAfterDescribes?: number;
  /** Command outcomes by exact command string, then a fallback handler. */
  onCommand?: (command: string, instance: EcsStubInstance) => EcsCommandResult;
  /** base64 JPEG appended after the "captured" marker for panel screenshot commands. */
  frameBase64?: string;
  /** Files readable through `base64 -w 0 '<path>'` commands, as path → base64 content. */
  files?: ReadonlyMap<string, string>;
  /** When set, every request's HMAC-SHA1 signature is verified and a mismatch is refused. */
  accessKeySecret?: string;
}

export interface AliyunEcsStub {
  readonly url: string;
  /** Live instance table keyed by InstanceName — tests may mutate it mid-flight for races. */
  readonly instances: Map<string, EcsStubInstance>;
  readonly calls: EcsCall[];
  /** The eight LINGQITU_ALIYUN_* vars a spawned server needs to reach this stub. */
  env(): Record<string, string>;
  callsTo(action: string): EcsCall[];
  /** Restore initial state and cancel requests currently held by gates. */
  reset(): void;
  /** Hold matching requests until released; release also lifts the gate. */
  gateAction(action: string): EcsGate;
  /** Drop the next matching requests before responding. */
  dropRequests(action: string, count: number): void;
  /** Force an action to fail until cleared with `failAction(action, null)`. */
  failAction(action: string, fault: EcsFault | null): void;
  /** DescribeInstances stops returning the instance without deleting it. */
  hideInstance(name: string): void;
  showInstance(name: string): void;
  close(): Promise<void>;
}

const DEFAULT_FRAME_JPEG =
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAIAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDxCiiiu05T/9k=";

function percentEncode(value: string): string {
  return encodeURIComponent(String(value)).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** Independently recomputes the client's signature so a broken signer cannot agree with itself. */
function signatureMatches(method: string, params: Record<string, string>, secret: string): boolean {
  const received = params.Signature ?? "";
  const unsigned: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) if (key !== "Signature") unsigned[key] = value;
  const canonical = Object.keys(unsigned).sort().map((key) => `${percentEncode(key)}=${percentEncode(unsigned[key])}`).join("&");
  const expected = createHmac("sha1", `${secret}&`).update(`${method}&${percentEncode("/")}&${percentEncode(canonical)}`).digest("base64");
  return received === expected;
}

export async function createAliyunEcsStub(options: AliyunEcsStubOptions = {}): Promise<AliyunEcsStub> {
  const publicIp = options.publicIp ?? "203.0.113.10";
  const createStatus = options.createStatus ?? "Running";
  const promoteAfter = Math.max(1, options.promoteAfterDescribes ?? 1);
  const frameBase64 = options.frameBase64 ?? DEFAULT_FRAME_JPEG;
  const files = options.files ?? new Map<string, string>();
  const secret = options.accessKeySecret ?? "test-secret";

  const instances = new Map<string, EcsStubInstance>();
  const calls: EcsCall[] = [];
  const hidden = new Set<string>();
  const faults = new Map<string, EcsFault>();
  const dropped = new Map<string, number>();
  const gates = new Map<string, { enteredResolve(): void; wait: Promise<boolean>; finish(allowed: boolean): void }>();
  let closing = false;
  function cancelGates(): void {
    for (const gate of gates.values()) gate.finish(false);
    gates.clear();
  }
  const describes = new Map<string, number>();
  const invocations = new Map<string, { result: EcsCommandResult; pollsLeft: number }>();
  let instanceSeq = 0;
  let invokeSeq = 0;

  const send = (res: import("node:http").ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const error = (res: import("node:http").ServerResponse, status: number, code: string, message: string): void =>
    send(res, status, { Code: code, Message: message });

  function defaultCommand(command: string): EcsCommandResult {
    if (command.includes("ogb-panel")) return { stdout: `captured${frameBase64}` };
    const read = command.match(/^base64 -w 0 '((?:[^'\\]|\\')*)'/);
    if (read) {
      const path = read[1].replace(/\\'/g, "'");
      const content = files.get(path);
      if (content === undefined) return { stdout: "", stderr: `base64: ${path}: No such file or directory`, exitCode: 1 };
      return { stdout: content };
    }
    return { stdout: "ok\n" };
  }

  function applyMutation(action: string, params: Record<string, string>): void {
    if (action === "RunInstances") {
      const name = String(params.InstanceName ?? "");
      if (!name) return;
      const id = `i-stub-${++instanceSeq}`;
      instances.set(name, { InstanceId: id, InstanceName: name, Status: createStatus, PublicIpAddress: { IpAddress: [publicIp] } });
      return;
    }
    const byId = [...instances.values()].find((row) => row.InstanceId === params.InstanceId);
    if (!byId) return;
    if (action === "StartInstance" && (byId.Status === "Stopped" || byId.Status === "Stopping")) byId.Status = "Starting";
    if (action === "StopInstance") byId.Status = "Stopped";
    if (action === "DeleteInstance") instances.delete(byId.InstanceName);
  }

  const server: Server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const params = Object.fromEntries(url.searchParams) as Record<string, string>;
      const method = req.method ?? "GET";
      const action = params.Action ?? "";
      calls.push({ method, action, params, at: Date.now() });

      if (options.accessKeySecret !== undefined && !signatureMatches(method, params, options.accessKeySecret)) {
        return error(res, 403, "SignatureDoesNotMatch", "the request signature does not conform to Aliyun standards");
      }
      const dropCount = dropped.get(action) ?? 0;
      if (dropCount > 0) {
        dropped.set(action, dropCount - 1);
        req.socket.destroy();
        return;
      }
      const gate = gates.get(action);
      if (gate) {
        gate.enteredResolve();
        if (!(await gate.wait)) {
          if (!res.destroyed) error(res, 503, "StubReset", "the request was cancelled by fixture reset or close");
          return;
        }
      }
      const fault = faults.get(action);
      if (fault) {
        if (fault.applyState) applyMutation(action, params);
        return error(res, fault.status ?? 500, fault.code ?? "InternalError", fault.message ?? "stubbed provider failure");
      }

      if (action === "DescribeInstances") {
        const name = params.InstanceName ?? "";
        const rows = [...instances.values()].filter((row) => (!name || row.InstanceName === name) && !hidden.has(row.InstanceName));
        for (const row of rows) {
          if (row.Status === "Pending" || row.Status === "Starting") {
            const seen = (describes.get(row.InstanceName) ?? 0) + 1;
            describes.set(row.InstanceName, seen);
            if (seen >= promoteAfter) row.Status = "Running";
          }
        }
        return send(res, 200, { Instances: { Instance: rows } });
      }
      if (action === "RunInstances") {
        applyMutation(action, params);
        const created = instances.get(String(params.InstanceName ?? ""));
        return send(res, 200, { InstanceIdSets: { InstanceIdSet: created ? [created.InstanceId] : [] } });
      }
      if (action === "StartInstance" || action === "StopInstance" || action === "DeleteInstance") {
        const target = [...instances.values()].find((row) => row.InstanceId === params.InstanceId);
        if (!target) return error(res, 400, "InvalidInstanceId.NotFound", "the instance does not exist");
        applyMutation(action, params);
        return send(res, 200, {});
      }
      if (action === "RunCommand") {
        const target = [...instances.values()].find((row) => row.InstanceId === params["InstanceId.1"]);
        if (!target) return error(res, 400, "InvalidInstanceId.NotFound", "the instance does not exist");
        if (target.Status !== "Running") return error(res, 400, "InvalidInstanceStatus", "the instance is not running");
        const command = Buffer.from(params.CommandContent ?? "", "base64").toString("utf8");
        const result = options.onCommand?.(command, target) ?? defaultCommand(command);
        const invokeId = `inv-stub-${++invokeSeq}`;
        invocations.set(invokeId, { result, pollsLeft: Math.max(0, result.pendingPolls ?? 0) });
        return send(res, 200, { InvokeId: invokeId });
      }
      if (action === "DescribeInvocationResults") {
        const invocation = invocations.get(params.InvokeId ?? "");
        if (!invocation) return error(res, 400, "InvalidInvokeId.NotFound", "the invocation does not exist");
        if (invocation.pollsLeft > 0) {
          invocation.pollsLeft -= 1;
          return send(res, 200, { Invocation: { InvocationResults: { InvocationResult: [{ InvocationStatus: "Running" }] } } });
        }
        const result = invocation.result;
        return send(res, 200, {
          Invocation: {
            InvocationResults: {
              InvocationResult: [{
                InvocationStatus: result.status ?? (result.exitCode ? "Failed" : "Success"),
                ExitCode: result.exitCode ?? 0,
                Output: Buffer.from(result.stdout ?? "").toString("base64"),
                ...(result.stderr ? { ErrorInfo: result.stderr } : {}),
              }],
            },
          },
        });
      }
      return error(res, 400, "UnknownAction", `the stub does not know ${action || "an empty Action"}`);
    })().catch((cause) => error(res, 500, "StubError", cause instanceof Error ? cause.message : String(cause)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;

  return {
    url: `http://127.0.0.1:${port}`,
    instances,
    calls,
    env: () => ({
      LINGQITU_ALIYUN_ACCESS_KEY_ID: "LTAI-stub",
      LINGQITU_ALIYUN_ACCESS_KEY_SECRET: secret,
      LINGQITU_ALIYUN_IMAGE_ID: "m-desktop",
      LINGQITU_ALIYUN_INSTANCE_TYPE: "ecs.e-c1m2.large",
      LINGQITU_ALIYUN_VSWITCH_ID: "vsw-1",
      LINGQITU_ALIYUN_SECURITY_GROUP_ID: "sg-1",
      LINGQITU_ALIYUN_REGION: "cn-hangzhou",
      LINGQITU_ALIYUN_ECS_ENDPOINT: `http://127.0.0.1:${port}`,
    }),
    callsTo: (action) => calls.filter((call) => call.action === action),
    reset: () => {
      cancelGates();
      calls.length = 0;
      instances.clear();
      hidden.clear();
      faults.clear();
      dropped.clear();
      describes.clear();
      invocations.clear();
      instanceSeq = 0;
      invokeSeq = 0;
    },
    gateAction: (action) => {
      if (closing) throw new Error("the ECS stub is closing");
      if (gates.has(action)) throw new Error(`an active gate already exists for ${action}`);
      let enteredResolve!: () => void;
      let finish!: (allowed: boolean) => void;
      const entered = new Promise<void>((resolve) => { enteredResolve = resolve; });
      const wait = new Promise<boolean>((resolve) => { finish = resolve; });
      const gate = { enteredResolve, wait, finish };
      gates.set(action, gate);
      return {
        entered,
        release: () => {
          if (gates.get(action) !== gate) return;
          gates.delete(action);
          finish(true);
        },
      };
    },
    dropRequests: (action, count) => { dropped.set(action, count); },
    failAction: (action, fault) => {
      if (fault) faults.set(action, fault);
      else faults.delete(action);
    },
    hideInstance: (name) => void hidden.add(name),
    showInstance: (name) => void hidden.delete(name),
    close: () => {
      closing = true;
      cancelGates();
      return new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

/* ── 灵启途 sign-in and quota double ────────────────────────────────────────
 * The desktop reads the session token from its own config, then asks the pay origin:
 * GET /api/auth/me → the account id, GET /api/board → remaining turns. Quota closes
 * whenever the token is missing, invalid, or the read fails, so the double validates
 * the bearer shape exactly like the client does. */

export interface LingqituAccountCall {
  method: string;
  path: string;
}

export interface LingqituAccountStubOptions {
  /** The account every valid session resolves to; also the ECS instance owner's id. */
  accountId?: string;
  /** Remaining turns reported by /api/board; mutate `stub.turns` between phases. */
  turns?: number;
  /** When set, only this exact 64-hex session token is accepted. */
  token?: string;
}

export interface LingqituAccountStub {
  readonly url: string;
  readonly calls: LingqituAccountCall[];
  accountId: string;
  turns: number;
  /** LINGQITU_PAY_ORIGIN for a spawned server. */
  env(): Record<string, string>;
  /** Adds or replaces an authenticated extra endpoint; built-in routes take precedence. */
  route(method: string, path: string, handler: (body: unknown) => { status?: number; body: unknown }): void;
  reset(): void;
  close(): Promise<void>;
}

const SESSION_TOKEN = /^[a-f0-9]{64}$/i;

export async function createLingqituAccountStub(options: LingqituAccountStubOptions = {}): Promise<LingqituAccountStub> {
  const calls: LingqituAccountCall[] = [];
  const extra = new Map<string, (body: unknown) => { status?: number; body: unknown }>();
  const stub = {
    accountId: options.accountId ?? "acct_stub",
    turns: options.turns ?? 0,
  } as { accountId: string; turns: number };

  const server: Server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const method = req.method ?? "GET";
      const path = url.pathname;
      calls.push({ method, path });
      const send = (status: number, body: unknown): void => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      const bearer = String(req.headers.authorization ?? "").replace(/^Bearer /i, "");
      const signedIn = SESSION_TOKEN.test(bearer) && (options.token === undefined || bearer.toLowerCase() === options.token.toLowerCase());

      if (path === "/api/auth/me" && method === "GET") {
        if (!signedIn) return send(401, { ok: false, message: "sign in first" });
        return send(200, { ok: true, user: { id: stub.accountId } });
      }
      if (path === "/api/board" && method === "GET") {
        if (!signedIn) return send(401, { ok: false, message: "sign in first" });
        return send(200, { ok: true, tasks: [], turns: stub.turns, total: stub.turns });
      }
      if (path === "/api/cloud/screen" && method === "POST") {
        if (!signedIn) return send(401, { ok: false, message: "sign in first" });
        return send(200, { action: { type: "done", summary: "stub screen decision" } });
      }
      const handler = extra.get(`${method} ${path}`);
      if (handler) {
        if (!signedIn) return send(401, { ok: false, message: "sign in first" });
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        let body: unknown = null;
        try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "null"); } catch { body = null; }
        const outcome = handler(body);
        return send(outcome.status ?? 200, outcome.body);
      }
      return send(404, { ok: false, message: `the account stub does not know ${method} ${path}` });
    })().catch((cause) => {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, message: cause instanceof Error ? cause.message : String(cause) }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;

  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    get accountId() { return stub.accountId; },
    set accountId(value: string) { stub.accountId = value; },
    get turns() { return stub.turns; },
    set turns(value: number) { stub.turns = value; },
    env: () => ({ LINGQITU_PAY_ORIGIN: `http://127.0.0.1:${port}` }),
    route: (method, path, handler) => void extra.set(`${method} ${path}`, handler),
    reset: () => {
      calls.length = 0;
      extra.clear();
      stub.accountId = options.accountId ?? "acct_stub";
      stub.turns = options.turns ?? 0;
    },
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
