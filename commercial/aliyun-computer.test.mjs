import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import { createAliyunEcsStub, createLingqituAccountStub } from "../server/testing/aliyun-ecs-stub.ts";
import { commandOnInstance, computerConfigured, computerSettings, deleteComputer, findComputer, instanceNameFor, openComputer, percentEncode, rpcSignature, sleepComputer } from "./aliyun-computer.mjs";

const SECRET = "test-secret";
const ENV = {
  LINGQITU_ALIYUN_ACCESS_KEY_ID: "LTAI-test",
  LINGQITU_ALIYUN_ACCESS_KEY_SECRET: SECRET,
  LINGQITU_ALIYUN_IMAGE_ID: "m-desktop",
  LINGQITU_ALIYUN_INSTANCE_TYPE: "ecs.e-c1m2.large",
  LINGQITU_ALIYUN_VSWITCH_ID: "vsw-1",
  LINGQITU_ALIYUN_SECURITY_GROUP_ID: "sg-1",
  LINGQITU_ALIYUN_REGION: "us-west-1",
};

test("the signature matches Aliyun's HMAC-SHA1 string to sign", () => {
  assert.equal(percentEncode("a b*"), "a%20b%2A");
  const params = { Action: "DescribeInstances", Format: "JSON" };
  const canonical = "Action=DescribeInstances&Format=JSON";
  const stringToSign = `GET&%2F&${encodeURIComponent(canonical)}`;
  const expected = createHmac("sha1", `${SECRET}&`).update(stringToSign).digest("base64");
  assert.equal(rpcSignature("GET", params, SECRET), expected);
});

