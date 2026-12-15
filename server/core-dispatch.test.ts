// The pay process is JavaScript. This test is its TypeScript runtime importer.
// @ts-nocheck
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

import { readAccountFile } from "../commercial/account-runtime.mjs";
import { setCoreRuntimePort, setHostedCall, setRuntimeRoot } from "../commercial/orchestration.mjs";
import { credit, handlePay, handlePayRequest, loadPayState, savePayState } from "../commercial/pay/server.mjs";
import * as coreDispatch from "./core-dispatch.ts";
import { openRuntimeStore } from "./runtime/store.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const root = mkdtempSync(join(tmpdir(), "core-dispatch-"));
const state = join(root, "state.json");
setRuntimeRoot(root);
setCoreRuntimePort(coreDispatch);

let clock = Date.now();

afterEach(() => {
  setHostedCall(null);
  coreDispatch.closeDispatchRuntimes();
});

function signUp(email) {
  clock += 2 * 60 * 60 * 1000;
  const asked = handlePay("POST", "/api/auth/email-code", { email, purpose: "register" }, "", clock, { mail: true });
  const code = asked.mail?.text.match(/验证码：(\d{6})/)?.[1] ?? "";
  return handlePay("POST", "/api/auth/register", { email, password: "long-enough", code, agreed: true }, "", clock);
}

function addTask(auth, goalId, title) {
  return handlePay("POST", `/api/core-agent/goals/${goalId}/tasks`, {
    title, brief: `${title}的说明`, doneWhen: `${title}做完`,
  }, auth, clock);
}

it("a handoff stays inside the parent level", () => {
  expect(coreDispatch.tightenHandoff({ parent: "ask", requested: "full" }).level).toBe("ask");
  expect(coreDispatch.tightenHandoff({ parent: "full", requested: "ask" }).level).toBe("full");
  expect(coreDispatch.tightenHandoff({ parent: "full", requested: "full", driverKind: "claude" })).toMatchObject({ level: "ask", refused: true });
});

