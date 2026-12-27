import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { handlePay, loadPayState, savePayState } from "./server.mjs";
import { authorizeTask } from "../../site/public/app/dispatch.js";
import {
  createGoal,
  editBody,
  goalCreateBody,
  generateCorePlanRequest, loadCoreAgent, loadGoalExecutionPlan, loadTaskBotMatches, paintBotMatch, paintExecutionPlan, planActionRequest,
  milestoneCreateBody,
  paintDraft,
  paintGoals,
  postCoreAction,
  postCoreCreateChild,
  postCoreEdit,
  presentTree,
  statusBody,
  taskCreateBody,
  taskStatusLabel,
  tasksFromRows,
} from "../../site/public/app/goals.js";
import { taskStatusLabel as desktopTaskStatusLabel } from "../../site/public/app/dispatch.js";

const PAY = "http://127.0.0.1:8787";
const MAIL = { mail: true };
const DIRTY = {
  action: "complete",
  status: "completed",
  choices: [{ message: { role: "assistant", content: "目标已经全部做完" } }],
  assistantText: "目标已经全部做完",
  assistant: "目标已经全部做完",
  role: "assistant",
  messages: [{ role: "assistant", content: "目标已经全部做完" }],
  assigneeRef: "bot-should-not-be-agent",
  runtimeAssignmentId: "run-should-stay-empty",
};

function mailedCode(email) {
  const asked = handlePay("POST", "/api/auth/email-code", { email, purpose: "register" }, "", Date.now(), MAIL);
  assert.equal(asked.status, 200);
  return asked.mail?.text.match(/验证码：(\d{6})/)?.[1];
}

function signUp(email) {
  const code = mailedCode(email);
  return handlePay("POST", "/api/auth/register", { email, password: "long-enough", code, agreed: true }, "");
}

function payFetch(calls) {
  return async (url, init) => {
    const parsed = new URL(String(url));
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" && init.body ? JSON.parse(init.body) : undefined;
    const auth = new Headers(init?.headers).get("authorization") ?? "";
    calls.push({ method, path: parsed.pathname, body, auth, origin: parsed.origin });
    const result = handlePay(method, parsed.pathname, body ?? {}, auth);
    return new Response(JSON.stringify(result.body), { status: result.status });
  };
}

function documentStub() {
  function createElement(tag) {
    const node = {
      tag,
      children: [],
      dataset: {},
      style: {},
      attributes: {},
      className: "",
      textContent: "",
      hidden: false,
      value: "",
      append(...kids) { node.children.push(...kids); },
      replaceChildren(...kids) { node.children = []; node.append(...kids); },
      setAttribute(name, value) { node.attributes[name] = String(value); },
      addEventListener() {},
    };
    return node;
  }
  return {
    createElement,
    createTextNode(text) {
      return { textContent: String(text), children: [], dataset: {}, style: {}, attributes: {} };
    },
  };
}

function walk(node, visit) {
  visit(node);
  for (const child of node.children || []) walk(child, visit);
}

function visibleText(node) {
  const parts = [];
  walk(node, (item) => {
    if (item.textContent) parts.push(item.textContent);
    for (const value of Object.values(item.dataset || {})) parts.push(String(value));
    for (const value of Object.values(item.attributes || {})) parts.push(String(value));
  });
  return parts.join("\n");
}

function buttons(node) {
  const found = [];
  walk(node, (item) => {
    if (item.dataset?.action) found.push(`${item.dataset.kind || ""}:${item.dataset.action}`);
  });
  return found;
}