function listen(handler) {
  const server = createServer(handler);
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

test("one account gets one computer, a second account gets another, and no quota means no request", async () => {
  const instances = new Map();
  const calls = [];
  const server = await listen((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const params = Object.fromEntries(url.searchParams);
    const signature = params.Signature;
    delete params.Signature;
    if (signature !== rpcSignature(req.method, params, SECRET)) {
      res.writeHead(403).end(JSON.stringify({ Code: "SignatureDoesNotMatch" }));
      return;
    }
    calls.push(params.Action);
    assert.equal(params.RegionId, "us-west-1");
    const name = params.InstanceName;
    if (params.Action === "DescribeInstances") {
      const row = name ? instances.get(name) : null;
      res.writeHead(200).end(JSON.stringify({ Instances: { Instance: row ? [row] : [] } }));
      return;
    }
    if (params.Action === "RunInstances") {
      instances.set(params.InstanceName, {
        InstanceId: `i-${instances.size + 1}`,
        InstanceName: params.InstanceName,
        Status: "Running",
        PublicIpAddress: { IpAddress: [`203.0.113.${instances.size + 10}`] },
      });
      res.writeHead(200).end(JSON.stringify({ InstanceIdSets: { InstanceIdSet: [instances.get(params.InstanceName).InstanceId] } }));
      return;
    }
    if (params.Action === "StartInstance" || params.Action === "StopInstance") {
      for (const row of instances.values()) {
        if (row.InstanceId === params.InstanceId) row.Status = params.Action === "StartInstance" ? "Running" : "Stopped";
      }
      res.writeHead(200).end("{}");
      return;
    }
    res.writeHead(400).end(JSON.stringify({ Code: "Unknown" }));
  });
  const port = server.address().port;
  const env = { ...ENV, LINGQITU_ALIYUN_ECS_ENDPOINT: `http://127.0.0.1:${port}` };
  const fetchImpl = (url, init) => fetch(url, init);
  try {
    await assert.rejects(openComputer("acct-a", { allowed: false, env, fetch: fetchImpl }), (error) => error.code === "quota");
    assert.equal(calls.length, 0);
    const first = await openComputer("acct-a", { allowed: true, env, fetch: fetchImpl, pollDelays: [0] });
    const again = await openComputer("acct-a", { allowed: true, env, fetch: fetchImpl, pollDelays: [0] });
    const other = await openComputer("acct-b", { allowed: true, env, fetch: fetchImpl, pollDelays: [0] });
    assert.equal(first.id, again.id);
    assert.notEqual(first.id, other.id);
    assert.equal(first.joinUrl, "https://203.0.113.10:6901/");
    assert.equal(calls.filter((action) => action === "RunInstances").length, 2);
    assert.equal(instanceNameFor("acct-a"), again.name);
    const found = await findComputer("acct-a", { env, fetch: fetchImpl });
    assert.equal(found.id, first.id);
    instances.get(first.name).Status = "Stopped";
    const woke = await openComputer("acct-a", { allowed: true, env, fetch: fetchImpl, pollDelays: [0] });
    assert.equal(woke.id, first.id);
    assert.equal(woke.state, "idle");
    await sleepComputer("acct-a", { env, fetch: fetchImpl });
    assert.equal(instances.get(first.name).Status, "Stopped");
    assert.equal(computerConfigured({}), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("no region override uses cn-hangzhou, and missing Aliyun settings make no request", async () => {
  assert.equal(computerSettings({}).region, "cn-hangzhou");
  assert.equal(computerSettings({}).endpoint, "https://ecs.cn-hangzhou.aliyuncs.com");
  assert.equal(computerConfigured({}), false);
  let calls = 0;
  const fetchImpl = () => { calls += 1; return Promise.reject(new Error("called")); };
  const blocked = await deleteComputer("acct-a", { allowed: true, env: {}, fetch: fetchImpl });
  assert.deepEqual(blocked, { ok: true, remote: false });
  await assert.rejects(openComputer("acct-a", { allowed: true, env: {}, fetch: fetchImpl }), (error) => error.code === "unconfigured");
  const denied = await deleteComputer("acct-a", { allowed: false, env: ENV, fetch: fetchImpl });
  assert.deepEqual(denied, { ok: true, remote: false });
  assert.equal(calls, 0);
  const seen = [];
  const env = { ...ENV };
  delete env.LINGQITU_ALIYUN_REGION;
  const deleted = await deleteComputer("acct-a", {
    allowed: true,
    env,
    fetch: async (url, init) => {
      const parsed = new URL(url);
      const params = Object.fromEntries(parsed.searchParams);
      seen.push({ host: parsed.host, action: params.Action, region: params.RegionId, method: init?.method });
      if (params.Action === "DescribeInstances") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ Instances: { Instance: [{ InstanceId: "i-hz", InstanceName: params.InstanceName, Status: "Stopped" }] } }),
        };
      }
      if (params.Action === "DeleteInstance") return { ok: true, status: 200, json: async () => ({}) };
      return { ok: false, status: 500, json: async () => ({ Code: "Unknown" }) };
    },
  });
  assert.deepEqual(deleted, { ok: true, remote: true });
  assert.deepEqual(seen.map((row) => row.action), ["DescribeInstances", "DeleteInstance"]);
  assert.equal(seen.every((row) => row.host === "ecs.cn-hangzhou.aliyuncs.com" && row.region === "cn-hangzhou"), true);
});

test("a command runs on that instance and is read again until it finishes", async () => {
  let polls = 0;
  const calls = [];
  const server = await listen((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const params = Object.fromEntries(url.searchParams);
    const signature = params.Signature;
    delete params.Signature;
    if (signature !== rpcSignature(req.method, params, SECRET)) {
      res.writeHead(403).end(JSON.stringify({ Code: "SignatureDoesNotMatch" }));
      return;
    }
    calls.push(params.Action);
    assert.equal(params.RegionId, "us-west-1");
    if (params.Action === "RunCommand") {
      assert.equal(params["InstanceId.1"], "i-1");
      assert.equal(params.ContentEncoding, "Base64");
      assert.equal(Buffer.from(params.CommandContent, "base64").toString("utf8"), "printf hello");
      assert.equal(params.InstanceId, undefined);
      res.writeHead(200).end(JSON.stringify({ InvokeId: "inv-1" }));
      return;
    }
    if (params.Action === "DescribeInvocationResults") {
      polls += 1;
      const done = polls > 1;
      res.writeHead(200).end(JSON.stringify({
        Invocation: { InvocationResults: { InvocationResult: [{ InvocationStatus: done ? "Success" : "Running", ExitCode: 0, Output: done ? Buffer.from("hello\n").toString("base64") : "" }] } },
      }));
      return;
    }
    res.writeHead(400).end(JSON.stringify({ Code: "Unknown" }));
  });
  const port = server.address().port;
  const env = { ...ENV, LINGQITU_ALIYUN_ECS_ENDPOINT: `http://127.0.0.1:${port}` };
  try {
    const result = await commandOnInstance("i-1", "printf hello", { env, fetch: (url, init) => fetch(url, init) });
    assert.equal(result.stdout, "hello\n");
    assert.equal(result.exitCode, 0);
    assert.deepEqual(calls, ["RunCommand", "DescribeInvocationResults", "DescribeInvocationResults"]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

async function localEcs(t, options = {}) {
  const ecs = await createAliyunEcsStub({ accessKeySecret: SECRET, ...options });
  t.after(() => ecs.close());
  assert.equal(new URL(ecs.url).hostname, "127.0.0.1");
  const opts = {
    allowed: true,
    env: ecs.env(),
    fetch(url, init) {
      assert.equal(new URL(url).origin, ecs.url);
      return fetch(url, { ...init, redirect: "error" });
    },
  };
  return { ecs, opts };
}

test("ECS rejects a wrong signature and quota denial makes no RPC", async (t) => {
  const { ecs, opts } = await localEcs(t);
  await assert.rejects(openComputer("alpha", { ...opts, allowed: false }), { code: "quota" });
  assert.equal(ecs.calls.length, 0);
  const env = { ...opts.env, LINGQITU_ALIYUN_ACCESS_KEY_SECRET: "incorrect" };
  await assert.rejects(openComputer("alpha", { ...opts, env }), { code: "provider", status: 403 });
  assert.equal(ecs.instances.size, 0);
});

test("concurrent accounts keep separate instances through sleep, resume and deletion", async (t) => {
  const { ecs, opts } = await localEcs(t);
  const [a, b] = await Promise.all(["alpha", "beta"].map((id) => openComputer(id, opts)));
  assert.notEqual(a.id, b.id);
  assert.equal(ecs.instances.size, 2);
  await sleepComputer("alpha", opts);
  assert.equal((await findComputer("alpha", opts)).state, "archived");
  assert.deepEqual(await openComputer("alpha", opts), a);
  await deleteComputer("alpha", opts);
  assert.equal(await findComputer("alpha", opts), null);
  assert.deepEqual(await findComputer("beta", opts), b);
  await deleteComputer("beta", opts);
  assert.equal(ecs.instances.size, 0);
});

test("a failed response after creation does not cause a second create on retry", async (t) => {
  const { ecs, opts } = await localEcs(t);
  ecs.failAction("RunInstances", { applyState: true, status: 503 });
  await assert.rejects(openComputer("alpha", opts), { code: "provider", status: 503 });
  ecs.failAction("RunInstances", null);
  const recovered = await openComputer("alpha", opts);
  assert.equal(recovered.state, "idle");
  assert.equal(ecs.callsTo("RunInstances").length, 1);
});

test("cancelled command polling releases the gate and later results retain output and errors", { timeout: 5000 }, async (t) => {
  const result = { stdout: "测试", stderr: "fixture error", exitCode: 7 };
  const { ecs, opts } = await localEcs(t, { onCommand: () => result });
  const { id } = await openComputer("alpha", opts);
  const gate = ecs.gateAction("DescribeInvocationResults");
  const controller = new AbortController();
  const pending = commandOnInstance(id, "fixture", { ...opts, signal: controller.signal });
  try {
    await Promise.race([gate.entered, pending]);
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
  } finally {
    gate.release();
  }
  assert.deepEqual(await commandOnInstance(id, "fixture", opts), { ...result, timedOut: false });
});

test("account fixture rejects another session and reports zero turns without granting credit", async (t) => {
  const token = "a".repeat(64);
  const account = await createLingqituAccountStub({ token, turns: 0 });
  t.after(() => account.close());
  assert.equal(new URL(account.url).hostname, "127.0.0.1");
  const board = (value) => fetch(account.url + "/api/board", {
    headers: { authorization: "Bearer " + value }, redirect: "error",
  });
  assert.equal((await board("b".repeat(64))).status, 401);
  const response = await board(token);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).turns, 0);
});

test("a polling deadline permits cleanup of the affected instance", { timeout: 5000 }, async (t) => {
  const { ecs, opts } = await localEcs(t);
  const { id } = await openComputer("alpha", opts);
  const gate = ecs.gateAction("DescribeInvocationResults");
  try {
    const signal = AbortSignal.timeout(500);
    await assert.rejects(commandOnInstance(id, "fixture", { ...opts, signal }), { name: "TimeoutError" });
    assert.equal(ecs.callsTo("DescribeInvocationResults").length, 1);
  } finally {
    gate.release();
  }
  await deleteComputer("alpha", opts);
  assert.equal(ecs.instances.size, 0);
});
