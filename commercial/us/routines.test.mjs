import assert from "node:assert/strict";
import test from "node:test";
import { handleAccountRoutines, readAccountRoutines } from "./routines.mjs";

const routine = {
  id: "r1",
  name: "Morning",
  prompt: "Check the inbox",
  botId: "bot",
  enabled: true,
  schedule: { type: "once", at: 10 },
  nextRunAt: 10,
  screenshot: "frame",
  sourceThreadId: "thread",
};

test("a routine record keeps the routine and drops the conversation", () => {
  const rows = new Map();
  const refused = handleAccountRoutines("PUT", new URL("http://127.0.0.1/api/account-routines"), { accountId: "acct", routines: [routine] }, "Bearer secret", rows, {});
  assert.equal(refused.status, 503);
  assert.equal(rows.size, 0);
  const saved = handleAccountRoutines("PUT", new URL("http://127.0.0.1/api/account-routines"), { accountId: "acct", routines: [routine] }, "Bearer secret", rows, { LINGQITU_ROUTINE_TOKEN: "secret" });
  assert.equal(saved.status, 200);
  const stored = rows.get("acct").routines[0];
  assert.equal(stored.prompt, "Check the inbox");
  assert.equal(stored.runOn, "cloud");
  assert.equal(Object.hasOwn(stored, "screenshot"), false);
  assert.equal(Object.hasOwn(stored, "sourceThreadId"), false);
  const read = handleAccountRoutines("GET", new URL("http://127.0.0.1/api/account-routines?account=acct"), {}, "Bearer secret", rows, { LINGQITU_ROUTINE_TOKEN: "secret" });
  assert.equal(read.body.routines[0].id, "r1");
  const again = readAccountRoutines({ accountRoutines: [{ accountId: "acct", routines: read.body.routines }] });
  assert.equal(again.get("acct").routines[0].name, "Morning");
});
