import assert from "node:assert/strict";
import { sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { keySettings, writeHostKey } from "./keys.mjs";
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
  assert.deepEqual(read, { uid: "user-1", tid: "task-1", n: 0, kind: "turn", exp: 1_000 + 5 * 60 * 1000 });
  assert.equal(readPass(szPublic, signPass(szPrivate, { uid: "user-1", tid: "task-1", n: 3 }, 1_000), 1_000)?.n, 3);
  assert.equal(signPass(szPrivate, { uid: "user-1", tid: "task-1", n: -1 }), "");
  assert.equal(signPass(szPrivate, { uid: "user-1", tid: "task-1", n: 1.5 }), "");
  assert.equal(pass.includes("138"), false);
  assert.equal(readPass(usPublic, pass, 1_000), null);
  assert.equal(readPass(szPublic, pass, read.exp), null);
  const [payload] = pass.split(".");
  assert.equal(readPass(szPublic, `${payload}.${"A".repeat(86)}`, 1_000), null);
});

test("a pass carries its task's kind, and one signed before kinds reads as a turn", () => {
  assert.equal(readPass(szPublic, signPass(szPrivate, { uid: "u", tid: "t", kind: "helper" }))?.kind, "helper");
  assert.equal(readPass(szPublic, signPass(szPrivate, { uid: "u", tid: "t", kind: "video" }))?.kind, "video");
  assert.equal(readPass(szPublic, signPass(szPrivate, { uid: "u", tid: "t", kind: "screen" }))?.kind, "screen");
  assert.equal(readPass(szPublic, signPass(szPrivate, { uid: "u", tid: "t", kind: "delete" }))?.kind, "delete");
  assert.equal(signPass(szPrivate, { uid: "u", tid: "t", kind: "admin" }), "");
  const seal = (body) => {
    const payload = Buffer.from(JSON.stringify(body)).toString("base64url");
    return `${payload}.${sign(null, Buffer.from(payload), szPrivate).toString("base64url")}`;
  };
  const exp = Date.now() + 60_000;
  assert.equal(readPass(szPublic, seal({ v: 1, k: "pass", uid: "u", tid: "t", n: 0, exp }))?.kind, "turn");
  assert.equal(readPass(szPublic, seal({ v: 1, k: "pass", uid: "u", tid: "t", n: 0, kind: "admin", exp })), null);
});

test("the US key cannot mint a pass, and Shenzhen's key cannot forge usage", () => {
  assert.equal(readPass(szPublic, signPass(usPrivate, { uid: "user-1", tid: "task-1" })), null);
  assert.equal(readUsage(usPublic, signUsage(szPrivate, { uid: "user-1", tid: "task-1", ok: true, usage: {} })), null);
});

test("a usage report carries counts only, and is not a pass", () => {
  const report = signUsage(usPrivate, { uid: "user-1", tid: "task-1", n: 2, ok: true, usage: { prompt_tokens: 10.7, completion_tokens: -3, extra: "x" } });
  assert.deepEqual(readUsage(usPublic, report), { uid: "user-1", tid: "task-1", n: 2, ok: true, usage: { prompt_tokens: 10, completion_tokens: 0 } });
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

test("each host writes only its own private key to a 600 env file and hands back the public half", () => {
  const dir = mkdtempSync(join(tmpdir(), "lingqitu-keys-"));
  try {
    const szFile = join(dir, "pay.env");
    const usFile = join(dir, "us.env");
    const forUs = writeHostKey("shenzhen", szFile);
    const forShenzhen = writeHostKey("us", usFile);
    assert.match(forUs, /^LINGQITU_PASS_VERIFY_KEY=/);
    assert.match(forShenzhen, /^LINGQITU_USAGE_VERIFY_KEY=/);
    if (process.platform !== "win32") assert.equal(statSync(szFile).mode & 0o777, 0o600);
    const szSigning = readFileSync(szFile, "utf8").match(/^LINGQITU_PASS_SIGNING_KEY=(.+)$/m)?.[1];
    assert.equal(readFileSync(usFile, "utf8").includes("LINGQITU_PASS"), false);
    const pass = signPass(privateKey(szSigning), { uid: "u", tid: "t" });
    assert.equal(readPass(publicKey(forUs.split("=")[1]), pass)?.tid, "t");
    assert.throws(() => writeHostKey("shenzhen", szFile), /already has LINGQITU_PASS_SIGNING_KEY/);
    assert.throws(() => writeHostKey("mars", join(dir, "x.env")), /host must be one of/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