test("a goal draft keeps the person's fields and leaves out model replies", () => {
  const source = readFileSync(new URL("../../site/public/app/goals.js", import.meta.url), "utf8");
  const page = readFileSync(new URL("../../site/public/app/index.html", import.meta.url), "utf8");
  assert.equal(source.includes("routeLk666Chat"), false);
  assert.equal(source.includes("enqueue"), false);
  assert.equal(source.includes("MEMORY.md"), false);
  assert.equal(source.includes("innerHTML"), false);
  assert.equal(page.includes("innerHTML"), false);
  assert.match(page, /id="goals-mail"/);
  assert.match(page, /将用邮件通知/);
  assert.equal(page.includes("routeLk666Chat"), false);
  const summary = page.match(/function showGoalSummary\(\) \{[\s\S]*?\n      \}/);
  const confirm = page.match(/async function confirmGoal\(\) \{[\s\S]*?\n      \}/);
  assert.match(summary[0], /goalCreateBody\(/);
  assert.equal(summary[0].includes("createGoal"), false);
  assert.match(confirm[0], /createGoal\(/);
  const goals = page.indexOf('id="goals"');
  const guidance = page.indexOf('id="purchase-guidance"');
  const gate = page.indexOf('id="gate"');
  const desk = page.indexOf('id="desk"');
  const chat = page.indexOf('id="chat"');
  assert.equal(page.match(/id="goals"/g).length, 1);
  assert.ok(goals < guidance && guidance < gate && gate < desk && desk < chat);
  assert.match(page, /id="goals" hidden/);
  assert.match(page, /id="desk" hidden/);
  assert.match(page, /id="chat" hidden/);
  assert.match(page, /#chat"\)\.hidden = !talking/);
  assert.match(page, /#goals"\)\.hidden = false/);
  assert.equal(page.includes('#goals").hidden = !talking'), false);
  assert.equal(/Agent 数量|个智能体|个 Agent/.test(page + source), false);
  assert.equal(source.includes("尚未派发"), false);
  assert.equal(source.includes("这些任务还没有派发"), false);
  assert.equal(taskStatusLabel("ready"), "待派发");
  assert.equal(desktopTaskStatusLabel("ready"), taskStatusLabel("ready"));
  assert.equal(taskStatusLabel("running"), "执行中");

  assert.equal(statusBody("edit"), null);
  assert.equal(statusBody("finish"), null);
  assert.deepEqual(statusBody("complete"), { action: "complete" });
  const rows = tasksFromRows([
    { key: "a", title: "收集", brief: "列出", doneWhen: "有来源", parentKey: "" },
    { key: "b", title: "  ", brief: "", doneWhen: "", parentKey: "" },
    { key: "c", title: "写成", brief: "写", doneWhen: "覆盖", parentKey: "a" },
  ]);
  assert.equal(rows.tasks.length, 2);
  assert.equal(rows.tasks[1].parentIndex, 0);
  assert.equal(tasksFromRows([{ key: "c", title: "写成", brief: "写", doneWhen: "覆盖", parentKey: "missing" }]).message, "父任务不对。");
  assert.equal(goalCreateBody({ title: "  ", description: "描述", successCriteria: "标准" }).message, "先写目标标题。");
  assert.equal(goalCreateBody({ title: "标题", description: "描述", successCriteria: "标准", dueAt: "2026-02-31" }).message, "截止日期不对。");
  assert.equal(goalCreateBody({ title: "测".repeat(81), description: "描述", successCriteria: "标准" }).message, "写得太长了。");

  const built = goalCreateBody({
    title: " 整理周报 ",
    description: "把这周做过的事收成一篇",
    successCriteria: "每件事都能对上",
    priority: "high",
    dueAt: "2026-12-31",
    milestones: [{ title: "初稿" }, { title: "  " }, { title: "定稿" }],
    tasks: rows.tasks,
    conversationId: "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA",
    ...DIRTY,
  });
  assert.equal(built.ok, true);
  assert.deepEqual(built.body, {
    title: "整理周报",
    description: "把这周做过的事收成一篇",
    successCriteria: "每件事都能对上",
    priority: "high",
    dueAt: "2026-12-31",
    milestones: [{ title: "初稿", order: 0 }, { title: "定稿", order: 1 }],
    tasks: [
      { title: "收集", brief: "列出", doneWhen: "有来源" },
      { title: "写成", brief: "写", doneWhen: "覆盖", parentIndex: 0 },
    ],
    conversationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  });
  const edited = editBody("goal", {
    title: "核对后的周报",
    description: "描述还在",
    successCriteria: "标准还在",
    priority: "normal",
    dueAt: "",
    ...DIRTY,
  });
  assert.deepEqual(edited.body, {
    action: "edit",
    title: "核对后的周报",
    description: "描述还在",
    successCriteria: "标准还在",
    priority: "normal",
    dueAt: "",
  });
  assert.equal(JSON.stringify(milestoneCreateBody({ title: "初稿", assigneeRef: "bot-1" }).body).includes("bot-1"), false);
  assert.equal(taskCreateBody({ title: "任务", brief: "说明", doneWhen: "完成了", parentTaskId: "not-a-task" }).message, "父任务不对。");
  assert.equal(JSON.stringify(taskCreateBody({ title: "任务", brief: "说明", doneWhen: "做完", runtimeAssignmentId: "run-1" }).body).includes("run-1"), false);
});

test("the goal view shows the task structure and not an agent count", () => {
  const document = documentStub();
  const list = document.createElement("div");
  const parent = "11111111-1111-4111-8111-111111111111";
  const child = "22222222-2222-4222-8222-222222222222";
  const view = paintGoals(document, list, {
    displayName: "不要展示助理数量",
    goals: [{
      id: "33333333-3333-4333-8333-333333333333",
      title: "整理周报",
      description: "把这周做过的事收成一篇",
      successCriteria: "每件事都能对上",
      status: "active",
      priority: "high",
      dueAt: "2026-12-31",
      sourceConversationId: parent,
      milestones: [{ id: "44444444-4444-4444-8444-444444444444", title: "初稿", status: "paused", order: 0 }],
      tasks: [
        { id: parent, title: "收集材料", brief: "列出事项", doneWhen: "有来源", status: "active", parentTaskId: "", assigneeRef: "bot-smuggled", runtimeAssignmentId: "run-smuggled" },
        { id: child, title: "写成稿", brief: "按清单写", doneWhen: "覆盖清单", status: "active", parentTaskId: parent, assigneeRef: "bot-smuggled", runtimeAssignmentId: "run-smuggled" },
      ],
    }],
  });
  const text = visibleText(list);
  assert.match(view.progress, /目标 1 个进行中/);
  assert.match(view.progress, /任务 2 个待派发/);
  assert.equal(view.progress.includes("尚未派发"), false);
  assert.equal(view.progress.includes("这些任务还没有派发"), false);
  assert.equal(view.progress.includes("不要展示助理数量"), false);
  assert.match(text, /整理周报/);
  assert.match(text, /每件事都能对上/);
  assert.match(text, /初稿/);
  assert.match(text, /已暂停/);
  assert.match(text, /收集材料/);
  assert.match(text, /写成稿/);
  assert.match(text, /待派发/);
  assert.equal(text.includes("尚未派发"), false);
  assert.equal(text.includes("进行中\n尚未派发"), false);
  assert.match(text, /已记下创建时的对话/);
  assert.equal(text.includes("bot-smuggled"), false);
  assert.equal(text.includes("run-smuggled"), false);
  assert.equal(text.includes("不要展示助理数量"), false);
  assert.equal(/个助理|Agent/.test(text + view.progress), false);
  assert.ok(buttons(list).includes("goal:pause"));
  assert.ok(buttons(list).includes("goal:complete"));
  assert.ok(buttons(list).includes("task:archive"));
  assert.ok(buttons(list).includes("task:authorize"));
  assert.ok(buttons(list).includes("task:dispatch"));
  assert.ok(buttons(list).includes("milestone:resume"));
  let childMargin = "";
  walk(list, (item) => {
    if (item.dataset?.item === child) childMargin = item.style.marginLeft;
  });
  assert.equal(childMargin, "16px");

  const summary = document.createElement("div");
  const drafted = paintDraft(document, summary, {
    title: "整理周报",
    description: "把这周做过的事收成一篇",
    successCriteria: "每件事都能对上",
    tasks: [{ title: "收集材料", brief: "列出事项", doneWhen: "有来源" }],
  });
  assert.equal(drafted.ok, true);
  assert.equal(buttons(summary).length, 0);
  assert.match(visibleText(summary), /待派发/);
  assert.equal(visibleText(summary).includes("尚未派发"), false);
  assert.equal(visibleText(summary).includes("会记下当前这组对话"), false);
});

test("a signed-in page can create, reread, and change a goal, and a signed-out page cannot", async () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(server, /const PAYMENTS_OPEN = false;/);
  const calls = [];
  const fetchImpl = payFetch(calls);
  const owner = signUp("goal-page@b.c");
  const other = signUp("goal-page-other@b.c");
  const token = owner.body.token;
  const otherToken = other.body.token;
  assert.equal(handlePay("GET", "/api/core-agent", {}, "").status, 401);
  assert.equal(handlePay("POST", "/api/core-agent/goals", { title: "看不见", description: "描述", successCriteria: "标准" }, "").status, 401);

  const quiet = await createGoal({ fetchImpl, payOrigin: PAY, token: "", fields: { title: "不会发出去", description: "描述", successCriteria: "标准" } });
  assert.equal(quiet.ok, false);
  assert.equal(calls.length, 0);
  const foreign = await loadCoreAgent({ fetchImpl, payOrigin: "https://us.vgyryo.com", token });
  assert.equal(foreign.ok, false);
  assert.equal(calls.length, 0);
  const anonymous = await loadCoreAgent({ fetchImpl, payOrigin: PAY, token: "ab".repeat(32) });
  assert.equal(anonymous.ok, false);
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.message, "网络错误，稍后重试");

  const file = join(mkdtempSync(join(tmpdir(), "pay-goal-page-")), "state.json");
  savePayState(file);
  const convo = "11111111-1111-4111-8111-111111111111";
  const theirs = "22222222-2222-4222-8222-222222222222";
  const saved = JSON.parse(readFileSync(file, "utf8"));
  saved.conversations.push(
    [convo, { id: convo, userId: owner.body.user.id, title: "来源", createdAt: 1, updatedAt: 1, messages: [{ role: "assistant", content: "目标已经全部做完" }] }],
    [theirs, { id: theirs, userId: other.body.user.id, title: "别人的", createdAt: 1, updatedAt: 1, messages: [] }],
  );
  writeFileSync(file, JSON.stringify(saved));
  loadPayState(file);

  const wrong = await createGoal({
    fetchImpl, payOrigin: PAY, token,
    fields: { title: "整理周报", description: "描述要在", successCriteria: "标准要在", conversationId: theirs, ...DIRTY },
  });
  assert.equal(wrong.status, 404);
  assert.equal(wrong.message, "没有这组对话。");
  assert.equal((await loadCoreAgent({ fetchImpl, payOrigin: PAY, token })).coreAgent, null);

  const fields = {
    title: "整理周报",
    description: "把这周做过的事收成一篇",
    successCriteria: "每件事都能对上",
    priority: "high",
    dueAt: "2026-12-31",
    milestones: [{ title: "初稿" }, { title: "定稿" }],
    tasks: [
      { title: "收集材料", brief: "列出事项", doneWhen: "有来源" },
      { title: "写成稿", brief: "按清单写", doneWhen: "覆盖清单", parentIndex: 0 },
    ],
    conversationId: convo,
    ...DIRTY,
  };
  const created = await createGoal({ fetchImpl, payOrigin: PAY, token, fields });
  assert.equal(created.ok, true);
  assert.equal(created.goal.status, "active");
  assert.equal(created.goal.sourceConversationId, convo);
  const posted = calls.find((call) => call.method === "POST" && call.path === "/api/core-agent/goals" && call.body?.conversationId === convo);
  assert.equal(JSON.stringify(posted.body).includes("目标已经全部做完"), false);
  assert.equal(posted.body.action, undefined);
  assert.equal(posted.body.choices, undefined);
  assert.equal(posted.body.assistantText, undefined);
  assert.equal(posted.body.role, undefined);
  assert.equal(posted.body.messages, undefined);
  assert.equal(posted.body.assigneeRef, undefined);
  assert.equal(posted.body.runtimeAssignmentId, undefined);
  assert.equal(posted.body.tasks[1].parentIndex, 0);
  assert.equal(posted.origin, PAY);
  const parent = created.goal.tasks.find((row) => row.title === "收集材料");
  const child = created.goal.tasks.find((row) => row.title === "写成稿");
  assert.equal(child.parentTaskId, parent.id);
  for (const task of created.goal.tasks) {
    assert.equal(task.status, "ready");
    assert.equal(task.assigneeRef, "");
    assert.equal(task.runtimeAssignmentId, "");
  }

  const loaded = await loadCoreAgent({ fetchImpl, payOrigin: PAY, token });
  assert.equal(loaded.ok, true);
  assert.equal(loaded.coreAgent.goals.length, 1);
  assert.equal(loaded.coreAgent.goals[0].title, "整理周报");
  assert.equal(presentTree(loaded.coreAgent).goals[0].tasks[1].depth, 1);
  const hidden = await loadCoreAgent({ fetchImpl, payOrigin: PAY, token: otherToken });
  assert.equal(hidden.coreAgent, null);
  assert.equal(JSON.stringify(hidden).includes("整理周报"), false);

  const renamed = await postCoreEdit({
    fetchImpl, payOrigin: PAY, token, kind: "goal", id: created.goal.id,
    fields: { title: "核对后的周报", description: fields.description, successCriteria: fields.successCriteria, priority: "high", dueAt: "2026-12-31", ...DIRTY },
  });
  assert.equal(renamed.ok, true);
  assert.equal(renamed.goal.title, "核对后的周报");
  assert.equal(renamed.goal.status, "active");
  const editCall = calls.find((call) => call.path === `/api/core-agent/goals/${created.goal.id}` && call.body?.action === "edit");
  assert.equal(editCall.body.status, undefined);
  assert.equal(editCall.body.choices, undefined);
  assert.deepEqual(editCall.body, {
    action: "edit", title: "核对后的周报", description: fields.description, successCriteria: fields.successCriteria, priority: "high", dueAt: "2026-12-31",
  });

  const paused = await postCoreAction({ ...DIRTY, fetchImpl, payOrigin: PAY, token, kind: "goal", id: created.goal.id, action: "pause" });
  assert.equal(paused.goal.status, "paused");
  const pauseCall = calls.find((call) => call.path === `/api/core-agent/goals/${created.goal.id}` && call.body?.action === "pause");
  assert.deepEqual(pauseCall.body, { action: "pause" });
  const pausedAgain = await postCoreAction({ fetchImpl, payOrigin: PAY, token, kind: "goal", id: created.goal.id, action: "pause" });
  assert.equal(pausedAgain.ok, false);
  assert.equal(pausedAgain.status, 409);
  assert.equal(pausedAgain.message, "这一步现在不能做。");
  assert.equal((await loadCoreAgent({ fetchImpl, payOrigin: PAY, token })).coreAgent.goals[0].status, "paused");
  assert.equal((await postCoreAction({ fetchImpl, payOrigin: PAY, token, kind: "milestone", id: created.goal.milestones[0].id, action: "resume" })).status, 409);

  const resumed = await postCoreAction({ fetchImpl, payOrigin: PAY, token, kind: "goal", id: created.goal.id, action: "resume" });
  assert.equal(resumed.goal.status, "active");
  const milestonePaused = await postCoreAction({ fetchImpl, payOrigin: PAY, token, kind: "milestone", id: created.goal.milestones[0].id, action: "pause" });
  assert.equal(milestonePaused.milestone.status, "paused");
  const taskDone = await postCoreAction({ fetchImpl, payOrigin: PAY, token, kind: "task", id: child.id, action: "complete" });
  assert.equal(taskDone.task.status, "completed");
  assert.equal(taskDone.task.assigneeRef, "");
  assert.equal(taskDone.task.runtimeAssignmentId, "");
  const added = await postCoreCreateChild({
    fetchImpl, payOrigin: PAY, token, goalId: created.goal.id, kind: "task",
    fields: { title: "再核对", brief: "对着清单看一遍", doneWhen: "没有漏项", parentTaskId: parent.id, ...DIRTY },
  });
  assert.equal(added.ok, true);
  assert.equal(added.task.parentTaskId, parent.id);
  assert.equal(added.task.assigneeRef, "");
  const childCall = calls.find((call) => call.path === `/api/core-agent/goals/${created.goal.id}/tasks`);
  assert.equal(childCall.body.action, undefined);
  assert.equal(childCall.body.choices, undefined);
  assert.deepEqual(childCall.body, { title: "再核对", brief: "对着清单看一遍", doneWhen: "没有漏项", parentTaskId: parent.id });

  const completed = await postCoreAction({ fetchImpl, payOrigin: PAY, token, kind: "goal", id: created.goal.id, action: "complete" });
  assert.equal(completed.goal.status, "completed");
  const blockedTask = await postCoreAction({ fetchImpl, payOrigin: PAY, token, kind: "task", id: parent.id, action: "complete" });
  assert.equal(blockedTask.status, 409);
  assert.equal(blockedTask.message, "这一步现在不能做。");
  const blockedAdd = await postCoreCreateChild({
    fetchImpl, payOrigin: PAY, token, goalId: created.goal.id, kind: "milestone", fields: { title: "补一个" },
  });
  assert.equal(blockedAdd.status, 409);
  assert.equal(blockedAdd.message, "这一步现在不能做。");
  const archived = await postCoreAction({ fetchImpl, payOrigin: PAY, token, kind: "goal", id: created.goal.id, action: "archive" });
  assert.equal(archived.goal.status, "archived");
  const afterArchive = await postCoreAction({ fetchImpl, payOrigin: PAY, token, kind: "goal", id: created.goal.id, action: "complete" });
  assert.equal(afterArchive.status, 409);
  assert.equal(afterArchive.message, "这一步现在不能做。");

  const theirsGoal = await createGoal({
    fetchImpl, payOrigin: PAY, token: otherToken,
    fields: { title: "另一件自己的事", description: "这是另一个账号的目标", successCriteria: "只有这个账号看得到" },
  });
  assert.equal(theirsGoal.ok, true);
  const ownerAgain = await loadCoreAgent({ fetchImpl, payOrigin: PAY, token });
  assert.equal(ownerAgain.coreAgent.goals.map((row) => row.title).join(), "核对后的周报");
  assert.equal(JSON.stringify(ownerAgain).includes("另一件自己的事"), false);
  const otherAgain = await loadCoreAgent({ fetchImpl, payOrigin: PAY, token: otherToken });
  assert.equal(otherAgain.coreAgent.goals.map((row) => row.title).join(), "另一件自己的事");
  assert.equal(JSON.stringify(otherAgain).includes("核对后的周报"), false);

  savePayState(file);
  loadPayState(join(file, "..", "missing.json"));
  assert.equal((await loadCoreAgent({ fetchImpl, payOrigin: PAY, token })).status, 401);
  loadPayState(file);
  const reloaded = await loadCoreAgent({ fetchImpl, payOrigin: PAY, token });
  const kept = reloaded.coreAgent.goals[0];
  assert.equal(kept.title, "核对后的周报");
  assert.equal(kept.status, "archived");
  assert.equal(kept.description, fields.description);
  assert.equal(kept.successCriteria, fields.successCriteria);
  assert.equal(kept.sourceConversationId, convo);
  assert.equal(kept.milestones.find((row) => row.title === "初稿").status, "paused");
  assert.equal(kept.tasks.find((row) => row.id === child.id).status, "completed");
  assert.equal(kept.tasks.find((row) => row.id === child.id).parentTaskId, parent.id);
  for (const task of kept.tasks) {
    assert.equal(task.assigneeRef, "");
    assert.equal(task.runtimeAssignmentId, "");
  }
  assert.equal(calls.every((call) => call.origin === PAY && call.path.startsWith("/api/core-agent")), true);
  assert.equal(calls.some((call) => call.path === "/api/chat"), false);
});

test("the page can authorize work and then dispatch, and a nod is not a grant", async () => {
  const page = readFileSync(new URL("../../site/public/app/index.html", import.meta.url), "utf8");
  assert.match(page, /action === "authorize"/);
  assert.match(page, /capability: "desktop-runtime", action: "work"/);
  assert.equal(page.includes('action: "spend"'), false);
  assert.equal(page.includes('action: "send"'), false);
  assert.equal(page.includes('action: "delete"'), false);
  const calls = [];
  const fetchImpl = async (url, init) => {
    const parsed = new URL(String(url));
    calls.push({ path: parsed.pathname, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, grant: { id: "g1" } }), { status: 200 });
  };
  const taskId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const token = "ab".repeat(32);
  const refused = await authorizeTask({ fetchImpl, payOrigin: PAY, token, capability: "desktop-runtime", action: "spend", resourceScope: `tasks/${taskId}.txt` });
  assert.equal(refused.ok, false);
  assert.equal(calls.length, 0);
  const granted = await authorizeTask({
    fetchImpl, payOrigin: PAY, token, capability: "desktop-runtime", action: "work", resourceScope: `tasks/${taskId}.txt`, decisionMode: "ask",
  });
  assert.equal(granted.ok, true);
  assert.equal(calls[0].path, "/api/core-agent/grants");
  assert.deepEqual(calls[0].body, {
    capability: "desktop-runtime", action: "work", resourceScope: `tasks/${taskId}.txt`, decisionMode: "ask",
  });
  const document = documentStub();
  const list = document.createElement("div");
  paintGoals(document, list, {
    goals: [{
      id: "33333333-3333-4333-8333-333333333333",
      title: "整理周报", description: "描述", successCriteria: "标准", status: "active",
      tasks: [{
        id: taskId, title: "收集材料", brief: "列出", doneWhen: "有来源", status: "verifying",
        runtimeAssignmentId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        execution: {
          runtimeAssignmentId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          location: "local", verified: false, status: "completed",
          next: { kind: "await_evidence", reason: "等待已配对桌面回写执行证据。" },
        },
      }],
    }],
  });
  assert.match(visibleText(list), /等待已配对桌面回写执行证据/);
  assert.ok(buttons(list).includes("task:authorize"));
});

test("generateCorePlanRequest handles clarification, draft creation, and unavailable 503", async () => {
  const clar = await generateCorePlanRequest({
    payOrigin: "https://pay.example.com",
    token: "tok-1",
    sourceText: "帮我建站",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, kind: "clarification", questions: [{ key: "market", question: "面向哪个市场？" }] }),
    }),
  });
  assert.equal(clar.ok, true);
  assert.equal(clar.kind, "clarification");
  assert.equal(clar.questions.length, 1);

  const draft = await generateCorePlanRequest({
    payOrigin: "https://pay.example.com",
    token: "tok-1",
    sourceText: "两个月上线独立站",
    requestId: "req-1",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, kind: "proposal", plan: { id: "p-1", status: "draft", revision: 1 } }),
    }),
  });
  assert.equal(draft.ok, true);
  assert.equal(draft.kind, "proposal");
  assert.equal(draft.plan.status, "draft");

  const down = await generateCorePlanRequest({
    payOrigin: "https://pay.example.com",
    token: "tok-1",
    sourceText: "两个月上线独立站",
    fetchImpl: async () => ({
      ok: false,
      status: 503,
      json: async () => ({ ok: false, unavailable: true, message: "规划模型服务暂不可用" }),
    }),
  });
  assert.equal(down.ok, false);
  assert.equal(down.unavailable, true);

  const edited = await planActionRequest({
    payOrigin: "https://pay.example.com", token: "tok-1", planId: "p-1",
    action: "edit", expectedRevision: 3, taskKeys: ["second"], proposal: { tasks: [{ title: "开发" }] },
    fetchImpl: async (_, options) => {
      assert.deepEqual(JSON.parse(options.body), {
        action: "edit", expectedRevision: 3, taskKeys: ["second"], proposal: { tasks: [{ title: "开发" }] },
      });
      return { ok: true, status: 200, json: async () => ({ ok: true, plan: { revision: 4 } }) };
    },
  });
  assert.equal(edited.plan.revision, 4);

  const accepted = await planActionRequest({
    payOrigin: "https://pay.example.com",
    token: "tok-1",
    planId: "p-1",
    action: "accept",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, plan: { id: "p-1", status: "accepted" }, goal: { id: "g-1" } }),
    }),
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.goal.id, "g-1");
});

