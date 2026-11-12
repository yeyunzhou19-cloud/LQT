import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportSnapshot, importSnapshot } from "./state-migrate.mjs";
import { connectPg } from "./pg.mjs";
import { databaseUrlAllowed, refusedStateFile, stateSettings } from "./store.mjs";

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
