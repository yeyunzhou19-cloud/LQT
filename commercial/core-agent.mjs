/** Goals, milestones, and tasks for one Shenzhen account.
 * Rows sit in the pay snapshot and are readable only by that account's user id.
 * One account has one core agent, and its id is a new UUID that is not a model id.
 * Goal status moves only through a user action: edit, pause, resume, complete, archive.
 * A new task is ready, not running. A model reply cannot complete a goal or a task.
 * Completing a goal or a task records an email notice on that account.
 * Client-supplied assignee and runtime ids are dropped. A dispatch row is the only
 * source of a runtime assignment id.
 * Optional criteria sit beside doneWhen. They are not parsed from that sentence.
 * A task view includes a calculated acceptance. That calculation is not the task status.
 * A plan is a stored, revocable draft beside goals: accepting one creates its goal
 * through the same creation path, and a model reply cannot accept or edit a plan. */

import { coreAgentExport, CORE_EXPORT_FILENAME } from "./core-export.mjs";
import { createPlan, routeCorePlan } from "./core-plan.mjs";
import { forgetMemories, routeMemory } from "./memory.mjs";
import { listAccountActivity, publicStep, taskTurnRecords } from "./authorization.mjs";
import { listNotices, recordSubjectOutcome } from "./notice.mjs";
import { isRetained, retainOwned } from "./retention.mjs";
import { taskAcceptance } from "./task-acceptance.mjs";
import { applyCriteria, criteriaWatermark, readCriteriaInput, storedCriteria } from "./task-criteria.mjs";
import { taskStateSemantics } from "./task-state.mjs";
import { projectTaskView } from "./task-recovery.mjs";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ITEM_ACTIONS = new Set(["edit", "pause", "resume", "complete", "archive"]);
const PRIORITIES = new Set(["low", "normal", "high"]);
const TASK_KEYS = new Set(["id", "goalId", "ownerUserId", "parentTaskId", "milestoneId", "title", "brief", "doneWhen", "requiredCapabilities", "dependsOnTaskIds", "planningRationale", "criteria", "criteriaWatermark", "status", "stateVersion", "assigneeRef", "runtimeAssignmentId", "createdAt", "updatedAt"]);
const NAME_MAX = 40;
const TITLE_MAX = 80;
const TEXT_MAX = 4000;
const MAX_GOALS = 40;
const MAX_MILESTONES = 20;
const MAX_TASKS = 40;
const DEFAULT_NAME = "主助理";
const MODEL_REFUSAL = "模型回复不能把目标标成完成。";
const NOT_NOW = "这一步现在不能做。";
const NO_ACTION = "没有这项操作。";
const NO_FIELDS = "没有要改的内容。";
const TOO_LONG = "写得太长了。";
const NETWORK = "网络错误，稍后重试";

function fail(status, message) {
  return { status, body: { ok: false, message } };
}

function recordOf(body) {
  return body && typeof body === "object" && !Array.isArray(body) ? body : {};
}

function uuid(value) {
  return typeof value === "string" && ID.test(value) ? value.toLowerCase() : "";
}

function freshId(avoid) {
  const banned = new Set();
  for (const value of avoid) {
    if (typeof value !== "string" || !value) continue;
    banned.add(value);
    banned.add(value.toLowerCase());
  }
  let id = crypto.randomUUID();
  while (banned.has(id)) id = crypto.randomUUID();
  return id;
}

function avoidIds(input, extra) {
  const values = [...extra];
  if (!input || typeof input !== "object") return values;
  for (const key of ["id", "botId", "threadId", "model", "modelId", "deviceId", "desktopId", "coreAgentId", "conversationId", "sourceConversationId"]) {
    if (typeof input[key] === "string") values.push(input[key]);
  }
  return values;
}

function stamp(now) {
  return new Date(typeof now === "number" ? now : Date.now()).toISOString();
}

function pathId(raw) {
  try {
    return decodeURIComponent(String(raw ?? ""));
  } catch {
    return "";
  }
}

/** A chat completion is not a user action. */
function modelReply(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  if (Array.isArray(body.choices)) return true;
  if (typeof body.assistantText === "string" || typeof body.assistant === "string") return true;
  if (body.role === "assistant") return true;
  if (body.message && typeof body.message === "object" && body.role === "assistant") return true;
  return Array.isArray(body.messages) && body.messages.some((row) => row && typeof row === "object" && row.role === "assistant");
}

function requiredText(value, max, emptyMessage) {
  if (typeof value !== "string") return fail(400, emptyMessage);
  const trimmed = value.trim();
  if (!trimmed) return fail(400, emptyMessage);
  if ([...trimmed].length > max) return fail(400, TOO_LONG);
  return { value: trimmed };
}

function ownedRow(table, id, userId) {
  const key = uuid(id);
  const row = key ? table.get(key) : null;
  if (!row || isRetained(row) || row.ownerUserId !== userId) return null;
  return row;
}

