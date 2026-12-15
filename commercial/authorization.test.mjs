import assert from "node:assert/strict";
import test from "node:test";

import { createGrant, evaluatePolicy, matchingGrant, retainAccountAudit, revokeGrant, writeAudit } from "./authorization.mjs";

const NOW = Date.parse("2026-11-29T00:00:00.000Z");

function tighten(calls) {
  return ({ parent, requested }) => {
    calls.push({ parent, requested });
    if (requested === "custom" || parent === "custom") return { level: "ask", refused: true };
    const rank = { ask: 0, edits: 1, auto: 2, full: 3 };
    if (rank[requested] > rank[parent]) return { level: parent, source: "tightened" };
    return { level: requested, source: "own" };
  };
}

function policy(action, extra, calls) {
  return evaluatePolicy({
    action,
    parentLevel: "full",
    requestedLevel: "full",
    confirm: false,
    grant: null,
    resourceScope: "tasks/note.txt",
    ownerUserId: "user-1",
    now: NOW,
    ...extra,
  }, tighten(calls));
}

test("spend, send, and delete nod, and full is not a nod", () => {
  for (const action of ["delete", "spend", "send"]) {
    const calls = [];
    const refused = policy(action, { confirm: false, approvalMode: "full" }, calls);
    assert.equal(refused.allowed, false);
    assert.equal(refused.executed, false);
    assert.equal(refused.path, "nod");
    assert.equal(refused.nod.granted, false);
    assert.equal(calls.length > 0, true);
  }
  const calls = [];
  const granted = policy("delete", { confirm: true }, calls);
  assert.equal(granted.allowed, true);
  assert.equal(granted.executed, false);
  assert.equal(granted.path, "nod");
  assert.equal(granted.nod.granted, true);
});

test("custom does not travel and a missing grant does not make full into an authorization", () => {
  const calls = [];
  const custom = policy("read", { requestedLevel: "custom" }, calls);
  assert.equal(custom.allowed, false);
  assert.equal(custom.approvalMode, "ask");
  assert.match(custom.reason, /完全自定义/);

  const work = policy("work", {}, calls);
  assert.equal(work.allowed, false);
  assert.equal(work.path, "approval-mode");
  assert.equal(work.executed, false);
  assert.match(work.reason, /还没有授权/);

  const wide = [];
  const clamped = evaluatePolicy({
    action: "read",
    parentLevel: "ask",
    requestedLevel: "full",
    confirm: false,
    grant: null,
    resourceScope: "tasks/note.txt",
    ownerUserId: "user-1",
    now: NOW,
  }, tighten(wide));
  assert.equal(clamped.allowed, true);
  assert.equal(clamped.approvalMode, "ask");
  assert.deepEqual(wide[0], { parent: "ask", requested: "full" });
});

test("expired and revoked grants are ignored, and a grant does not store a model id", () => {
  const tables = { coreGrants: new Map(), coreAudit: new Map() };
  const made = createGrant(tables, "user-1", {
    capability: "desktop-runtime",
    action: "work",
    resourceScope: "tasks/note.txt",
    decisionMode: "ask",
    subjectRef: "11111111-1111-4111-8111-111111111111",
    model: "op-5-5",
    token: "secret-token",
  }, NOW);
  assert.equal(made.status, 200);
  const row = [...tables.coreGrants.values()][0];
  assert.equal(row.model, undefined);
  assert.equal(JSON.stringify(row).includes("op-5-5"), false);
  assert.equal(JSON.stringify(row).includes("secret-token"), false);
  assert.equal(matchingGrant(tables.coreGrants, "user-1", "desktop-runtime", "work", "tasks/note.txt", NOW).id, row.id);

  row.expiresAt = new Date(NOW - 1000).toISOString();
  assert.equal(matchingGrant(tables.coreGrants, "user-1", "desktop-runtime", "work", "tasks/note.txt", NOW), null);
  row.expiresAt = new Date(NOW + 60_000).toISOString();
  assert.equal(revokeGrant(tables, "user-1", row.id, NOW).status, 200);
  assert.equal(matchingGrant(tables.coreGrants, "user-1", "desktop-runtime", "work", "tasks/note.txt", NOW), null);

  const calls = [];
  const escaped = policy("read", { resourceScope: "tasks/../secret" }, calls);
  assert.equal(escaped.allowed, false);
  assert.match(escaped.reason, /超出了授权范围/);

  const audit = writeAudit(tables, {
    id: "audit-1",
    ownerUserId: "user-1",
    actorRef: "user:user-1",
    targetRef: "task:t",
    capability: "desktop-runtime",
    action: "read",
    resourceScope: "tasks/note.txt",
    decision: "completed",
    timestamp: new Date(NOW).toISOString(),
    correlationId: "corr-1",
    notifyKind: "completed",
    token: "secret-token",
  });
  assert.deepEqual(audit.notify, { channel: "email", delivered: false, kind: "completed" });
  assert.equal(audit.token, undefined);
  assert.equal(JSON.stringify(audit).includes("secret-token"), false);
  retainAccountAudit(tables, "user-1", NOW);
  assert.equal(Date.parse(audit.retainUntil) - NOW, 7 * 24 * 60 * 60 * 1000);
});

test("missing or invalid parentLevel and requestedLevel fail closed to ask", () => {
  const calls = [];
  const result = evaluatePolicy({
    action: "read",
    confirm: false,
    grant: null,
    resourceScope: "tasks/note.txt",
    ownerUserId: "user-1",
    now: NOW,
  }, tighten(calls));
  assert.equal(result.allowed, true);
  assert.equal(result.approvalMode, "ask");
  assert.deepEqual(calls[0], { parent: "ask", requested: "ask" });
});
