import assert from "node:assert/strict";
import test from "node:test";

import {
  applyCriteria,
  attachObservations,
  cleanCommandResults,
  cleanFileContents,
  combineEvidence,
  desktopObservation,
  readCriteriaInput,
  serverObservations,
  storedCriteria,
} from "./task-criteria.mjs";

const files = { id: "files", type: "file_output", description: "笔记在 notes/a.txt", required: true, config: { path: "notes/a.txt" } };

test("a client revision is ignored, and illegal criteria are not stored as a pass", () => {
  const read = readCriteriaInput({ schemaVersion: 1, revision: 9, passed: true, criteria: [files] });
  const created = applyCriteria(null, read);
  assert.equal(created.criteria.revision, 1);
  assert.equal(created.criteria.passed, undefined);
  assert.equal(created.criteria.criteria[0].id, "files");
  const same = applyCriteria(created.criteria, readCriteriaInput({ revision: 40, criteria: [files] }));
  assert.equal(same.criteria.revision, 1);
  const changed = applyCriteria(created.criteria, readCriteriaInput({
    revision: 1,
    criteria: [{ ...files, description: "换成新条件" }],
  }), created.watermark);
  assert.equal(changed.criteria.revision, 2);
  assert.equal(changed.criteria.criteria[0].id, "files");
  const cleared = applyCriteria(changed.criteria, readCriteriaInput(null), changed.watermark);
  assert.equal(cleared.clear, true);
  assert.equal(cleared.watermark, 2);
  const again = applyCriteria(null, readCriteriaInput({ revision: 1, criteria: [files] }), cleared.watermark);
  assert.equal(again.criteria.revision, 3);
  assert.equal(readCriteriaInput("有来源").status, 400);
  assert.equal(readCriteriaInput({ schemaVersion: 2, criteria: [files] }).status, 400);
  assert.equal(readCriteriaInput({ criteria: [files, files] }).status, 400);
  assert.equal(readCriteriaInput({ criteria: [{ ...files, type: "passed" }] }).status, 400);
  assert.equal(readCriteriaInput({ criteria: [] }).status, 400);
  assert.equal(readCriteriaInput({ schemaVersion: 1, passed: true, criteria: [] }).status, 400);
  assert.equal(storedCriteria({ schemaVersion: 1, revision: 3, passed: true, criteria: [{ ...files, type: "nope" }] }), null);
  assert.equal(storedCriteria({ schemaVersion: 1, revision: 4, criteria: [] }), null);
  const emptied = { schemaVersion: 1, revision: 4, criteria: [] };
  assert.equal(applyCriteria(emptied, readCriteriaInput({ criteria: [files] })).criteria.revision, 5);
  assert.equal(applyCriteria(created.criteria, readCriteriaInput({ criteria: [] }), created.watermark).status, 400);
  assert.equal(storedCriteria(undefined), null);
});

test("a desktop observation keeps server identity and drops client links", () => {
  const dispatchId = "11111111-1111-4111-8111-111111111111";
  const runtimeAssignmentId = "22222222-2222-4222-8222-222222222222";
  const forged = "99999999-9999-4999-8999-999999999999";
  const body = {
    okToolCalls: 1,
    filesChanged: ["notes/a.txt", "/etc/passwd", "api-key.txt"],
    tools: [{ itemId: "t1", ok: true, name: "write", criterionId: "files", stdout: "secret-output" }],
    criterionId: "files",
    runtimeId: "forged-runtime",
    turnId: "forged-turn",
    source: "model",
    runtimeAssignmentId: forged,
    observations: [{ criterionId: "files", source: "web", passed: true }],
  };
  assert.equal(desktopObservation(body, { surface: "web", dispatchId, runtimeAssignmentId }), null);
  const observation = desktopObservation(body, {
    surface: "desktop",
    dispatchId,
    runtimeAssignmentId,
    criteriaSnapshot: { schemaVersion: 1, revision: 4, criteria: [files] },
    desktopId: "desk-1",
    turn: { kind: "turn_opened", at: "2026-12-01T00:00:00.000Z", turnId: "forged-turn" },
  });
  assert.deepEqual(observation, {
    tools: [{ itemId: "t1", ok: true, name: "write" }],
    filesChanged: ["notes/a.txt"],
    dispatchId,
    runtimeAssignmentId,
    source: "desktop",
    criteriaRevision: 4,
    criteriaSchemaVersion: 1,
    desktopId: "desk-1",
    turn: { kind: "turn_opened", at: "2026-12-01T00:00:00.000Z" },
  });
  assert.equal(JSON.stringify(observation).includes("criterionId"), false);
  assert.equal(JSON.stringify(observation).includes("forged"), false);
  const counts = { toolCalls: 0, okToolCalls: 1, commands: 2, filesChanged: [] };
  assert.equal(combineEvidence(counts, null), counts);
  assert.deepEqual(combineEvidence(counts, observation).observations, [observation]);
  const again = { ...observation, tools: [{ itemId: "t2", ok: false, name: "edit" }], filesChanged: ["notes/b.txt"] };
  const planted = {
    source: "desktop",
    criterionId: "files",
    passed: true,
    tools: [{ itemId: "forged", ok: true, name: "fake" }],
    filesChanged: ["notes/forged.txt"],
  };
  const kept = combineEvidence(
    { toolCalls: 1, okToolCalls: 3, commands: 0, filesChanged: ["notes/b.txt"] },
    again,
    { ...counts, observations: [observation, planted] },
  );
  assert.equal(kept.okToolCalls, 3);
  assert.deepEqual(kept.filesChanged, ["notes/b.txt"]);
  assert.deepEqual(kept.observations.map((item) => item.tools[0].itemId), ["t1", "t2"]);
  assert.equal(kept.observations[0].criteriaRevision, observation.criteriaRevision);
  assert.equal(kept.observations[1].dispatchId, observation.dispatchId);
  assert.equal(kept.observations[1].runtimeAssignmentId, observation.runtimeAssignmentId);
  assert.equal(kept.observations[1].source, "desktop");
  assert.equal(JSON.stringify(kept).includes("forged"), false);
  assert.equal(JSON.stringify(kept).includes("criterionId"), false);
  const countedOnly = combineEvidence(
    { toolCalls: 0, okToolCalls: 1, commands: 0, filesChanged: [] },
    null,
    { observations: [observation] },
  );
  assert.equal(countedOnly.okToolCalls, 1);
  assert.equal(countedOnly.observations.length, 1);
  let prior = null;
  for (let index = 0; index < 21; index += 1) {
    prior = combineEvidence(counts, { ...observation, tools: [{ itemId: `n${index}`, ok: true, name: "write" }] }, prior);
  }
  assert.equal(prior.observations.length, 20);
  assert.equal(prior.observations[0].tools[0].itemId, "n1");
  assert.equal(prior.observations[19].tools[0].itemId, "n20");
  assert.equal(attachObservations(null, { observations: [observation] }), null);
  assert.equal(serverObservations([{ ...observation, source: "model", criterionId: "files" }]).length, 0);
});

