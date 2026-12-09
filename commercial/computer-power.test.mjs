import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { rpcSignature } from "./aliyun-computer.mjs";
import { createAccountComputerPower, stopCharging, wakeAccount } from "./computer-power.mjs";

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

function listen(handler) {
  const server = createServer(handler);
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

test("sleep uses StopCharging, and unset or disallowed settings make no request", async () => {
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
    calls.push(params);
    if (params.Action === "DescribeInstances") {
      res.writeHead(200).end(JSON.stringify({ Instances: { Instance: [{
        InstanceId: "i-1", InstanceName: params.InstanceName, Status: "Running",
        PublicIpAddress: { IpAddress: ["203.0.113.10"] },
      }] } }));
      return;
    }
    if (params.Action === "StopInstance") {
      assert.equal(params.StoppedMode, "StopCharging");
      res.writeHead(200).end("{}");
      return;
    }
    res.writeHead(400).end(JSON.stringify({ Code: "Unknown" }));
  });
  const env = { ...ENV, LINGQITU_ALIYUN_ECS_ENDPOINT: `http://127.0.0.1:${server.address().port}` };
  const fetchImpl = (url, init) => fetch(url, init);
  let fetches = 0;
  const countingFetch = (url, init) => { fetches += 1; return fetch(url, init); };
  try {
    assert.deepEqual(await stopCharging("acct-a", { allowed: false, env, fetch: countingFetch }), { remote: false });
    assert.deepEqual(await stopCharging("acct-a", { allowed: true, env: {}, fetch: countingFetch }), { remote: false });
    assert.equal(fetches, 0);
    assert.deepEqual(await wakeAccount("acct-a", { allowed: false, env, fetch: countingFetch }), { remote: false, opened: null });
    assert.equal(fetches, 0);
    const slept = await stopCharging("acct-a", { allowed: true, env, fetch: fetchImpl });
    assert.equal(slept.remote, true);
    assert.equal(calls.some((params) => params.Action === "StopInstance" && params.StoppedMode === "StopCharging"), true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("idle sleep waits out a busy computer, then sleeps once", async () => {
  let clock = 0;
  let busy = true;
  const slept = [];
  let pending = null;
  const power = createAccountComputerPower({
    idleMs: 1_000,
    now: () => clock,
    isBusy: () => busy,
    schedule: (fn) => { pending = fn; return fn; },
    clear: () => { pending = null; },
    sleep: async (accountId) => { slept.push(accountId); },
  });
  assert.equal(await power.noteAwake("acct-a"), true);
  assert.equal(await power.noteAwake("acct-a"), false);
  busy = true;
  await pending();
  assert.deepEqual(slept, []);
  assert.equal(power.awake("acct-a"), true);
  busy = false;
  await pending();
  assert.deepEqual(slept, ["acct-a"]);
  assert.equal(power.awake("acct-a"), false);
  assert.equal(await power.fire("acct-a"), "asleep");
  assert.deepEqual(slept, ["acct-a"]);
  power.close();
});
