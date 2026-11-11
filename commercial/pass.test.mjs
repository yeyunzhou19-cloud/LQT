import assert from "node:assert/strict";
import test from "node:test";
import { keySettings } from "./keys.mjs";
import { newKeyPair, privateKey, publicKey, readPass, readUsage, signPass, signUsage } from "./pass.mjs";

const shenzhen = newKeyPair();
const us = newKeyPair();
const szPrivate = privateKey(shenzhen.privateKey);
const szPublic = publicKey(shenzhen.publicKey);
const usPrivate = privateKey(us.privateKey);
const usPublic = publicKey(us.publicKey);

test("a pass names the user and the task, and not the phone", () => {
  const pass = signPass(szPrivate, { uid: "user-1", tid: "task-1" }, 1_000);
  const read = readPass(szPublic, pass, 1_000);
  assert.deepEqual(read, { uid: "user-1", tid: "task-1", exp: 1_000 + 5 * 60 * 1000 });
  assert.equal(pass.includes("138"), false);
  assert.equal(readPass(usPublic, pass, 1_000), null);
  assert.equal(readPass(szPublic, pass, read.exp), null);
  const [payload] = pass.split(".");
  assert.equal(readPass(szPublic, `${payload}.${"A".repeat(86)}`, 1_000), null);
});

test("the US key cannot mint a pass, and Shenzhen's key cannot forge usage", () => {
  assert.equal(readPass(szPublic, signPass(usPrivate, { uid: "user-1", tid: "task-1" })), null);
  assert.equal(readUsage(usPublic, signUsage(szPrivate, { uid: "user-1", tid: "task-1", ok: true, usage: {} })), null);
});

test("a usage report carries counts only, and is not a pass", () => {
  const report = signUsage(usPrivate, { uid: "user-1", tid: "task-1", ok: true, usage: { prompt_tokens: 10.7, completion_tokens: -3, extra: "x" } });
  assert.deepEqual(readUsage(usPublic, report), { uid: "user-1", tid: "task-1", ok: true, usage: { prompt_tokens: 10, completion_tokens: 0 } });
  assert.equal(readPass(usPublic, report), null);
});

test("keys parse only as Ed25519 of the right half, and the key script pairs them across hosts", () => {
  assert.equal(privateKey(shenzhen.publicKey), null);
  assert.equal(publicKey(shenzhen.privateKey), null);
  assert.equal(privateKey("not-a-key"), null);
  const { shenzhen: sz, us: usHost } = keySettings();
  const pass = signPass(privateKey(sz.LINGQITU_PASS_SIGNING_KEY), { uid: "u", tid: "t" });
  assert.equal(readPass(publicKey(usHost.LINGQITU_PASS_VERIFY_KEY), pass)?.tid, "t");
  const report = signUsage(privateKey(usHost.LINGQITU_USAGE_SIGNING_KEY), { uid: "u", tid: "t", ok: true });
  assert.equal(readUsage(publicKey(sz.LINGQITU_USAGE_VERIFY_KEY), report)?.tid, "t");
  assert.equal(Object.keys(sz).some((name) => name.includes("SECRET")), false);
});