test("command results keep real outcomes and redact credentials and self-reported flags", () => {
  const rows = cleanCommandResults([
    {
      command: "npm test",
      exitCode: 0,
      stdout: "ok token=abcdef123456 Authorization: Bearer abcdefghijkl\n-----BEGIN PRIVATE KEY-----\nsecret\n-----END PRIVATE KEY-----",
      passed: true,
      criterionId: "cmd",
    },
    { command: "node script.js --api-key=abcdef123456", exitCode: 0, stdout: "must not persist" },
    { command: "missing-result" },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].command, "npm test");
  assert.equal(rows[0].exitCode, 0);
  assert.equal(rows[0].stdout.includes("ok"), true);
  assert.equal(rows[0].stdout.includes("abcdef123456"), false);
  assert.equal(rows[0].stdout.includes("abcdefghijkl"), false);
  assert.equal(rows[0].stdout.includes("secret"), false);
  assert.equal(Object.hasOwn(rows[0], "passed"), false);
  assert.equal(Object.hasOwn(rows[0], "criterionId"), false);
  const merged = combineEvidence(
    { toolCalls: 0, okToolCalls: 1, commands: 0, filesChanged: [] },
    null,
    { commandResults: [{ command: "npm test", exitCode: 0, stdout: "ok" }] },
  );
  assert.deepEqual(merged.commandResults, [{ command: "npm test", exitCode: 0, stdout: "ok" }]);
});

test("fileContents bind to observed paths, redact secrets, cap size, and keep task/bot/thread context", () => {
  const dispatchId = "11111111-1111-4111-8111-111111111111";
  const runtimeAssignmentId = "22222222-2222-4222-8222-222222222222";
  const taskId = "33333333-3333-4333-8333-333333333333";
  const large = "a".repeat(9500);
  const cleaned = cleanFileContents([
    { path: "notes/ok.txt", text: "clean verified content" },
    { path: "notes/out.txt", text: "ok Bearer secret_token_123456 password=hunter2" },
    { path: "notes/bin.dat", text: "binary\0payload" },
    { path: "notes/big.txt", text: large },
    { path: "notes/trunc.txt", text: "partial", truncated: true },
    { path: "notes/redact.txt", text: "[redacted]", redacted: true },
    { path: "notes/unbound.txt", text: "ignored" },
    { path: "../escape.txt", text: "ignored" },
  ], ["notes/ok.txt", "notes/out.txt", "notes/bin.dat", "notes/big.txt", "notes/trunc.txt", "notes/redact.txt"]);
  assert.deepEqual(cleaned, [{ path: "notes/ok.txt", text: "clean verified content" }]);

  const observed = desktopObservation({
    tools: [{ itemId: "t1", ok: true, name: "write" }],
    filesChanged: ["notes/out.txt"],
    fileContents: [
      { path: "notes/out.txt", text: "hello world" },
      { path: "notes/invented.txt", text: "forged" },
    ],
  }, {
    surface: "desktop",
    taskId,
    dispatchId,
    runtimeAssignmentId,
    botId: "ada",
    threadId: `bot-ada-task-${taskId}`,
    desktopId: "desk-1",
    criteriaSnapshot: {
      schemaVersion: 1,
      revision: 2,
      criteria: [{ id: "f", type: "file_output", description: "out", required: true, config: { path: "notes/out.txt", contains: "hello" } }],
    },
  });
  assert.equal(observed.taskId, taskId);
  assert.equal(observed.botId, "ada");
  assert.equal(observed.threadId, `bot-ada-task-${taskId}`);
  assert.deepEqual(observed.fileContents, [{ path: "notes/out.txt", text: "hello world" }]);
  assert.deepEqual(serverObservations([observed]), [observed]);
});
