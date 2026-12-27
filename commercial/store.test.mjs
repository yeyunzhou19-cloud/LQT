import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportSnapshot, importSnapshot } from "./state-migrate.mjs";
import { connectPg } from "./pg.mjs";
import { databaseUrlAllowed, openSnapshot, refusedStateFile, stateSettings } from "./store.mjs";

const url = "postgresql://lingqitu:test-pass@127.0.0.1:5432/lingqitu_test?sslmode=disable";
const snapshot = { users: [["a@b.c", { userId: "u" }]], usersById: [["u", { id: "u", turns: 2 }]], tasks: [], accounts: [], orders: [], feedback: [] };

test("a database url is recognized without treating a file path as one, and accounts.json is refused by name", () => {
  assert.equal(databaseUrlAllowed(url), true);
  assert.equal(databaseUrlAllowed("postgres://lingqitu@127.0.0.1/lingqitu_pay"), true);
  assert.equal(databaseUrlAllowed("/var/lib/lingqitu/pay-state.json"), false);
  assert.equal(databaseUrlAllowed("postgresql://127.0.0.1/lingqitu_pay"), false);
  assert.equal(refusedStateFile("/opt/lingqitu-pay/data/accounts.json"), true);
  assert.equal(refusedStateFile("/var/lib/lingqitu/pay-state.json"), false);
  assert.deepEqual(stateSettings({}, "pay"), { file: false, database: true });
  assert.deepEqual(stateSettings({ LINGQITU_PAY_STATE: "/tmp/pay.json" }, "pay"), { file: true, database: true });
  assert.deepEqual(stateSettings({ LINGQITU_PAY_STATE: "/tmp/pay.json", LINGQITU_PAY_DATABASE_URL: url }, "pay"), { file: false, database: false });
});

test("import copies a snapshot into postgres and export copies it back, never accounts.json", async (t) => {
  let probe;
  try { probe = await connectPg(url); } catch { return t.skip("postgres is not reachable"); }
  await probe.close();
  const dir = mkdtempSync(join(tmpdir(), "lingqitu-snapshot-"));
  const file = join(dir, "pay-state.json");
  const accounts = join(dir, "accounts.json");
  writeFileSync(file, JSON.stringify(snapshot));
  writeFileSync(accounts, JSON.stringify(snapshot));
  const db = await connectPg(url);
  await db.query("delete from lingqitu_snapshot where id = 'pay'");
  await db.close();
  const env = { LINGQITU_PAY_STATE: file, LINGQITU_PAY_DATABASE_URL: url };
  await importSnapshot("pay", env);
  await assert.rejects(importSnapshot("pay", env), /already has a snapshot/);
  await assert.rejects(importSnapshot("pay", { ...env, LINGQITU_PAY_STATE: accounts }), /accounts\.json/);
  const copy = join(dir, "copy.json");
  await exportSnapshot("pay", { ...env, LINGQITU_PAY_STATE: copy });
  assert.deepEqual(JSON.parse(readFileSync(copy, "utf8")), snapshot);
  await assert.rejects(exportSnapshot("pay", { ...env, LINGQITU_PAY_STATE: accounts }), /accounts\.json/);
  const again = await connectPg(url);
  await again.query("delete from lingqitu_snapshot where id = 'pay'");
  await again.close();
});

test("concurrent file snapshot writes and reads keep whole documents", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lingqitu-snapshot-file-"));
  const file = join(dir, "pay-state.json");
  const store = await openSnapshot({ LINGQITU_PAY_STATE: file }, "pay");
  const docs = Array.from({ length: 40 }, (_, n) => ({ n, name: n % 2 === 0 ? "o'clock" : "plain", city: "深圳" }));
  const seen = [];
  const first = store.read();
  const pending = [first];
  for (let n = 0; n < docs.length; n += 1) {
    pending.push(store.write(docs[n]));
    pending.push(store.read().then((doc) => { seen[n] = doc; }));
  }
  await Promise.all(pending);
  assert.equal(await first, null);
  for (let n = 0; n < docs.length; n += 1) assert.deepEqual(seen[n], docs[n]);
  assert.deepEqual(await store.read(), docs[39]);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), docs[39]);
  await store.close();
  await store.write({ n: 41, name: "after close", city: "深圳" });
  assert.deepEqual(await store.read(), { n: 41, name: "after close", city: "深圳" });
});

const payWriter = (env) => openSnapshot(env, "pay", { exclusivePay: true });

test("a killed Pay writer leaves its last claim and releases the file lock", { timeout: 15000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "lingqitu-pay-writer-"));
  const env = { LINGQITU_PAY_STATE: join(dir, "data", "pay.json") };
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { openSnapshot } from ${JSON.stringify(new URL("./store.mjs", import.meta.url).href)};
    const store = await openSnapshot(${JSON.stringify(env)}, "pay", { exclusivePay: true });
    await store.write({ coreIdempotency: [["task", { pending: true }]] });
    process.once("disconnect", () => void store.close());
    process.channel.ref();
    process.send("ready");
  `], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  t.after(() => { if (!child.killed) child.kill("SIGKILL"); });
  const exited = once(child, "exit");
  const [message] = await Promise.race([once(child, "message"), exited]);
  assert.equal(message, "ready");
  await assert.rejects(payWriter(env), { code: "PAY_WRITER_BUSY" });
  const independent = await payWriter({ LINGQITU_PAY_STATE: join(dir, "other.json") });
  await independent.close();
  assert.equal(child.kill("SIGKILL"), true);
  await exited;
  const next = await payWriter(env);
  try {
    assert.deepEqual(await next.read(), { coreIdempotency: [["task", { pending: true }]] });
  } finally {
    await next.close();
  }
  await assert.rejects(next.write({}), /writer closed/);
});

test("only one dedicated PostgreSQL session can own the Pay snapshot", async () => {
  const env = { LINGQITU_PAY_DATABASE_URL: url };
  const first = await payWriter(env);
  try {
    await assert.rejects(payWriter(env), { code: "PAY_WRITER_BUSY" });
  } finally {
    await first.close();
  }
  const next = await payWriter(env);
  await next.close();
});