test("app index.html inline module script parses cleanly without syntax errors", () => {
  const page = readFileSync(new URL("../../site/public/app/index.html", import.meta.url), "utf8");
  const modules = [...page.matchAll(/<script[^>]*type="module"[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(modules.length > 0, "expected at least one inline module script");
  for (const [idx, match] of modules.entries()) {
    const code = match[1];
    assert.doesNotThrow(
      () => execFileSync(process.execPath, ["--input-type=module", "--check"], { input: code, stdio: "pipe" }),
      `inline module script #${idx + 1} failed syntax check`,
    );
  }
  // Ensure plan draft matches metadata by real task index rather than array position.
  assert.match(page, /metaTasks\.find\(\(m\) => m && m\.index === idx\)/);
  assert.equal(page.includes("globalThis.prompt?.("), false);
  // Ensure signOut clears plan state and async plan handlers guard account switching.
  assert.match(page, /clearPlanState\(\)/);
  assert.match(page, /epoch !== planEpoch \|\| reqToken !== token/);
  // Ensure inline plan editor preserves parentIndex and remaps on task deletion.
  assert.match(page, /parentIndex: t\.parentIndex/);
  assert.match(page, /row\.parentIndex -= 1/);
});

test("loadTaskBotMatches and paintBotMatch render recommendation, reasons, authorization, and capability gaps", async () => {
  const res = await loadTaskBotMatches({
    payOrigin: "https://pay.example.com",
    token: "tok-1",
    taskId: "t-1",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        match: {
          taskId: "t-1",
          status: "approval_required",
          recommendedBotId: "bot-r",
          candidates: [{ botId: "bot-r", name: "市场研究 Bot", authorization: "approval_required" }],
          reasons: ["已启用所需技能：research", "桌面在线"],
          missingCapabilities: [],
        },
      }),
    }),
  });
  assert.equal(res.ok, true);
  assert.equal(res.match.recommendedBotId, "bot-r");

  const doc = documentStub();
  const box = doc.createElement("div");
  paintBotMatch(doc, box, res.match);
  const text = visibleText(box);
  assert.match(text, /推荐执行者：市场研究 Bot/);
  assert.match(text, /已启用所需技能：research/);
  assert.match(text, /执行权限：需要确认/);

  const gapBox = doc.createElement("div");
  paintBotMatch(doc, gapBox, {
    status: "missing_capability",
    recommendedBotId: null,
    missingCapabilities: ["skill:research"],
    reasons: ["当前没有可执行此任务的 Bot。"],
    candidates: [],
  });
  const gapText = visibleText(gapBox);
  assert.match(gapText, /缺少能力：skill:research/);
  assert.match(gapText, /为现有 Bot 启用对应技能/);
});