function agentFor(tables, userId) {
  let found = null;
  for (const row of tables.coreAgents.values()) {
    if (!row || isRetained(row) || row.ownerUserId !== userId) continue;
    if (!found || String(row.createdAt) < String(found.createdAt)) found = row;
  }
  return found;
}

function byCreated(a, b) {
  return String(a.createdAt).localeCompare(String(b.createdAt)) || a.id.localeCompare(b.id);
}

function countWhere(table, pred) {
  let count = 0;
  for (const row of table.values()) if (row && !isRetained(row) && pred(row)) count += 1;
  return count;
}

const TASK_PLAN = new Set(["draft", "ready", "queued"]);
const TASK_LIVE = new Set(["running", "waiting_approval", "blocked", "verifying"]);

function mutable(row) {
  return row.status === "active" || row.status === "paused";
}

function transition(status, action) {
  if (action === "pause" && status === "active") return "paused";
  if (action === "resume" && status === "paused") return "active";
  if (action === "complete" && (status === "active" || status === "paused")) return "completed";
  if (action === "archive" && status !== "archived") return "archived";
  return "";
}

function taskTransition(status, action) {
  if (action === "pause" && (TASK_PLAN.has(status) || TASK_LIVE.has(status))) return "paused";
  if (action === "resume" && status === "paused") return "ready";
  if (action === "complete" && status !== "completed" && status !== "archived" && status !== "cancelled") return "completed";
  if (action === "archive" && status !== "archived") return "archived";
  return "";
}

function applyStatus(row, action, now, kind) {
  const next = kind === "task" ? taskTransition(row.status, action) : transition(row.status, action);
  if (!next) return fail(409, NOT_NOW);
  row.status = next;
  row.updatedAt = stamp(now);
  return null;
}

function createIntent(input) {
  if (!Object.hasOwn(input, "action") || input.action === "create") return { ok: true };
  return fail(400, NO_ACTION);
}

function actionOf(input) {
  if (!Object.hasOwn(input, "action") || !ITEM_ACTIONS.has(input.action)) return fail(400, NO_ACTION);
  return { action: input.action };
}

function readPriority(input) {
  if (!Object.hasOwn(input, "priority")) return { value: "normal" };
  if (PRIORITIES.has(input.priority)) return { value: input.priority };
  return fail(400, "优先级不对。");
}

function parseDue(value) {
  if (value === null || value === "") return { value: null };
  if (typeof value !== "string") return fail(400, "截止日期不对。");
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const [year, month, day] = text.split("-").map((part) => Number(part));
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
      return fail(400, "截止日期不对。");
    }
    return { value: text };
  }
  if (!/^\d{4}-\d{2}-\d{2}T/.test(text) || Number.isNaN(Date.parse(text))) return fail(400, "截止日期不对。");
  return { value: new Date(text).toISOString() };
}

function readDue(input) {
  if (!Object.hasOwn(input, "dueAt")) return { value: null };
  return parseDue(input.dueAt);
}

function readSource(tables, userId, input) {
  if (!Object.hasOwn(input, "conversationId") && !Object.hasOwn(input, "sourceConversationId")) return { id: "" };
  const raw = Object.hasOwn(input, "sourceConversationId") ? input.sourceConversationId : input.conversationId;
  if (raw === undefined || raw === null || raw === "") return { id: "" };
  const id = uuid(raw);
  const row = id && tables.conversations ? tables.conversations.get(id) : null;
  if (!row || row.userId !== userId) return fail(404, "没有这组对话。");
  return { id: row.id };
}

function readOrder(value, fallback) {
  if (value === undefined) return { value: fallback };
  if (!Number.isInteger(value) || value < 0 || value > 10_000) return fail(400, "顺序不对。");
  return { value };
}

function readMilestones(value) {
  if (value === undefined || value === null) return { items: [] };
  if (!Array.isArray(value)) return fail(400, "里程碑格式不对。");
  if (value.length > MAX_MILESTONES) return fail(400, "里程碑太多了。");
  const items = [];
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (!item || typeof item !== "object" || Array.isArray(item)) return fail(400, "里程碑格式不对。");
    const title = requiredText(item.title, TITLE_MAX, "先写里程碑标题。");
    if (title.status) return title;
    const order = readOrder(item.order, index);
    if (order.status) return order;
    items.push({ title: title.value, order: order.value });
  }
  return { items };
}