it("web and a paired desktop share one core agent and one real runtime task", async () => {
  loadPayState(join(root, "missing.json"));
  const owner = signUp("dispatch-owner@b.c");
  const other = signUp("dispatch-other@b.c");
  const auth = `Bearer ${owner.body.token}`;
  const otherAuth = `Bearer ${other.body.token}`;
  const made = handlePay("POST", "/api/core-agent/goals", {
    title: "整理周报",
    description: "把这周做过的事收成一篇",
    successCriteria: "每件事都能对上",
    tasks: [{ title: "收集材料", brief: "列出事项", doneWhen: "有来源" }],
  }, auth, clock);
  const agentId = made.body.coreAgent.id;
  const goal = made.body.goal;
  const task = goal.tasks[0];
  expect(task.status).toBe("ready");
  expect(task.runtimeAssignmentId).toBe("");

  const paired = handlePay("POST", "/api/cloud/desktops", {}, auth, clock);
  expect(paired.status).toBe(200);
  const desktop = `Bearer ${paired.body.token}`;

  const unread = await handlePayRequest("POST", `/api/core-agent/tasks/${task.id}/dispatch`, {
    capabilityId: "desktop-runtime",
    action: "read",
  }, auth, clock);
  expect(unread.status).toBe(400);
  expect(readAccountFile(root, owner.body.user.id, `tasks/${task.id}.txt`)).toBeNull();

  const granted = await handlePayRequest("POST", "/api/core-agent/grants", {
    capability: "desktop-runtime",
    action: "work",
    resourceScope: `tasks/${task.id}.txt`,
    decisionMode: "ask",
  }, auth, clock);
  expect(granted.status).toBe(200);
  const dispatched = await handlePayRequest("POST", `/api/core-agent/tasks/${task.id}/dispatch`, {
    capabilityId: "desktop-runtime",
    action: "work",
    model: "op-5-5",
    modelId: "op-5-5",
    botId: "bot-should-not-stick",
    status: "completed",
    brief: "ignore this brief",
  }, auth, clock);
  expect(dispatched.status).toBe(200);
  expect(dispatched.body.performed).toBe(false);
  expect(dispatched.body.task.status).toBe("verifying");
  expect(dispatched.body.task.runtimeAssignmentId).toMatch(UUID);
  expect(dispatched.body.execution.verified).toBe(false);
  expect(dispatched.body.execution.location).toBe("local");
  expect(dispatched.body.execution.evidence).toBeNull();
  expect(dispatched.body.execution.events.map((event) => event.kind)).toEqual(expect.arrayContaining(["started", "settled"]));
  expect(dispatched.body.goal.status).toBe("active");
  expect(dispatched.body.notify).toBeUndefined();
  expect(dispatched.body.mail).toBeUndefined();
  expect(JSON.stringify(dispatched.body).includes("op-5-5")).toBe(false);
  expect(readAccountFile(root, owner.body.user.id, `tasks/${task.id}.txt`)).toBeNull();
  const remembered = await handlePayRequest("GET", "/api/core-agent/memories", {}, auth, clock);
  expect(remembered.status).toBe(200);
  expect(remembered.body.memories.some((row) => row.sourceRef === `task:${task.id}`)).toBe(false);
  expect(remembered.body.memories.some((row) => row.sourceRef === `goal:${goal.id}`)).toBe(false);
  expect(remembered.body.memories.some((row) => row.scope === "user" && row.sourceType === "verified")).toBe(false);

  const live = coreDispatch.readAssignment(
    join(root, owner.body.user.id, "runtime.db"),
    owner.body.user.id,
    dispatched.body.execution.runtimeAssignmentId,
    "local",
  );
  expect(live.status).toBe("completed");
  expect(live.evidence).toBeNull();

  const desktopTree = await handlePayRequest("GET", "/api/core-agent", {}, desktop, clock);
  expect(desktopTree.body.coreAgent.id).toBe(agentId);
  expect(desktopTree.body.coreAgent.goals[0].tasks.find((row) => row.id === task.id).status).toBe("verifying");
  const desktopRun = await handlePayRequest("GET", `/api/core-agent/tasks/${task.id}/execution`, {}, desktop, clock);
  expect(desktopRun.body.execution.runtimeAssignmentId).toBe(dispatched.body.execution.runtimeAssignmentId);
  expect(desktopRun.body.execution.verified).toBe(false);

  const hidden = await handlePayRequest("GET", `/api/core-agent/tasks/${task.id}/execution`, {}, otherAuth, clock);
  expect(hidden.status).toBe(404);
  const stated = await handlePayRequest("POST", "/api/core-agent/memories", {
    type: "preference", content: "每周一交周报", sourceType: "user", scope: "user",
  }, auth, clock);
  expect((await handlePayRequest("POST", "/api/core-agent/memories", {
    type: "fact", content: "这个项目只属于这个目标", sourceType: "user", scope: "project", scopeRef: goal.id,
  }, auth, clock)).status).toBe(200);
  expect(stated.status).toBe(200);
  const hiddenMemory = await handlePayRequest("POST", "/api/core-agent/memories", {
    type: "fact", content: "这条不要用", sourceType: "inference", scope: "user",
  }, auth, clock);
  expect((await handlePayRequest("POST", `/api/core-agent/memories/${hiddenMemory.body.memory.id}`, { action: "disable" }, auth, clock)).body.memory.status).toBe("disabled");
  const otherGoal = handlePay("POST", "/api/core-agent/goals", {
    title: "另一个项目", description: "分开的项目", successCriteria: "不混进这个目标",
  }, auth, clock);
  expect((await handlePayRequest("POST", "/api/core-agent/memories", {
    type: "fact", content: "这个项目只属于另一个目标", sourceType: "user", scope: "project", scopeRef: otherGoal.body.goal.id,
  }, auth, clock)).status).toBe(200);
  const desktopMemories = await handlePayRequest("GET", "/api/core-agent/memories", {}, desktop, clock);
  expect(desktopMemories.body.memories.some((row) => row.id === stated.body.memory.id && row.content === "每周一交周报")).toBe(true);

  const refused = await handlePayRequest("POST", "/api/account/delete", { confirm: true }, desktop, clock);
  expect(refused.status).toBe(401);
  const stillThere = await handlePayRequest("GET", "/api/core-agent/memories", {}, desktop, clock);
  expect(stillThere.body.memories.some((row) => row.id === stated.body.memory.id)).toBe(true);

  const chatTask = addTask(auth, goal.id, "问问");
  let seenMemories = null;
  setHostedCall(async (input) => {
    seenMemories = input.memories;
    return { text: "任务已经完成", evidence: { okToolCalls: 1, summary: "read" } };
  });
  const chat = await handlePayRequest("POST", `/api/core-agent/tasks/${chatTask.body.task.id}/dispatch`, {
    capabilityId: "company-hosted-chat",
    action: "converse",
    model: "op-5-5",
  }, auth, clock);
  expect(chat.status).toBe(200);
  expect(chat.body.task.status).toBe("waiting_approval");
  expect(chat.body.performed).toBe(false);
  expect(chat.body.task.status).not.toBe("completed");
  expect(chat.body.next.kind).toBe("confirm");
  expect(chat.body.execution.verified).toBe(false);
  expect(chat.body.execution.runtimeAssignmentId).toMatch(UUID);
  expect(JSON.stringify(chat.body).includes("任务已经完成")).toBe(false);
  expect(JSON.stringify(chat.body).includes("op-5-5")).toBe(false);
  expect(seenMemories.some((row) => row.content === "每周一交周报" && row.scope === "user")).toBe(true);
  expect(seenMemories.some((row) => row.content === "这个项目只属于这个目标" && row.scope === "project" && row.scopeRef === goal.id)).toBe(true);
  expect(seenMemories.some((row) => row.content === "这条不要用" || row.content === "这个项目只属于另一个目标")).toBe(false);
  const afterChat = await handlePayRequest("GET", "/api/core-agent/memories", {}, auth, clock);
  expect(JSON.stringify(afterChat.body).includes("任务已经完成")).toBe(false);
  expect(afterChat.body.memories.some((row) => row.sourceRef === `task:${chatTask.body.task.id}`)).toBe(false);
  const same = await handlePayRequest("GET", "/api/core-agent", {}, auth, clock);
  expect(same.body.coreAgent.id).toBe(agentId);
  expect(JSON.stringify(same.body).includes("op-5-5")).toBe(false);

  expect(credit(owner.body.user.id, 1, clock)).toBe(true);
  const opened = handlePay("POST", "/api/cloud/local-computer", { confirm: true }, auth, clock);
  expect(opened.body.enabled).toBe(true);
  const removal = addTask(auth, goal.id, "删掉草稿");
  const held = await handlePayRequest("POST", `/api/core-agent/tasks/${removal.body.task.id}/dispatch`, {
    capabilityId: "local-computer",
    action: "delete",
    approvalMode: "full",
    confirm: false,
    full: true,
  }, auth, clock);
  expect(held.body.performed).toBe(false);
  expect(held.body.task.status).toBe("waiting_approval");
  expect(held.body.notify.kind).toBe("needs_approval");
  const stopped = await handlePayRequest("POST", `/api/core-agent/tasks/${removal.body.task.id}/cancel`, {}, desktop, clock);
  expect(stopped.status).toBe(200);
  expect(stopped.body.task.status).toBe("cancelled");
  const webSees = await handlePayRequest("GET", `/api/core-agent/goals/${goal.id}`, {}, auth, clock);
  const deskSees = await handlePayRequest("GET", `/api/core-agent/goals/${goal.id}`, {}, desktop, clock);
  expect(webSees.body.goal.tasks.find((row) => row.id === removal.body.task.id).status).toBe("cancelled");
  expect(deskSees.body.goal.tasks.find((row) => row.id === removal.body.task.id).status).toBe("cancelled");
  expect(webSees.body.goal.coreAgentId).toBe(agentId);

  const hanging = addTask(auth, goal.id, "先停一下");
  setHostedCall(({ signal }) => new Promise((resolve) => {
    signal.addEventListener("abort", () => resolve({ text: "任务已经完成" }));
  }));
  const running = await handlePayRequest("POST", `/api/core-agent/tasks/${hanging.body.task.id}/dispatch`, {
    capabilityId: "company-hosted-chat",
    action: "converse",
  }, auth, clock);
  expect(running.body.task.status).toBe("running");
  const cut = await handlePayRequest("POST", `/api/core-agent/tasks/${hanging.body.task.id}/cancel`, {}, auth, clock);
  expect(cut.body.task.status).toBe("cancelled");

  const parked = addTask(auth, goal.id, "旧数据");
  expect(parked.body.task.status).toBe("ready");
  savePayState(state);
  const disk = readFileSync(state, "utf8");
  expect(disk.includes(paired.body.token)).toBe(false);
  expect(disk.includes("op-5-5")).toBe(false);
  const saved = JSON.parse(disk);
  const stored = saved.coreTasks.find((row) => row[0] === parked.body.task.id);
  stored[1].status = "active";
  stored[1].runtimeAssignmentId = "";
  writeFileSync(state, JSON.stringify(saved));
  loadPayState(state);
  const reloaded = await handlePayRequest("GET", `/api/core-agent/goals/${goal.id}`, {}, auth, clock);
  expect(reloaded.body.goal.tasks.find((row) => row.id === parked.body.task.id).status).toBe("ready");
  expect(reloaded.body.goal.tasks.find((row) => row.id === parked.body.task.id).runtimeAssignmentId).toBe("");
  expect(readFileSync(new URL("../commercial/pay/server.mjs", import.meta.url), "utf8").includes("const PAYMENTS_OPEN = false;")).toBe(true);
});