test("loadGoalExecutionPlan and paintExecutionPlan render waves, ready count, and blocked tasks", async () => {
  const res = await loadGoalExecutionPlan({
    payOrigin: "https://pay.example.com",
    token: "tok-1",
    goalId: "g-1",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        plan: {
          waves: [[{ taskId: "t1", title: "调研", status: "completed" }], [{ taskId: "t2", title: "开发", status: "ready" }]],
          readyTaskIds: ["t2"],
          blockedTasks: [{ taskId: "t3", title: "上线", blockingTitles: ["开发"] }],
          cycleTaskIds: [],
        },
      }),
    }),
  });
  assert.equal(res.ok, true);
  const doc = documentStub();
  const box = doc.createElement("div");
  paintExecutionPlan(doc, box, res.plan);
  const text = visibleText(box);
  assert.match(text, /任务执行顺序/);
  assert.match(text, /当前可立即派发：1 项/);
  assert.match(text, /等待前置依赖：1 项/);
  assert.match(text, /上线 — 等待：开发/);
});

test("loadGoalFollowUp, paintFollowUp, and decideGoalNextRequest handle follow-up and manual decide", async () => {
  const { loadGoalFollowUp, paintFollowUp, decideGoalNextRequest } = await import("../../site/public/app/goals.js");
  const fu = await loadGoalFollowUp({
    payOrigin: "https://pay.test",
    token: "tok",
    goalId: "goal-1",
    fetchImpl: async (url, opts) => {
      assert.equal(url, "https://pay.test/api/core-agent/goals/goal-1/follow-up");
      assert.equal(opts.method, "GET");
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            followUp: {
              decideable: true,
              next: null,
              attention: [{ taskId: "t-2", kind: "blocked", reason: "前置依赖任务尚未完成。" }],
            },
          };
        },
      };
    },
  });
  assert.equal(fu.ok, true);
  assert.equal(fu.followUp.decideable, true);

  const created = [];
  const doc = {
    createElement(tag) {
      const el = {
        tag,
        className: "",
        textContent: "",
        children: [],
        append(...nodes) { this.children.push(...nodes); },
        replaceChildren(...nodes) { this.children = [...nodes]; },
      };
      created.push(el);
      return el;
    },
  };
  const container = doc.createElement("div");
  paintFollowUp(doc, container, fu.followUp);
  assert.equal(container.children.length, 1);
  const allText = created.map((el) => el.textContent).join(" ");
  assert.ok(allText.includes("目标跟进状态"));
  assert.ok(allText.includes("推进下一步"));
  assert.ok(allText.includes("前置依赖任务尚未完成"));

  const decided = await decideGoalNextRequest({
    payOrigin: "https://pay.test",
    token: "tok",
    goalId: "goal-1",
    fetchImpl: async (url, opts) => {
      assert.equal(url, "https://pay.test/api/core-agent/goals/goal-1/decide");
      assert.equal(opts.method, "POST");
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, decided: "authorize", performed: false, message: "存在匹配的在线专业 Bot，但该任务尚未授予对应执行授权。", recommendedBotId: "researcher" };
        },
      };
    },
  });
  assert.equal(decided.ok, true);
  assert.equal(decided.decided, "authorize");
  assert.equal(decided.recommendedBotId, "researcher");
});

