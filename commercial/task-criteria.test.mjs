import test from "node:test";
import assert from "node:assert/strict";
import { cleanCommandResults, cleanCriteria, combineEvidence, criteriaHash, criteriaSnapshot, desktopObservation, nextCriteria, usableObservations } from "./task-criteria.mjs";
import { calculateTaskAcceptance } from "./task-acceptance.mjs";

test("criteria snapshots change revision and reject forged hashes", () => {
  const initial = nextCriteria([{ type: "file_output", expected: { paths: ["./report.md"] }, required: true }]);
  assert.equal(initial.revision, 1);
  assert.equal(initial.criteria[0].expected.paths[0], "report.md");
  const unchanged = nextCriteria(initial.criteria, initial);
  assert.equal(unchanged.revision, 1);
  const changed = nextCriteria([{ type: "file_output", expected: { paths: ["other.md"] } }], initial);
  assert.equal(changed.revision, 2);
  assert.notEqual(changed.hash, initial.hash);
  assert.equal(criteriaSnapshot({ ...initial, hash: "0".repeat(64) }), null);
  assert.equal(cleanCriteria([{ type: "unknown" }]).length, 0);
});

test("desktop observation only carries app, bounded title and relative files", () => {
  const observation = desktopObservation({ app: "Editor", title: "report.md", files: ["/private/a.txt", "../secret", "src/./a.ts", "src/b.ts", "src/b.ts"], content: "never copy" }, "project-1");
  assert.deepEqual(observation.files, ["src/b.ts"]);
  assert.equal(observation.content, undefined);
  assert.equal(observation.source, "desktop_observation");
});

test("command evidence preserves real results but drops secrets and client verdicts", () => {
  const cleaned = cleanCommandResults([
    { command: "node fixture.mjs", exitCode: 0, stdout: "stage-1-command-ok", passed: false, criterionId: "forged" },
    { command: "node secret.mjs", exitCode: 0, stdout: "Authorization: Bearer abcdefghijklmnop\ntoken=supersecret\n-----BEGIN PRIVATE KEY-----\nhidden\n-----END PRIVATE KEY-----" },
    { command: "node fixture.mjs --api-key secret", exitCode: 0, stdout: "do not store" },
    { command: "missing-result" },
  ]);
  assert.equal(cleaned.length, 2);
  assert.equal(cleaned[0].stdout, "stage-1-command-ok");
  assert.equal(cleaned[0].passed, undefined);
  assert.equal(cleaned[0].criterionId, undefined);
  assert.match(cleaned[1].stdout, /Authorization: \[redacted\]/);
  assert.match(cleaned[1].stdout, /token=\[redacted\]/);
  assert.doesNotMatch(cleaned[1].stdout, /supersecret|abcdefghijklmnop|hidden/);
  const merged = combineEvidence({ toolCalls: 0, okToolCalls: 0, commands: 0, filesChanged: [] }, null, { commandResults: cleaned });
  assert.deepEqual(merged.commandResults, cleaned);
});

test("acceptance requires every required criterion and never trusts a passed claim", () => {
  const criteria = nextCriteria([
    { id: "file", type: "file_output", expected: { paths: ["dist/app.js"] } },
    { id: "run", type: "command_execution", expected: { exitCode: 0, stdoutContains: "built" } },
  ]);
  const task = { id: "task-123456", criteria };
  const dispatch = {
    id: "dispatch-123456", taskId: task.id, criteriaSnapshot: criteria,
    evidence: { observations: [{ app: "Terminal", title: "build", files: ["dist/app.js"], observedAt: "2026-12-13T00:00:00Z", source: "desktop_observation" }] },
  };
  const incomplete = calculateTaskAcceptance(task, [dispatch]);
  assert.equal(incomplete.outcome, "incomplete");
  const done = calculateTaskAcceptance(task, [dispatch], { evidence: { commands: [{ command: "pnpm build", exitCode: 0, stdout: "built" }] } });
  assert.equal(done.outcome, "completed");
  const claimed = calculateTaskAcceptance(task, [dispatch], { evidence: { passed: true, accepted: true } });
  assert.equal(claimed.outcome, "incomplete");
  const review = calculateTaskAcceptance({ ...task, criteria: nextCriteria([{ type: "external_state", expected: {} }]) }, []);
  assert.equal(review.outcome, "needs_review");
});

test("old dispatch evidence cannot satisfy revised criteria", () => {
  const old = nextCriteria([{ type: "file_output", expected: { paths: ["old.md"] } }]);
  const current = nextCriteria([{ type: "file_output", expected: { paths: ["new.md"] } }], old);
  const dispatch = { id: "dispatch-123456", criteriaSnapshot: old, evidence: { observations: [{ files: ["old.md", "new.md"], app: "Editor", observedAt: "now", source: "desktop_observation" }] } };
  assert.equal(usableObservations(dispatch, current).length, 0);
  const result = calculateTaskAcceptance({ id: "task-123456", criteria: current }, [dispatch]);
  assert.equal(result.outcome, "incomplete");
  assert.equal(result.evidence.used, 0);
  assert.equal(criteriaHash(current.criteria), current.hash);
});

test("explicit revision mismatch is criteria_changed rather than silently accepted", () => {
  const criteria = nextCriteria([{ type: "human_confirmation" }]);
  const result = calculateTaskAcceptance({ id: "task-123456", criteria }, [], { revision: 99 });
  assert.equal(result.outcome, "criteria_changed");
  assert.equal(result.criteriaRevision, 1);
});

test("combineEvidence keeps the legacy reference fast path without observations", () => {
  const counts = { toolCalls: 0, okToolCalls: 0, commands: 0, filesChanged: [] };
  assert.equal(combineEvidence(counts, null), counts);
});

test("acceptance persists runtime command results aligned to the criteria snapshot", () => {
  const criteria = nextCriteria([{ type: "command_execution", expected: { exitCode: 0, stdoutContains: "stage-1-command-ok" } }]);
  const task = { id: "task-123456", criteria };
  const dispatch = {
    id: "dispatch-123456",
    criteriaSnapshot: criteria,
    evidence: { commandResults: [{ command: "node fixture.mjs", exitCode: 0, stdout: "stage-1-command-ok", passed: false }] },
  };
  const result = calculateTaskAcceptance(task, [dispatch]);
  assert.equal(result.outcome, "completed");
  assert.equal(result.evidence.used, 1);
  assert.equal(result.criteria[0].matched[0].passed, undefined);
});
