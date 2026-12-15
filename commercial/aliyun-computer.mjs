/** Aliyun ECS, one instance per account. With no region override this is `cn-hangzhou`
 * (`https://ecs.cn-hangzhou.aliyuncs.com`).
 * RPC signing follows Aliyun's HMAC-SHA1 rule: sorted parameters, RFC 3986 encoding,
 * string-to-sign `METHOD&%2F&<encoded canonical query>`, key `secret&`.
 * This module never creates an image and never calls Aliyun unless `fetch` is given a reachable endpoint.
 * A start is refused until `allowed` is true (Shenzhen already checked that the account has quota). */

import { createHash, createHmac, randomBytes } from "node:crypto";

const DESKTOP_PORT_DEFAULT = "6901";

export function percentEncode(value) {
  return encodeURIComponent(String(value)).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function rpcSignature(method, params, secret) {
  const canonical = Object.keys(params).sort().map((key) => `${percentEncode(key)}=${percentEncode(params[key])}`).join("&");
  const stringToSign = `${method}&${percentEncode("/")}&${percentEncode(canonical)}`;
  return createHmac("sha1", `${secret}&`).update(stringToSign).digest("base64");
}

function clock(now) {
  const value = typeof now === "function" ? now() : now;
  return value instanceof Date ? value : new Date(value);
}

export function signedQuery(method, actionParams, { accessKeyId, accessKeySecret, now = new Date(), nonce = randomBytes(16).toString("hex") }) {
  const params = {
    Format: "JSON",
    Version: "2014-05-26",
    AccessKeyId: accessKeyId,
    SignatureMethod: "HMAC-SHA1",
    SignatureVersion: "1.0",
    SignatureNonce: nonce,
    Timestamp: clock(now).toISOString().replace(/\.\d{3}Z$/, "Z"),
    ...actionParams,
  };
  const signed = { ...params, Signature: rpcSignature(method, params, accessKeySecret) };
  return Object.keys(signed).sort().map((key) => `${percentEncode(key)}=${percentEncode(signed[key])}`).join("&");
}

export function computerSettings(env = process.env) {
  return {
    endpoint: String(env.LINGQITU_ALIYUN_ECS_ENDPOINT || "https://ecs.cn-hangzhou.aliyuncs.com").replace(/\/+$/, ""),
    region: env.LINGQITU_ALIYUN_REGION || "cn-hangzhou",
    accessKeyId: env.LINGQITU_ALIYUN_ACCESS_KEY_ID || "",
    accessKeySecret: env.LINGQITU_ALIYUN_ACCESS_KEY_SECRET || "",
    imageId: env.LINGQITU_ALIYUN_IMAGE_ID || "",
    instanceType: env.LINGQITU_ALIYUN_INSTANCE_TYPE || "",
    vswitchId: env.LINGQITU_ALIYUN_VSWITCH_ID || "",
    securityGroupId: env.LINGQITU_ALIYUN_SECURITY_GROUP_ID || "",
    desktopPort: env.LINGQITU_COMPUTER_DESKTOP_PORT || DESKTOP_PORT_DEFAULT,
  };
}

export function computerConfigured(env = process.env) {
  const settings = computerSettings(env);
  return Boolean(settings.accessKeyId && settings.accessKeySecret && settings.imageId && settings.instanceType && settings.vswitchId && settings.securityGroupId);
}

export function instanceNameFor(accountId) {
  return `lqt-${createHash("sha256").update(String(accountId)).digest("hex").slice(0, 20)}`;
}

function refuse(code, message) {
  return Object.assign(new Error(message), { code });
}

function instancesOf(body) {
  const list = body?.Instances?.Instance;
  return Array.isArray(list) ? list : [];
}

function publicIp(instance) {
  const list = instance?.PublicIpAddress?.IpAddress;
  return Array.isArray(list) ? list.find((ip) => typeof ip === "string" && ip) ?? "" : "";
}

function mappedState(status) {
  if (status === "Running") return "idle";
  if (status === "Stopped" || status === "Stopping") return "archived";
  if (status === "Pending" || status === "Starting") return "provisioning";
  return "error";
}

async function call(settings, method, actionParams, fetchImpl, now, signal) {
  const query = signedQuery(method, { Action: actionParams.Action, RegionId: settings.region, ...actionParams }, {
    accessKeyId: settings.accessKeyId,
    accessKeySecret: settings.accessKeySecret,
    now,
  });
  const response = await fetchImpl(`${settings.endpoint}/?${query}`, { method, signal });
  const body = await response.json().catch(() => null);
  if (!response.ok || (body && typeof body.Code === "string")) {
    throw Object.assign(refuse("provider", "云端电脑暂时打不开"), {
      status: response.status,
      providerCode: typeof body?.Code === "string" ? body.Code : undefined,
      providerMessage: typeof body?.Message === "string" ? body.Message.slice(0, 200) : undefined,
    });
  }
  return body;
}

const COMMAND_FINISHED = new Set(["Success", "Failed", "Error", "Timeout", "Cancelled", "Stopped", "PartialFailed"]);

function waitForCommand(signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, 200);
    if (!signal) return;
    if (signal.aborted) {
      clearTimeout(timer);
      reject(signal.reason);
      return;
    }
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  });
}