test("loadAccountFollowUp, reconcileGoalFollowUp, and paintFollowUp render records and reconcile button", async () => {
  const { loadAccountFollowUp, reconcileGoalFollowUp, paintFollowUp } = await import("../../site/public/app/goals.js");
  const acc = await loadAccountFollowUp({
    payOrigin: "https://pay.test",
    token: "tok",
    fetchImpl: async (url, opts) => {
      assert.equal(url, "https://pay.test/api/core-agent/follow-up");
      assert.equal(opts.method, "GET");
      return { ok: true, status: 200, async json() { return { ok: true, summary: { totalGoals: 1, needsAttentionCount: 1, decideableCount: 0, awaitingEvidenceCount: 0, doneCount: 0 }, goals: [] }; } };
    },
  });
  assert.equal(acc.ok, true);
  assert.equal(acc.summary.totalGoals, 1);

  const rec = await reconcileGoalFollowUp({
    payOrigin: "https://pay.test",
    token: "tok",
    goalId: "goal-1",
    fetchImpl: async (url, opts) => {
      assert.equal(url, "https://pay.test/api/core-agent/goals/goal-1/follow-up/reconcile");
      assert.equal(opts.method, "POST");
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            followUp: {
              decideable: false,
              next: { kind: "await_evidence", reason: "等待执行结果。" },
              attention: [],
              records: [{ decision: "allowed", capability: "desktop-runtime", action: "work", verified: false }],
            },
          };
        },
      };
    },
  });
  assert.equal(rec.ok, true);

  const created = [];
  const doc = {
    createElement(tag) {
      const el = {
        tag,
        className: "",
        textContent: "",
        dataset: {},
        children: [],
        append(...nodes) { this.children.push(...nodes); },
        replaceChildren(...nodes) { this.children = [...nodes]; },
      };
      created.push(el);
      return el;
    },
  };
  const container = doc.createElement("div");
  paintFollowUp(doc, container, rec.followUp, "goal-1");
  const text = created.map((el) => el.textContent).join(" ");
  assert.ok(text.includes("对账运行状态"));
  assert.ok(text.includes("最近跟进记录"));
  assert.ok(text.includes("desktop-runtime/work"));
});

