import assert from "node:assert/strict";
import test from "node:test";
import { matchTaskBots } from "./core-bot-matcher.mjs";

const NOW = Date.parse("2026-12-21T00:00:00.000Z");

const botCap = (id, opts = {}) => ({
  id: `bot:${id}`,
  kind: "bot",
  botId: id,
  title: opts.title ?? id,
  role: opts.role,
  description: opts.description,
  skills: opts.skills ?? [],
  availability: opts.availability ?? "available",
  commercial: true,
  ...(opts.desktopId ? { desktopId: opts.desktopId } : {}),
});

test("B01 & B02: selects bot with required skill and ignores name-only match", () => {
  const result = matchTaskBots({
    task: { id: "t1", title: "完成竞品分析", brief: "分析行业对手", requiredCapabilities: ["skill:research"] },
    capabilities: [
      botCap("fake-research", { title: "竞品分析专家", skills: [] }),
      botCap("real-ops", { title: "通用助理", skills: ["research"] }),
    ],
    grants: [],
    now: NOW,
  });
  assert.equal(result.recommendedBotId, "real-ops");
  assert.equal(result.status, "approval_required");
  assert.deepEqual(result.candidates[0].matchedCapabilities, ["skill:research"]);
  assert.equal(result.candidates[1].eligible, false);
});

test("B03 & B04: offline and disabled bots are never eligible", () => {
  const offline = matchTaskBots({
    task: { id: "t2", title: "调研", requiredCapabilities: ["skill:research"] },
    capabilities: [botCap("b-off", { skills: ["research"], availability: "offline" })],
    now: NOW,
  });
  assert.equal(offline.status, "offline");
  assert.equal(offline.recommendedBotId, null);

  const disabled = matchTaskBots({
    task: { id: "t3", title: "调研", requiredCapabilities: ["skill:research"] },
    capabilities: [botCap("b-dis", { skills: ["research"], availability: "unavailable" })],
    now: NOW,
  });
  assert.equal(disabled.status, "missing_capability");
  assert.equal(disabled.candidates[0].eligible, false);
});

test("B07: live grant yields matched status; expired/revoked grant requires approval", () => {
  const caps = [botCap("b1", { skills: ["writing"] })];
  const task = { id: "t4", title: "宣传文案", requiredCapabilities: ["skill:writing"] };
  const live = matchTaskBots({
    task,
    capabilities: caps,
    grants: [{ capability: "bot:b1", resourceScope: "tasks/t4.txt", createdAt: new Date(NOW).toISOString() }],
    now: NOW,
  });
  assert.equal(live.status, "matched");
  assert.equal(live.candidates[0].authorization, "granted");

  const revoked = matchTaskBots({
    task,
    capabilities: caps,
    grants: [{ capability: "bot:b1", resourceScope: "tasks/t4.txt", revokedAt: new Date(NOW).toISOString() }],
    now: NOW,
  });
  assert.equal(revoked.status, "approval_required");
  assert.equal(revoked.candidates[0].authorization, "approval_required");
});

test("B10 & B15: blocked dependencies and unknown side effects refuse recommendation", () => {
  const blocked = matchTaskBots({
    task: { id: "t5", title: "上线" },
    capabilities: [botCap("b1")],
    dependencyState: { blocked: true, blockingTaskIds: ["t0"] },
    now: NOW,
  });
  assert.equal(blocked.status, "blocked_dependency");
  assert.deepEqual(blocked.blockingTaskIds, ["t0"]);

  const unknown = matchTaskBots({
    task: { id: "t6", title: "扣款", sideEffectStatus: "unknown" },
    capabilities: [botCap("b1")],
    now: NOW,
  });
  assert.equal(unknown.status, "unknown_side_effect");
  assert.equal(unknown.recommendedBotId, null);
});

test("B11 & B18: missing capability reports gap; tie asks selection; output is deterministic", () => {
  const missing = matchTaskBots({
    task: { id: "t7", title: "开发官网", requiredCapabilities: ["skill:web-dev"] },
    capabilities: [botCap("b1", { skills: ["copywriting"] })],
    now: NOW,
  });
  assert.equal(missing.status, "missing_capability");
  assert.deepEqual(missing.missingCapabilities, ["skill:web-dev"]);

  const tieA = matchTaskBots({
    task: { id: "t8", title: "普通任务" },
    capabilities: [botCap("b2"), botCap("b1")],
    now: NOW,
  });
  const tieB = matchTaskBots({
    task: { id: "t8", title: "普通任务" },
    capabilities: [botCap("b1"), botCap("b2")],
    now: NOW,
  });
  assert.equal(tieA.status, "needs_selection");
  assert.deepEqual(tieA, tieB);
});