export async function commandOnInstance(instanceId, command, opts = {}) {
  if (!instanceId) throw refuse("missing", "云端电脑暂时打不开");
  if (!computerConfigured(opts.env)) throw refuse("unconfigured", "云端电脑还没有镜像和机器配置。");
  const settings = computerSettings(opts.env);
  const fetchImpl = opts.fetch ?? fetch;
  const now = opts.now ?? (() => new Date());
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const timeoutSignal = AbortSignal.timeout(timeoutMs + 5_000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;
  const started = await call(settings, "POST", {
    Action: "RunCommand",
    Type: "RunShellScript",
    "InstanceId.1": instanceId,
    ContentEncoding: "Base64",
    CommandContent: Buffer.from(command).toString("base64"),
    Timeout: String(Math.min(86_400, Math.max(10, Math.ceil(timeoutMs / 1000)))),
  }, fetchImpl, now, signal);
  const invokeId = started?.InvokeId;
  if (!invokeId) throw refuse("provider", "云端电脑暂时打不开");
  let row;
  for (;;) {
    signal.throwIfAborted();
    const result = await call(settings, "GET", { Action: "DescribeInvocationResults", InvokeId: invokeId }, fetchImpl, now, signal);
    row = result?.Invocation?.InvocationResults?.InvocationResult?.[0];
    if (COMMAND_FINISHED.has(row?.InvocationStatus)) break;
    await waitForCommand(signal);
  }
  const output = typeof row?.Output === "string" ? Buffer.from(row.Output, "base64").toString("utf8") : "";
  const status = row?.InvocationStatus;
  return {
    exitCode: row?.ExitCode ?? (status === "Success" ? 0 : 1),
    stdout: output,
    stderr: typeof row?.ErrorInfo === "string" ? row.ErrorInfo : "",
    timedOut: status === "Timeout",
  };
}

async function describeNamed(settings, name, fetchImpl, now) {
  const body = await call(settings, "GET", { Action: "DescribeInstances", InstanceName: name }, fetchImpl, now);
  const found = instancesOf(body).filter((row) => row?.InstanceName === name);
  if (found.length > 1) throw refuse("provider", "云端电脑暂时打不开");
  return found[0] ?? null;
}

function view(instance, settings) {
  const ip = publicIp(instance);
  const state = mappedState(instance.Status);
  return {
    id: instance.InstanceId,
    name: instance.InstanceName,
    state,
    joinUrl: state === "idle" && ip ? `https://${ip}:${settings.desktopPort}/` : null,
  };
}

async function waitRunning(settings, name, fetchImpl, now, pollDelays) {
  let instance = null;
  for (const delay of pollDelays) {
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    instance = await describeNamed(settings, name, fetchImpl, now);
    if (instance && mappedState(instance.Status) === "idle") return instance;
  }
  return instance;
}

/** Find, create, or wake the account's one instance. `allowed` is the quota gate: false makes no request. */
export async function openComputer(accountId, { allowed = false, env = process.env, fetch: fetchImpl = fetch, now = () => new Date(), pollDelays = [0, 50, 100] } = {}) {
  if (!accountId) throw refuse("quota", "还没购买额度，云端电脑不会开机。");
  if (!allowed) throw refuse("quota", "还没购买额度，云端电脑不会开机。");
  if (!computerConfigured(env)) throw refuse("unconfigured", "云端电脑还没有镜像和机器配置。");
  const settings = computerSettings(env);
  const name = instanceNameFor(accountId);
  let instance = await describeNamed(settings, name, fetchImpl, now);
  if (!instance) {
    await call(settings, "POST", {
      Action: "RunInstances",
      ImageId: settings.imageId,
      InstanceType: settings.instanceType,
      SecurityGroupId: settings.securityGroupId,
      VSwitchId: settings.vswitchId,
      InstanceName: name,
      Amount: "1",
      ClientToken: name,
      InternetMaxBandwidthOut: "1",
      "Tag.1.Key": "lingqitu-account",
      "Tag.1.Value": name,
    }, fetchImpl, now);
    instance = await describeNamed(settings, name, fetchImpl, now);
  }
  if (!instance) throw refuse("provider", "云端电脑暂时打不开");
  if (mappedState(instance.Status) === "archived") {
    await call(settings, "POST", { Action: "StartInstance", InstanceId: instance.InstanceId }, fetchImpl, now);
    instance = await waitRunning(settings, name, fetchImpl, now, pollDelays);
  } else if (mappedState(instance.Status) === "provisioning") {
    instance = await waitRunning(settings, name, fetchImpl, now, pollDelays);
  }
  if (!instance) throw refuse("provider", "云端电脑暂时打不开");
  return view(instance, settings);
}

export async function findComputer(accountId, opts = {}) {
  if (!computerConfigured(opts.env)) return null;
  const settings = computerSettings(opts.env);
  const instance = await describeNamed(settings, instanceNameFor(accountId), opts.fetch ?? fetch, opts.now ?? (() => new Date()));
  return instance ? view(instance, settings) : null;
}

/** Deletes the account's instance. No request unless `allowed` is true and the six Aliyun settings are set. */
export async function deleteComputer(accountId, opts = {}) {
  if (opts.allowed !== true || !computerConfigured(opts.env)) return { ok: true, remote: false };
  const settings = computerSettings(opts.env);
  const fetchImpl = opts.fetch ?? fetch;
  const now = opts.now ?? (() => new Date());
  const instance = await describeNamed(settings, instanceNameFor(accountId), fetchImpl, now);
  if (!instance) return { ok: true, remote: true };
  await call(settings, "POST", { Action: "DeleteInstance", InstanceId: instance.InstanceId }, fetchImpl, now);
  return { ok: true, remote: true };
}

export async function destroyComputer(accountId, opts = {}) {
  return deleteComputer(accountId, opts);
}

export async function sleepComputer(accountId, opts = {}) {
  if (!computerConfigured(opts.env)) throw refuse("unconfigured", "云端电脑还没有镜像和机器配置。");
  const settings = computerSettings(opts.env);
  const fetchImpl = opts.fetch ?? fetch;
  const now = opts.now ?? (() => new Date());
  const instance = await describeNamed(settings, instanceNameFor(accountId), fetchImpl, now);
  if (!instance) throw refuse("missing", "这台云端电脑还没有");
  if (mappedState(instance.Status) !== "archived") {
    await call(settings, "POST", { Action: "StopInstance", InstanceId: instance.InstanceId, StoppedMode: "StopCharging" }, fetchImpl, now);
  }
  return { ok: true };
}

export async function execOnComputer(accountId, command, opts = {}) {
  if (!computerConfigured(opts.env)) throw refuse("unconfigured", "云端电脑还没有镜像和机器配置。");
  const settings = computerSettings(opts.env);
  const fetchImpl = opts.fetch ?? fetch;
  const now = opts.now ?? (() => new Date());
  const instance = await describeNamed(settings, instanceNameFor(accountId), fetchImpl, now);
  if (!instance || mappedState(instance.Status) !== "idle") throw refuse("unavailable", "云端电脑还没就绪");
  const result = await commandOnInstance(instance.InstanceId, command, opts);
  return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
}