test("paintAccountFollowUp renders account summary, goal items, and quick-action buttons via pure DOM", async () => {
  const { paintAccountFollowUp } = await import("../../site/public/app/goals.js");
  const created = [];
  const doc = {
    createElement(tag) {
      const el = { tag, className: "", textContent: "", dataset: {}, children: [], append(...n) { this.children.push(...n); }, replaceChildren(...n) { this.children = [...n]; } };
      created.push(el);
      return el;
    },
  };
  const box = doc.createElement("div");
  paintAccountFollowUp(doc, box, {
    summary: { totalGoals: 3, needsAttentionCount: 1, decideableCount: 1, awaitingEvidenceCount: 1 },
    goals: [
      { goalId: "g-1", title: "新品发布", attentionCount: 1, attention: [{ kind: "blocked", reason: "前置依赖任务尚未完成。" }], decideable: false },
      { goalId: "g-2", title: "周报整理", attentionCount: 0, attention: [], decideable: true },
      { goalId: "g-3", title: "跑批校验", attentionCount: 0, attention: [], decideable: false, next: { kind: "await_evidence", reason: "等待执行结果。" } },
    ],
  });
  const text = created.map((e) => e.textContent).join(" ");
  const actions = created.filter((e) => e.tag === "button").map((e) => `${e.dataset.id}:${e.dataset.action}`);
  assert.ok(text.includes("全部目标跟进汇总"));
  assert.ok(text.includes("进行中目标：3"));
  assert.ok(text.includes("新品发布"));
  assert.ok(text.includes("已授权，可推进下一步"));
  assert.ok(actions.includes("g-1:follow-up"));
  assert.ok(actions.includes("g-2:decide-next"));
  assert.ok(actions.includes("g-3:reconcile-follow-up"));
});