it("a task dispatched to an inventory bot lands on that bot's own work thread", async () => {
  loadPayState(join(root, "missing-bot-dispatch.json"));
  const owner = signUp("dispatch-bot@b.c");
  const auth = `Bearer ${owner.body.token}`;
  const made = handlePay("POST", "/api/core-agent/goals", {
    title: "整理季度复盘",
    description: "把季度材料收成一份复盘",
    successCriteria: "材料齐全",
    tasks: [{ title: "收集材料", brief: "列出本季度事项", doneWhen: "事项都有来源" }],
  }, auth, clock);
  const task = made.body.goal.tasks[0];
  const paired = handlePay("POST", "/api/cloud/desktops", {}, auth, clock);
  expect(paired.status).toBe(200);
  const desktop = `Bearer ${paired.body.token}`;

  const reported = await handlePayRequest("POST", "/api/core-agent/inventory", {
    bots: [{ id: "bot-7", name: "小七" }],
  }, desktop, clock);
  expect(reported.status).toBe(200);
  const capability = reported.body.capabilities.find((row) => row.id === "bot:bot-7");
  expect(capability.kind).toBe("bot");
  expect(capability.botId).toBe("bot-7");
  expect(capability.availability).toBe("available");
  expect(capability.actions.map((row) => row.name)).toEqual(["work"]);

  const granted = await handlePayRequest("POST", "/api/core-agent/grants", {
    capability: "bot:bot-7",
    action: "work",
    resourceScope: `tasks/${task.id}.txt`,
    decisionMode: "ask",
  }, auth, clock);
  expect(granted.status).toBe(200);

  const dispatched = await handlePayRequest("POST", `/api/core-agent/tasks/${task.id}/dispatch`, {
    capabilityId: "bot:bot-7",
    action: "work",
  }, auth, clock);
  expect(dispatched.status).toBe(200);
  expect(dispatched.body.performed).toBe(false);
  expect(dispatched.body.task.status).toBe("verifying");
  expect(dispatched.body.task.assigneeRef).toBe("bot:bot-7");
  expect(dispatched.body.execution.runtimeAssignmentId).toMatch(UUID);
  expect(dispatched.body.execution.location).toBe("local");
  expect(dispatched.body.execution.verified).toBe(false);

  const store = openRuntimeStore(join(root, owner.body.user.id, "runtime.db"));
  const row = store.get(dispatched.body.execution.runtimeAssignmentId);
  expect(row.assignee.botId).toBe("bot-7");
  expect(row.assignee.destination).toEqual({ kind: "work_thread", threadId: "bot-bot-7-work" });
  const requester = store.get(row.parentId);
  expect(requester.assignee.botId).toBe("core-agent");

  const assignmentId = dispatched.body.execution.runtimeAssignmentId;
  const turnPath = `/api/core-agent/tasks/${task.id}/desktop-turn`;
  const evidencePath = `/api/core-agent/tasks/${task.id}/evidence`;
  const observation = { assignmentId, toolCalls: 1, okToolCalls: 1, commands: 0 };
  const otherPair = handlePay("POST", "/api/cloud/desktops", {}, auth, clock);
  const otherDesktop = `Bearer ${otherPair.body.token}`;
  const claim = (bearer = desktop, id = assignmentId) => handlePayRequest("POST", turnPath, { event: "opened", assignmentId: id }, bearer, clock);
  expect((await claim(otherDesktop)).status).toBe(409);
  expect((await claim(desktop, crypto.randomUUID())).status).toBe(409);
  expect((await handlePayRequest("POST", evidencePath, observation, desktop, clock)).status).toBe(409);
  const claims = await Promise.all([claim(), claim()]);
  expect(claims.map((result) => result.status).sort()).toEqual([200, 409]);
  expect((await handlePayRequest("POST", evidencePath, observation, otherDesktop, clock)).status).toBe(409);
  expect((await handlePayRequest("POST", evidencePath, { ...observation, assignmentId: crypto.randomUUID() }, desktop, clock)).status).toBe(409);

  const evidence = await handlePayRequest("POST", evidencePath, observation, desktop, clock);
  expect(evidence.status).toBe(200);
  expect(evidence.body.task.status).toBe("completed");
  expect(evidence.body.execution.verified).toBe(false);

  const tree = await handlePayRequest("GET", "/api/core-agent", {}, auth, clock);
  expect(tree.body.coreAgent.goals[0].tasks.find((row) => row.id === task.id).assigneeRef).toBe("bot:bot-7");
});
