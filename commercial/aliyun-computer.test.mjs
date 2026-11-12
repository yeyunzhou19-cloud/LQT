import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import { computerConfigured, findComputer, instanceNameFor, openComputer, percentEncode, rpcSignature, sleepComputer } from "./aliyun-computer.mjs";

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