test("paintGoals renders task planning metadata when present and omits it when absent", async () => {
  const { paintGoals } = await import("../../site/public/app/goals.js");
  const created = [];
  const doc = {
    createTextNode(text) {
      const node = { tag: "#text", textContent: String(text) };
      created.push(node);
      return node;
    },
    createElement(tag) {
      const el = { tag, className: "", textContent: "", dataset: {}, style: {}, attrs: {}, children: [], setAttribute(k, v) { this.attrs[k] = v; }, append(...n) { this.children.push(...n); }, replaceChildren(...n) { this.children = [...n]; } };
      created.push(el);
      return el;
    },
  };
  const list = doc.createElement("div");
  paintGoals(doc, list, {
    displayName: "主助理",
    goals: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        title: "多 Bot 协同上线",
        progressCheck: { unread: true, progressId: "n1", checkedAt: 1000, nextAt: 3601000, reason: "检查完成" },
        description: "按能力拆分任务",
        successCriteria: "全部验收通过",
        status: "active",
        priority: "high",
        milestones: [],
        tasks: [
          {
            id: "22222222-2222-4222-8222-222222222222",
            title: "官网开发",
            brief: "实现落地页",
            doneWhen: "构建通过",
            status: "ready",
            requiredCapabilities: ["skill:frontend-dev"],
            dependsOnTaskIds: ["33333333-3333-4333-8333-333333333333"],
            planningRationale: "依赖调研结论后开发",
          },
          {
            id: "33333333-3333-4333-8333-333333333333",
            title: "基础调研",
            brief: "收集资料",
            doneWhen: "输出摘要",
            status: "ready",
          },
        ],
      },
    ],
  });
  const text = created.map((e) => e.textContent).join(" ");
  assert.ok(text.includes("标为已读"));
  assert.ok(text.includes("检查完成"));
  assert.ok(text.includes("关闭每小时检查"));
  assert.ok(text.includes("所需能力：skill:frontend-dev"));
  assert.ok(text.includes("前置依赖：1 项"));
  assert.ok(text.includes("规划依据：依赖调研结论后开发"));
});

