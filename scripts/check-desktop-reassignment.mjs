// Run with node --test scripts/check-desktop-reassignment.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { reportRuntimeEvidence, resetDesktopEvidence } from "../commercial/desktop-evidence.mjs";
import { syncDesktopRuntimeTurns } from "../server/desktop-runtime-turns.ts";

const token = "x".repeat(43);
const payOrigin = "http://localhost";
const [taskId, first, second] = [1, 2, 3].map(n => "00000000-0000-4000-8000-00000000000" + n);

for (const status of [200, 409]) {
  test("new assignment after HTTP " + status + " posts independently", async () => {
    resetDesktopEvidence();
    const calls = [];
    const post = assignmentId => reportRuntimeEvidence({
      taskId, assignmentId, token, payOrigin, action: "work",
      observation: { tools: [{ itemId: "one", name: "read", ok: true }] },
      fetchImpl: async (_, init) => {
        calls.push(JSON.parse(init.body).assignmentId);
        return Response.json({ performed: true }, { status: calls.length === 1 ? status : 200 });
      },
    });
    await post(first);
    await post(first);
    const result = await post(second);
    await post(second);
    await post(first);
    assert.deepEqual(calls, [first, second]);
    assert.equal(result.ok, true);
    resetDesktopEvidence();
  });
}

test("polling across direct assignment replacement opens each Bot turn once", async () => {
  const calls = [];
  const row = { id: taskId, status: "verifying", brief: "read", assigneeRef: "bot:b",
    execution: { botDesktopId: "desk", next: { kind: "await_evidence", action: "work" } } };
  const host = {
    payOrigin, token: () => token, desktopId: "desk", bots: () => [{ id: "b" }],
    fetchImpl: async url => Response.json(url.endsWith("/core-agent")
      ? { coreAgent: { goals: [{ tasks: [row] }] } } : { desktopId: "desk" }),
    sendTurn: async turn => calls.push(turn.companyTask.assignmentId),
  };
  for (const id of [first, first, second, second]) {
    row.runtimeAssignmentId = id;
    await syncDesktopRuntimeTurns(host);
  }
  assert.deepEqual(calls, [first, second]);
});
