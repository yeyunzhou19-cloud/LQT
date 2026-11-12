import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { rpcSignature } from "../aliyun-computer.mjs";
import { dueAccounts } from "../computer-power.mjs";
import { newKeyPair, privateKey, publicKey, signPass } from "../pass.mjs";
import { emptyAccountRecords, handleAccountDelete, rememberAccountComputer } from "./account.mjs";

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

test("deleting an account drops its computer, disk, and sessions, and does not call Aliyun unless allowed", async () => {
  const pair = newKeyPair();
  const passKey = publicKey(pair.publicKey);
  const pass = signPass(privateKey(pair.privateKey), { uid: "acct-a", tid: "acct-a", kind: "delete" }, 1_000);
  const records = emptyAccountRecords();
  rememberAccountComputer(records, "acct-a", 1_000);
  rememberAccountComputer(records, "acct-b", 1_000);
  const routines = new Map([
    ["acct-a", { accountId: "acct-a", routines: [{ enabled: true, nextRunAt: 1_000 }] }],
    ["acct-b", { accountId: "acct-b", routines: [{ enabled: true, nextRunAt: 1_000 }] }],
  ]);
  assert.equal(records.sessions.size, 2);
  assert.equal(dueAccounts(routines, 1_000).includes("acct-a"), true);
  let fetches = 0;
  const blocked = await handleAccountDelete(`Bearer ${pass}`, records, {
    passKey,
    now: 1_000,
    allowed: false,
    env: ENV,
    routines,
    fetch: () => { fetches += 1; return Promise.reject(new Error("called")); },
  });
  assert.equal(blocked.status, 200);
  assert.equal(blocked.body.remote, false);
  assert.equal(fetches, 0);
  assert.equal(blocked.body.removed.computer, true);
  assert.equal(blocked.body.removed.disk, true);
  assert.equal(blocked.body.removed.sessions, 1);
  assert.equal(blocked.body.removed.routines, true);
  assert.equal(routines.has("acct-a"), false);
  assert.equal(dueAccounts(routines, 1_000).includes("acct-a"), false);
  assert.equal(routines.has("acct-b"), true);
  assert.equal(records.computers.has("acct-a"), false);
  assert.equal(records.disks.has("acct-a"), false);
  assert.equal([...records.sessions.values()].every((row) => row.accountId !== "acct-a"), true);
  assert.equal(records.computers.has("acct-b"), true);
  const chat = signPass(privateKey(pair.privateKey), { uid: "acct-b", tid: "t", kind: "turn" }, 1_000);
  assert.equal((await handleAccountDelete(`Bearer ${chat}`, records, { passKey, now: 1_000, allowed: true, env: ENV })).status, 401);
  assert.equal(records.computers.has("acct-b"), true);
});

test("an allowed destroy sends DeleteInstance and still removes the local records", async () => {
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
    if (params.Action === "DescribeInstances") {
      res.writeHead(200).end(JSON.stringify({ Instances: { Instance: [{
        InstanceId: "i-9", InstanceName: params.InstanceName, Status: "Stopped",
      }] } }));
      return;
    }
    if (params.Action === "DeleteInstance") {
      res.writeHead(200).end("{}");
      return;
    }
    res.writeHead(400).end(JSON.stringify({ Code: "Unknown" }));
  });
  const pair = newKeyPair();
  const records = emptyAccountRecords();
  rememberAccountComputer(records, "acct-c", 1_000);
  const pass = signPass(privateKey(pair.privateKey), { uid: "acct-c", tid: "acct-c", kind: "delete" }, 1_000);
  try {
    const removed = await handleAccountDelete(`Bearer ${pass}`, records, {
      passKey: publicKey(pair.publicKey),
      now: 1_000,
      allowed: true,
      env: { ...ENV, LINGQITU_ALIYUN_ECS_ENDPOINT: `http://127.0.0.1:${server.address().port}` },
      fetch: (url, init) => fetch(url, init),
    });
    assert.equal(removed.body.remote, true);
    assert.equal(records.computers.has("acct-c"), false);
    assert.equal(records.disks.has("acct-c"), false);
    assert.equal(records.sessions.size, 0);
    assert.deepEqual(calls, ["DescribeInstances", "DeleteInstance"]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