test("acknowledging a progress update sends only its id and action to the selected goal", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
  let sent;
  await postCoreAction({
    payOrigin: PAY, token: "ab".repeat(32), kind: "goal", id, action: "read-progress-check", progressId: "update-1",
    fetchImpl: async (url, options) => {
      sent = { url, method: options.method, body: JSON.parse(options.body) };
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });
  assert.deepEqual(sent, {
    url: PAY + "/api/core-agent/goals/" + id, method: "POST",
    body: { action: "read-progress-check", progressId: "update-1" },
  });
});

test("Bot authorization has an expiry and never implicitly enables scheduled work", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const requests = [];
  const options = {
    payOrigin: PAY, token: "ab".repeat(32),
    fetchImpl: async (url, request) => {
      requests.push({ url, body: JSON.parse(request.body) });
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  };
  const expiresAt = new Date(Date.now() + 86400000).toISOString();
  await authorizeTask({ ...options, capability: "bot:research", resourceScope: "tasks/" + id + ".txt", action: "work", decisionMode: "auto", expiresAt });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.expiresAt, expiresAt);
  for (const enabled of [true, false]) {
    await postCoreAction({ ...options, kind: "goal", id, quotaLimit: 2, action: enabled ? "enable-bot-work" : "disable-bot-work" });
    assert.deepEqual(requests.at(-1), {
      url: PAY + "/api/core-agent/goals/" + id + "/bot-work",
      body: { enabled, confirm: enabled, ...(enabled ? { quotaLimit: 2 } : {}) },
    });
  }
});