function readTasks(value) {
  if (value === undefined || value === null) return { items: [] };
  if (!Array.isArray(value)) return fail(400, "任务格式不对。");
  if (value.length > MAX_TASKS) return fail(400, "任务太多了。");
  const items = [];
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (!item || typeof item !== "object" || Array.isArray(item)) return fail(400, "任务格式不对。");
    if (Object.hasOwn(item, "parentTaskId")) return fail(400, "父任务不对。");
    const title = requiredText(item.title, TITLE_MAX, "先写任务标题。");
    if (title.status) return title;
    const brief = requiredText(item.brief, TEXT_MAX, "先写任务说明。");
    if (brief.status) return brief;
    const doneWhen = requiredText(item.doneWhen, TEXT_MAX, "先写完成条件。");
    if (doneWhen.status) return doneWhen;
    let parentIndex;
    if (Object.hasOwn(item, "parentIndex")) {
      if (!Number.isInteger(item.parentIndex) || item.parentIndex < 0 || item.parentIndex >= index) {
        return fail(400, "父任务不对。");
      }
      parentIndex = item.parentIndex;
    }
    let milestoneIndex;
    if (Object.hasOwn(item, "milestoneIndex") && Number.isInteger(item.milestoneIndex) && item.milestoneIndex >= 0 && item.milestoneIndex < MAX_MILESTONES) {
      milestoneIndex = item.milestoneIndex;
    }
    const criteria = criteriaForCreate(item);
    if (criteria.status) return criteria;
    items.push({
      title: title.value,
      brief: brief.value,
      doneWhen: doneWhen.value,
      ...(parentIndex !== undefined ? { parentIndex } : {}),
      ...(milestoneIndex !== undefined ? { milestoneIndex } : {}),
      criteria: criteria.value,
      criteriaWatermark: criteria.watermark,
    });
  }
  return { items };
}

function criteriaForCreate(item) {
  if (!Object.hasOwn(item, "criteria") || item.criteria == null) return { value: null, watermark: 0 };
  const read = readCriteriaInput(item.criteria);
  if (read.status) return read;
  const applied = applyCriteria(null, read, 0);
  if (applied.status) return applied;
  return { value: applied.criteria ?? null, watermark: applied.watermark ?? 0 };
}

function agentView(agent) {
  return {
    id: agent.id,
    ownerUserId: agent.ownerUserId,
    displayName: agent.displayName,
    status: agent.status,
    createdAt: agent.createdAt,
    updatedAt: agent.updatedAt,
  };
}

function milestoneView(row) {
  return {
    id: row.id,
    goalId: row.goalId,
    title: row.title,
    status: row.status,
    order: row.order,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function blankExecutor(row) {
  for (const key of Object.keys(row)) {
    if (!TASK_KEYS.has(key)) delete row[key];
  }
  row.assigneeRef = "";
  row.runtimeAssignmentId = "";
  if (row.status === "active") row.status = "ready";
  const watermark = criteriaWatermark(row.criteriaWatermark, row.criteria);
  const criteria = storedCriteria(row.criteria);
  if (criteria) row.criteria = criteria;
  else delete row.criteria;
  if (watermark) row.criteriaWatermark = watermark;
  else delete row.criteriaWatermark;
}

function issuedDispatch(tables, task) {
  const table = tables?.coreDispatches;
  if (!table || typeof table.values !== "function") return null;
  let found = null;
  for (const row of table.values()) {
    if (!row || isRetained(row) || row.taskId !== task.id || row.ownerUserId !== task.ownerUserId) continue;
    if (row.issuedBy !== "runtime" || !uuid(row.runtimeAssignmentId)) continue;
    if (row.location !== "cloud" && row.location !== "local") continue;
    if (!found || String(row.createdAt) > String(found.createdAt)) found = row;
  }
  return found;
}

function taskView(tables, row) {
  const issued = issuedDispatch(tables, row);
  const status = row.status === "active" && !issued ? "ready" : row.status;
  const criteria = storedCriteria(row.criteria);
  const watermark = criteria ? criteriaWatermark(row.criteriaWatermark, row.criteria) : 0;
  const acceptance = taskAcceptance(tables, row);
  const stateSemantics = taskStateSemantics({ ...row, status }, issued, acceptance);
  const projection = projectTaskView({ ...row, status }, issued, acceptance);
  const view = {
    id: row.id,
    goalId: row.goalId,
    parentTaskId: row.parentTaskId || "",
    ...(row.milestoneId ? { milestoneId: row.milestoneId } : {}),
    title: row.title,
    brief: row.brief,
    doneWhen: row.doneWhen,
    ...(Array.isArray(row.requiredCapabilities) && row.requiredCapabilities.length ? { requiredCapabilities: [...row.requiredCapabilities] } : {}),
    ...(Array.isArray(row.dependsOnTaskIds) && row.dependsOnTaskIds.length ? { dependsOnTaskIds: [...row.dependsOnTaskIds] } : {}),
    ...(row.planningRationale ? { planningRationale: row.planningRationale } : {}),
    ...(criteria ? { criteria } : {}),
    ...(watermark ? { criteriaWatermark: watermark } : {}),
    status,
    stateVersion: projection.stateVersion,
    acceptance,
    stateSemantics,
    projection,
    assigneeRef: issued ? String(issued.capabilityId || "") : "",
    runtimeAssignmentId: issued ? issued.runtimeAssignmentId : "",
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
  if (!issued) return view;
  const execution = {
    runtimeAssignmentId: issued.runtimeAssignmentId,
    ...(issued.botDesktopId ? { botDesktopId: issued.botDesktopId } : {}),
    location: issued.location,
    verified: issued.verified === true,
    status: typeof issued.runtimeStatus === "string" ? issued.runtimeStatus : status,
  };
  const step = publicStep(issued.next);
  if (step) execution.next = step;
  const records = taskTurnRecords(tables, row.id);
  if (records.length) execution.records = records;
  return { ...view, execution };
}

function botWorkView(tables, goal) {
  const { remaining, nextAt, reason, quotaLimit, billingIds } = goal.botWork;
  let charged = 0;
  let held = 0;
  for (const id of Array.isArray(billingIds) ? billingIds : []) {
    const bill = tables.tasks?.get(id);
    if (bill?.userId !== goal.ownerUserId || bill.kind !== "turn") continue;
    charged += bill.charged;
    held += bill.hold;
  }
  return { remaining, nextAt, reason, quotaLimit, charged, held };
}

function goalView(tables, goal) {
  const milestones = [...tables.milestones.values()]
    .filter((row) => row && !isRetained(row) && row.goalId === goal.id && row.ownerUserId === goal.ownerUserId)
    .sort((a, b) => a.order - b.order || byCreated(a, b))
    .map(milestoneView);
  const tasks = [...tables.coreTasks.values()]
    .filter((row) => row && !isRetained(row) && row.goalId === goal.id && row.ownerUserId === goal.ownerUserId)
    .sort(byCreated)
    .map((row) => taskView(tables, row));
  return {
    id: goal.id,
    coreAgentId: goal.coreAgentId,
    title: goal.title,
    description: goal.description,
    successCriteria: goal.successCriteria,
    status: goal.status,
    ...(goal.botWork ? { botWork: botWorkView(tables, goal) } : {}),
    ...(goal.progressCheck ? { progressCheck: { ...goal.progressCheck } } : {}),
    priority: goal.priority,
    dueAt: goal.dueAt,
    sourceConversationId: goal.sourceConversationId || "",
    createdAt: goal.createdAt,
    updatedAt: goal.updatedAt,
    milestones,
    tasks,
  };
}

function tree(tables, userId) {
  const agent = agentFor(tables, userId);
  if (!agent) return null;
  const goals = [...tables.goals.values()]
    .filter((row) => row && !isRetained(row) && row.ownerUserId === userId && row.coreAgentId === agent.id)
    .sort(byCreated)
    .map((goal) => goalView(tables, goal));
  return { ...agentView(agent), goals };
}

function ensureAgent(tables, userId, input, now) {
  const existing = agentFor(tables, userId);
  if (existing) return { agent: existing };
  let name = DEFAULT_NAME;
  if (Object.hasOwn(input, "displayName")) {
    const read = requiredText(input.displayName, NAME_MAX, "先写名称。");
    if (read.status) return read;
    name = read.value;
  }
  const agent = {
    id: freshId(avoidIds(input, [userId])),
    ownerUserId: userId,
    displayName: name,
    status: "active",
    createdAt: stamp(now),
    updatedAt: stamp(now),
  };
  tables.coreAgents.set(agent.id, agent);
  return { agent };
}

function openGoal(tables, userId, goalId) {
  const goal = ownedRow(tables.goals, goalId, userId);
  if (!goal) return fail(404, "没有这个目标。");
  return { goal };
}

function cycles(tables, taskId, parentId) {
  let cursor = parentId;
  const seen = new Set();
  while (cursor) {
    if (cursor === taskId || seen.has(cursor)) return true;
    seen.add(cursor);
    cursor = tables.coreTasks.get(cursor)?.parentTaskId || "";
  }
  return false;
}

function readParent(tables, userId, goalId, taskId, input) {
  if (!Object.hasOwn(input, "parentTaskId") || input.parentTaskId === null || input.parentTaskId === "") return { id: "" };
  const parentId = uuid(input.parentTaskId);
  const parent = parentId ? tables.coreTasks.get(parentId) : null;
  if (!parent || parent.ownerUserId !== userId || parent.goalId !== goalId || cycles(tables, taskId, parent.id)) {
    return fail(400, "父任务不对。");
  }
  return { id: parent.id };
}

function postAgent(tables, userId, input, now) {
  const existing = agentFor(tables, userId);
  if (!Object.hasOwn(input, "action")) {
    if (existing) return { status: 200, body: { ok: true, coreAgent: agentView(existing) } };
    const ensured = ensureAgent(tables, userId, input, now);
    if (ensured.status) return ensured;
    return { status: 200, body: { ok: true, coreAgent: agentView(ensured.agent) } };
  }
  if (input.action === "create") {
    if (existing) return { status: 200, body: { ok: true, coreAgent: agentView(existing) } };
    const ensured = ensureAgent(tables, userId, input, now);
    if (ensured.status) return ensured;
    return { status: 200, body: { ok: true, coreAgent: agentView(ensured.agent) } };
  }
  if (!existing) return fail(404, "还没有主助理。");
  if (input.action !== "edit") return fail(400, NO_ACTION);
  if (!Object.hasOwn(input, "displayName")) return fail(400, NO_FIELDS);
  const name = requiredText(input.displayName, NAME_MAX, "先写名称。");
  if (name.status) return name;
  existing.displayName = name.value;
  existing.updatedAt = stamp(now);
  return { status: 200, body: { ok: true, coreAgent: agentView(existing) } };
}

function readGoalInput(tables, userId, input) {
  const title = requiredText(input.title, TITLE_MAX, "先写目标标题。");
  if (title.status) return title;
  const description = requiredText(input.description, TEXT_MAX, "先写目标描述。");
  if (description.status) return description;
  const successCriteria = requiredText(input.successCriteria, TEXT_MAX, "先写成功标准。");
  if (successCriteria.status) return successCriteria;
  const priority = readPriority(input);
  if (priority.status) return priority;
  const due = readDue(input);
  if (due.status) return due;
  const milestones = readMilestones(input.milestones);
  if (milestones.status) return milestones;
  const tasks = readTasks(input.tasks);
  if (tasks.status) return tasks;
  const source = readSource(tables, userId, input);
  if (source.status) return source;
  return {
    value: {
      title: title.value,
      description: description.value,
      successCriteria: successCriteria.value,
      priority: priority.value,
      dueAt: due.value,
      milestones: milestones.items,
      tasks: tasks.items,
      sourceConversationId: source.id,
    },
  };
}

function postGoal(tables, userId, input, now, trusted = {}) {
  const creating = createIntent(input);
  if (creating.status) return creating;
  const read = readGoalInput(tables, userId, input);
  if (read.status) return read;
  const proposal = read.value;
  if (countWhere(tables.goals, (row) => row?.ownerUserId === userId) >= MAX_GOALS) return fail(400, "目标太多了。");
  const ensured = ensureAgent(tables, userId, input, now);
  if (ensured.status) return ensured;
  const avoid = avoidIds(input, [userId, ensured.agent.id, proposal.sourceConversationId]);
  const at = stamp(now);
  const goal = {
    id: freshId(avoid),
    coreAgentId: ensured.agent.id,
    ownerUserId: userId,
    title: proposal.title,
    description: proposal.description,
    successCriteria: proposal.successCriteria,
    status: "active",
    priority: proposal.priority,
    dueAt: proposal.dueAt,
    sourceConversationId: proposal.sourceConversationId,
    createdAt: at,
    updatedAt: at,
  };
  avoid.push(goal.id);
  const milestoneRows = proposal.milestones.map((item) => {
    const row = {
      id: freshId(avoid),
      goalId: goal.id,
      ownerUserId: userId,
      title: item.title,
      status: "active",
      order: item.order,
      createdAt: at,
      updatedAt: at,
    };
    avoid.push(row.id);
    return row;
  });
  const taskRows = proposal.tasks.map((item) => {
    const row = {
      id: freshId(avoid),
      goalId: goal.id,
      ownerUserId: userId,
      parentTaskId: "",
      title: item.title,
      brief: item.brief,
      doneWhen: item.doneWhen,
      ...(item.criteria ? { criteria: item.criteria } : {}),
      ...(item.criteriaWatermark ? { criteriaWatermark: item.criteriaWatermark } : {}),
      status: "ready",
      assigneeRef: "",
      runtimeAssignmentId: "",
      createdAt: at,
      updatedAt: at,
    };
    avoid.push(row.id);
    return row;
  });
  for (let index = 0; index < proposal.tasks.length; index += 1) {
    const parentIndex = proposal.tasks[index].parentIndex;
    if (parentIndex !== undefined && taskRows[parentIndex]) {
      taskRows[index].parentTaskId = taskRows[parentIndex].id;
    }
    const milestoneIndex = proposal.tasks[index].milestoneIndex;
    if (Number.isInteger(milestoneIndex) && milestoneRows[milestoneIndex]) {
      taskRows[index].milestoneId = milestoneRows[milestoneIndex].id;
    }
  }
  const metaTasks = Array.isArray(trusted?.planningMeta?.tasks) ? trusted.planningMeta.tasks : [];
  for (const meta of metaTasks) {
    const index = meta?.index;
    if (!Number.isInteger(index) || index < 0 || index >= taskRows.length) continue;
    const row = taskRows[index];
    if (Array.isArray(meta.requiredCapabilities)) {
      const reqCaps = [...new Set(meta.requiredCapabilities.filter((c) => typeof c === "string" && c.trim()).map((c) => c.trim()))];
      if (reqCaps.length) row.requiredCapabilities = reqCaps;
    }
    if (Array.isArray(meta.dependsOn)) {
      const depIds = [...new Set(
        meta.dependsOn
          .filter((dep) => Number.isInteger(dep) && dep >= 0 && dep < taskRows.length && dep !== index)
          .map((dep) => taskRows[dep].id),
      )];
      if (depIds.length) row.dependsOnTaskIds = depIds;
    }
    if (typeof meta.rationale === "string" && meta.rationale.trim()) {
      row.planningRationale = meta.rationale.trim().slice(0, 500);
    }
  }
  tables.goals.set(goal.id, goal);
  for (const row of milestoneRows) tables.milestones.set(row.id, row);
  for (const row of taskRows) tables.coreTasks.set(row.id, row);
  return { status: 200, body: { ok: true, coreAgent: agentView(ensured.agent), goal: goalView(tables, goal) } };
}

function editGoal(tables, goal, input, now) {
  if (!mutable(goal)) return fail(409, NOT_NOW);
  const next = {};
  let any = false;
  if (Object.hasOwn(input, "title")) {
    any = true;
    const title = requiredText(input.title, TITLE_MAX, "先写目标标题。");
    if (title.status) return title;
    next.title = title.value;
  }
  if (Object.hasOwn(input, "description")) {
    any = true;
    const description = requiredText(input.description, TEXT_MAX, "先写目标描述。");
    if (description.status) return description;
    next.description = description.value;
  }
  if (Object.hasOwn(input, "successCriteria")) {
    any = true;
    const successCriteria = requiredText(input.successCriteria, TEXT_MAX, "先写成功标准。");
    if (successCriteria.status) return successCriteria;
    next.successCriteria = successCriteria.value;
  }
  if (Object.hasOwn(input, "priority")) {
    any = true;
    const priority = readPriority(input);
    if (priority.status) return priority;
    next.priority = priority.value;
  }
  if (Object.hasOwn(input, "dueAt")) {
    any = true;
    const due = parseDue(input.dueAt);
    if (due.status) return due;
    next.dueAt = due.value;
  }
  if (!any) return fail(400, NO_FIELDS);
  Object.assign(goal, next, { updatedAt: stamp(now) });
  return { status: 200, body: { ok: true, goal: goalView(tables, goal) } };
}

function postMilestone(tables, userId, goalId, input, now) {
  const creating = createIntent(input);
  if (creating.status) return creating;
  const opened = openGoal(tables, userId, goalId);
  if (opened.status) return opened;
  if (!mutable(opened.goal)) return fail(409, NOT_NOW);
  const title = requiredText(input.title, TITLE_MAX, "先写里程碑标题。");
  if (title.status) return title;
  const order = readOrder(input.order, countWhere(tables.milestones, (row) => row?.goalId === opened.goal.id));
  if (order.status) return order;
  if (countWhere(tables.milestones, (row) => row?.goalId === opened.goal.id && row?.ownerUserId === userId) >= MAX_MILESTONES) {
    return fail(400, "里程碑太多了。");
  }
  const at = stamp(now);
  const row = {
    id: freshId(avoidIds(input, [userId, opened.goal.id, opened.goal.coreAgentId])),
    goalId: opened.goal.id,
    ownerUserId: userId,
    title: title.value,
    status: "active",
    order: order.value,
    createdAt: at,
    updatedAt: at,
  };
  tables.milestones.set(row.id, row);
  return { status: 200, body: { ok: true, milestone: milestoneView(row), goal: goalView(tables, opened.goal) } };
}

function postTask(tables, userId, goalId, input, now) {
  const creating = createIntent(input);
  if (creating.status) return creating;
  const opened = openGoal(tables, userId, goalId);
  if (opened.status) return opened;
  if (!mutable(opened.goal)) return fail(409, NOT_NOW);
  const title = requiredText(input.title, TITLE_MAX, "先写任务标题。");
  if (title.status) return title;
  const brief = requiredText(input.brief, TEXT_MAX, "先写任务说明。");
  if (brief.status) return brief;
  const doneWhen = requiredText(input.doneWhen, TEXT_MAX, "先写完成条件。");
  if (doneWhen.status) return doneWhen;
  const criteria = criteriaForCreate(input);
  if (criteria.status) return criteria;
  const parent = readParent(tables, userId, opened.goal.id, "", input);
  if (parent.status) return parent;
  if (countWhere(tables.coreTasks, (row) => row?.goalId === opened.goal.id && row?.ownerUserId === userId) >= MAX_TASKS) {
    return fail(400, "任务太多了。");
  }
  const at = stamp(now);
  const row = {
    id: freshId(avoidIds(input, [userId, opened.goal.id, opened.goal.coreAgentId, parent.id])),
    goalId: opened.goal.id,
    ownerUserId: userId,
    parentTaskId: parent.id,
    title: title.value,
    brief: brief.value,
    doneWhen: doneWhen.value,
    ...(criteria.value ? { criteria: criteria.value } : {}),
    ...(criteria.watermark ? { criteriaWatermark: criteria.watermark } : {}),
    status: "ready",
    assigneeRef: "",
    runtimeAssignmentId: "",
    createdAt: at,
    updatedAt: at,
  };
  tables.coreTasks.set(row.id, row);
  return { status: 200, body: { ok: true, task: taskView(tables, row), goal: goalView(tables, opened.goal) } };
}

function childGoal(tables, userId, row) {
  const goal = row ? tables.goals.get(row.goalId) : null;
  if (!goal || goal.ownerUserId !== userId) return fail(404, "没有这个目标。");
  if (!mutable(goal)) return fail(409, NOT_NOW);
  return { goal };
}

function editMilestone(tables, milestone, input, now) {
  const next = {};
  let any = false;
  if (Object.hasOwn(input, "title")) {
    any = true;
    const title = requiredText(input.title, TITLE_MAX, "先写里程碑标题。");
    if (title.status) return title;
    next.title = title.value;
  }
  if (Object.hasOwn(input, "order")) {
    any = true;
    const order = readOrder(input.order, undefined);
    if (order.status) return order;
    if (order.value === undefined) return fail(400, "顺序不对。");
    next.order = order.value;
  }
  if (!any) return fail(400, NO_FIELDS);
  Object.assign(milestone, next, { updatedAt: stamp(now) });
  const goal = tables.goals.get(milestone.goalId);
  return { status: 200, body: { ok: true, milestone: milestoneView(milestone), goal: goalView(tables, goal) } };
}

function editTask(tables, task, input, now) {
  const next = {};
  let any = false;
  if (Object.hasOwn(input, "title")) {
    any = true;
    const title = requiredText(input.title, TITLE_MAX, "先写任务标题。");
    if (title.status) return title;
    next.title = title.value;
  }
  if (Object.hasOwn(input, "brief")) {
    any = true;
    const brief = requiredText(input.brief, TEXT_MAX, "先写任务说明。");
    if (brief.status) return brief;
    next.brief = brief.value;
  }
  if (Object.hasOwn(input, "doneWhen")) {
    any = true;
    const doneWhen = requiredText(input.doneWhen, TEXT_MAX, "先写完成条件。");
    if (doneWhen.status) return doneWhen;
    next.doneWhen = doneWhen.value;
  }
  if (Object.hasOwn(input, "parentTaskId")) {
    any = true;
    const parent = readParent(tables, task.ownerUserId, task.goalId, task.id, input);
    if (parent.status) return parent;
    next.parentTaskId = parent.id;
  }
  let criteriaUpdate;
  if (Object.hasOwn(input, "criteria")) {
    const read = readCriteriaInput(input.criteria);
    if (read.status) return read;
    if (!read.absent) {
      any = true;
      const applied = applyCriteria(task.criteria, read, task.criteriaWatermark);
      if (applied.status) return applied;
      criteriaUpdate = applied;
    }
  }
  if (!any) return fail(400, NO_FIELDS);
  Object.assign(task, next, { assigneeRef: "", runtimeAssignmentId: "" });
  if (criteriaUpdate?.clear) delete task.criteria;
  else if (criteriaUpdate?.criteria) task.criteria = criteriaUpdate.criteria;
  if (criteriaUpdate && criteriaUpdate.watermark) task.criteriaWatermark = criteriaUpdate.watermark;
  task.updatedAt = stamp(now);
  const goal = tables.goals.get(task.goalId);
  return { status: 200, body: { ok: true, task: taskView(tables, task), goal: goalView(tables, goal) } };
}

function postMilestoneAction(tables, userId, milestoneId, input, now) {
  const row = ownedRow(tables.milestones, milestoneId, userId);
  if (!row) return fail(404, "没有这个里程碑。");
  const parent = childGoal(tables, userId, row);
  if (parent.status) return parent;
  const action = actionOf(input);
  if (action.status) return action;
  if (action.action === "edit") return editMilestone(tables, row, input, now);
  const blocked = applyStatus(row, action.action, now);
  if (blocked) return blocked;
  return { status: 200, body: { ok: true, milestone: milestoneView(row), goal: goalView(tables, parent.goal) } };
}

function postTaskAction(tables, userId, taskId, input, now) {
  const row = ownedRow(tables.coreTasks, taskId, userId);
  if (!row) return fail(404, "没有这个任务。");
  const parent = childGoal(tables, userId, row);
  if (parent.status) return parent;
  const action = actionOf(input);
  if (action.status) return action;
  if (action.action === "edit") return editTask(tables, row, input, now);
  const blocked = applyStatus(row, action.action, now, "task");
  if (blocked) return blocked;
  row.assigneeRef = "";
  row.runtimeAssignmentId = "";
  const body = { ok: true, task: taskView(tables, row), goal: goalView(tables, parent.goal) };
  const notice = recordSubjectOutcome(tables, userId, "task", row.id, row.status, now);
  if (notice?.notify) body.notify = notice.notify;
  return { status: 200, body };
}

function postGoalAction(tables, userId, goalId, input, now) {
  const opened = openGoal(tables, userId, goalId);
  if (opened.status) return opened;
  if (input.action === "read-progress-check") {
    const check = opened.goal.progressCheck;
    if (!check?.progressId || input.progressId !== check.progressId) return fail(409, "提醒已变化，请刷新目标。");
    check.unread = false;
    return { status: 200, body: { ok: true, goal: goalView(tables, opened.goal) } };
  }
  if (input.action === "enable-progress-check" || input.action === "disable-progress-check") {
    const goal = opened.goal;
    if (input.action === "enable-progress-check") {
      if (goal.status !== "active") return fail(409, "请先恢复目标。");
      goal.progressCheck ??= { nextAt: now };
    } else {
      delete goal.progressCheck;
      delete goal.botWork;
    }
    return { status: 200, body: { ok: true, goal: goalView(tables, goal) } };
  }
  const action = actionOf(input);
  if (action.status) return action;
  if (action.action === "edit") return editGoal(tables, opened.goal, input, now);
  const blocked = applyStatus(opened.goal, action.action, now);
  if (blocked) return blocked;
  if (["completed", "archived"].includes(opened.goal.status)) {
    delete opened.goal.progressCheck;
    delete opened.goal.botWork;
  }
  const body = { ok: true, goal: goalView(tables, opened.goal) };
  const notice = recordSubjectOutcome(tables, userId, "goal", opened.goal.id, opened.goal.status, now);
  if (notice?.notify) body.notify = notice.notify;
  return { status: 200, body };
}

export function storeGeneratedPlan(tables, user, sourceText, generated, now) {
  return createPlan(tables, user, { sourceText, proposal: generated.goalInput }, now, {
    readGoal: (value) => readGoalInput(tables, user.id, value),
  }, generated.planningMeta);
}

/** Null when `path` is not a core-agent route. A missing session is rejected and no goal is returned. */
export function routeCoreAgent(method, path, body, user, tables, now = Date.now()) {
  if (typeof path !== "string" || (path !== "/api/core-agent" && !path.startsWith("/api/core-agent/"))) return null;
  if (!user || typeof user.id !== "string" || !user.id) return fail(401, NETWORK);
  clearTaskExecutors(tables?.coreTasks);
  const input = recordOf(body);
  if (method === "POST" && modelReply(input)) return fail(400, MODEL_REFUSAL);
  const memory = routeMemory(method, path, input, user, tables, now);
  if (memory) return memory;
  const plan = routeCorePlan(method, path, input, user, tables, now, {
    readGoal: (value) => readGoalInput(tables, user.id, value),
    createGoal: (value, planningMeta) => postGoal(tables, user.id, value, now, { planningMeta }),
  });
  if (plan) return plan;
  if (method === "GET" && path === "/api/core-agent/notices") {
    return { status: 200, body: { ok: true, notices: listNotices(tables, user.id) } };
  }
  if (method === "GET" && path === "/api/core-agent/activity") {
    return { status: 200, body: { ok: true, events: listAccountActivity(tables, user.id) } };
  }
  if (method === "GET" && path === "/api/core-agent") return { status: 200, body: { ok: true, coreAgent: tree(tables, user.id) } };
  if (method === "GET" && path === "/api/core-agent/export") {
    const body = coreAgentExport(tree(tables, user.id), tables, user.id, now);
    return {
      status: 200,
      body,
      headers: {
        "content-disposition": `attachment; filename="${CORE_EXPORT_FILENAME}"`,
        "cache-control": "no-store",
      },
    };
  }
  if (method === "POST" && path === "/api/core-agent") return postAgent(tables, user.id, input, now);
  if (method === "GET" && path === "/api/core-agent/goals") {
    const agent = tree(tables, user.id);
    return { status: 200, body: { ok: true, goals: agent ? agent.goals : [] } };
  }
  if (method === "POST" && path === "/api/core-agent/goals") return postGoal(tables, user.id, input, now);
  const milestoneList = path.match(/^\/api\/core-agent\/goals\/([^/]+)\/milestones$/);
  if (method === "POST" && milestoneList) return postMilestone(tables, user.id, pathId(milestoneList[1]), input, now);
  const taskList = path.match(/^\/api\/core-agent\/goals\/([^/]+)\/tasks$/);
  if (method === "POST" && taskList) return postTask(tables, user.id, pathId(taskList[1]), input, now);
  const goalItem = path.match(/^\/api\/core-agent\/goals\/([^/]+)$/);
  if (method === "GET" && goalItem) {
    const opened = openGoal(tables, user.id, pathId(goalItem[1]));
    if (opened.status) return opened;
    return { status: 200, body: { ok: true, goal: goalView(tables, opened.goal) } };
  }
  if (method === "POST" && goalItem) return postGoalAction(tables, user.id, pathId(goalItem[1]), input, now);
  const milestoneItem = path.match(/^\/api\/core-agent\/milestones\/([^/]+)$/);
  if (method === "POST" && milestoneItem) return postMilestoneAction(tables, user.id, pathId(milestoneItem[1]), input, now);
  const taskItem = path.match(/^\/api\/core-agent\/tasks\/([^/]+)$/);
  if (method === "POST" && taskItem) return postTaskAction(tables, user.id, pathId(taskItem[1]), input, now);
  return fail(404, NETWORK);
}

/** Drops executor fields. A loaded snapshot cannot keep a bot id or a runtime assignment on a task. */
export function clearTaskExecutors(table) {
  if (!table || typeof table.values !== "function") return;
  for (const task of table.values()) {
    if (!task || typeof task !== "object" || isRetained(task)) continue;
    blankExecutor(task);
  }
}

export function forgetCoreAgent(tables, userId, deletedAt = Date.now()) {
  if (!tables || !userId) return;
  retainOwned(tables, userId, deletedAt, ["coreAgents", "goals", "milestones", "coreTasks", "corePlans"]);
  forgetMemories(tables, userId);
}
