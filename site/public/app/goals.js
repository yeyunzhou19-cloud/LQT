/** Goal view on the Shenzhen pay origin.
 * A signed-in page creates, confirms, edits, and changes status through /api/core-agent.
 * GET /api/core-agent/export downloads that account's identity, goals, and task history.
 * A status request is only the action the person chose.
 * This client never sends an assignee or a runtime id.
 * A task that has not been dispatched is ready, not in progress. */

import { payOriginOf, publicNote, sessionToken } from "./pay.js";

const DESKTOP_TOKEN = /^[A-Za-z0-9_-]{43}$/;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRIORITIES = new Set(["low", "normal", "high"]);
const STATUS_ACTIONS = new Set(["pause", "resume", "complete", "archive"]);
const GOAL_LABELS = { active: "进行中", paused: "已暂停", completed: "已完成", archived: "已归档" };
export const TASK_STATUS_LABELS = {
  draft: "草稿",
  ready: "待派发",
  queued: "已排队",
  running: "执行中",
  waiting_approval: "待审批",
  blocked: "已阻塞",
  verifying: "待验证",
  completed: "已完成",
  failed: "未完成",
  cancelled: "已取消",
  paused: "已暂停",
  archived: "已归档",
};
const PRIORITY_LABELS = { low: "低", normal: "普通", high: "高" };
const TITLE_MAX = 80;
const TEXT_MAX = 4000;
const MAX_MILESTONES = 20;
const MAX_TASKS = 40;
const EMPTY_PROGRESS = "还没有目标。写下标题、描述和成功标准就可以开始。";

export function coreBearer(value) {
  const session = sessionToken(value);
  if (session) return session;
  return typeof value === "string" && DESKTOP_TOKEN.test(value) ? value : "";
}

function uuidOf(value) {
  return typeof value === "string" && UUID.test(value) ? value.toLowerCase() : "";
}

function blank(value) {
  return typeof value !== "string" || !value.trim();
}

function fail(message) {
  return { ok: false, message };
}

function readText(value, max, emptyMessage) {
  if (typeof value !== "string") return fail(emptyMessage);
  const trimmed = value.trim();
  if (!trimmed) return fail(emptyMessage);
  if ([...trimmed].length > max) return fail("写得太长了。");
  return { ok: true, value: trimmed };
}

function readPriority(value, fallback) {
  if ((value === undefined || value === "") && fallback) return { ok: true, value: fallback };
  if (PRIORITIES.has(value)) return { ok: true, value };
  return fail("优先级不对。");
}

function readDue(value, clearing) {
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
    return clearing ? { ok: true, value: "" } : { ok: true, value: undefined };
  }
  if (typeof value !== "string") return fail("截止日期不对。");
  const text = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return fail("截止日期不对。");
  const [year, month, day] = text.split("-").map((part) => Number(part));
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return fail("截止日期不对。");
  }
  return { ok: true, value: text };
}

function readOrder(value) {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 10_000) return { ok: true, value };
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const number = Number(value.trim());
    if (number <= 10_000) return { ok: true, value: number };
  }
  return fail("顺序不对。");
}

function modelShaped(body) {
  if (!body || typeof body !== "object") return false;
  if (Array.isArray(body.choices)) return true;
  if (typeof body.assistantText === "string" || typeof body.assistant === "string") return true;
  if (body.role === "assistant") return true;
  return Array.isArray(body.messages) && body.messages.some((row) => row && typeof row === "object" && row.role === "assistant");
}

/** Rows the person added, including ones they later removed. `parentKey` points at an earlier row. */
export function tasksFromRows(rows) {
  if (!Array.isArray(rows)) return fail("任务格式不对。");
  const kept = [];
  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) return fail("任务格式不对。");
    if (blank(row.title) && blank(row.brief) && blank(row.doneWhen)) continue;
    kept.push(row);
  }
  if (kept.length > MAX_TASKS) return fail("任务太多了。");
  const indexOf = new Map(kept.map((row, index) => [String(row.key), index]));
  const tasks = [];
  for (const row of kept) {
    const task = { title: row.title, brief: row.brief, doneWhen: row.doneWhen };
    const parentKey = row.parentKey == null ? "" : String(row.parentKey);
    if (parentKey) {
      const parentIndex = indexOf.get(parentKey);
      const self = indexOf.get(String(row.key));
      if (parentIndex === undefined || self === undefined || parentIndex >= self) return fail("父任务不对。");
      task.parentIndex = parentIndex;
    }
    tasks.push(task);
  }
  return { ok: true, tasks };
}

/** The create body. Status, model replies, assignees, and runtime ids are left out. */
export function goalCreateBody(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fail("先写目标标题。");
  const title = readText(input.title, TITLE_MAX, "先写目标标题。");
  if (!title.ok) return title;
  const description = readText(input.description, TEXT_MAX, "先写目标描述。");
  if (!description.ok) return description;
  const successCriteria = readText(input.successCriteria, TEXT_MAX, "先写成功标准。");
  if (!successCriteria.ok) return successCriteria;
  const priority = readPriority(input.priority, "normal");
  if (!priority.ok) return priority;
  const due = readDue(input.dueAt, false);
  if (!due.ok) return due;
  if (input.milestones != null && !Array.isArray(input.milestones)) return fail("里程碑格式不对。");
  if (input.tasks != null && !Array.isArray(input.tasks)) return fail("任务格式不对。");
  const milestones = [];
  for (const item of input.milestones || []) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return fail("里程碑格式不对。");
    if (blank(item.title)) continue;
    const milestoneTitle = readText(item.title, TITLE_MAX, "先写里程碑标题。");
    if (!milestoneTitle.ok) return milestoneTitle;
    milestones.push({ title: milestoneTitle.value, order: milestones.length });
  }
  if (milestones.length > MAX_MILESTONES) return fail("里程碑太多了。");
  const rawTasks = input.tasks || [];
  if (rawTasks.length > MAX_TASKS) return fail("任务太多了。");
  const tasks = [];
  for (let index = 0; index < rawTasks.length; index += 1) {
    const item = rawTasks[index];
    if (!item || typeof item !== "object" || Array.isArray(item)) return fail("任务格式不对。");
    const taskTitle = readText(item.title, TITLE_MAX, "先写任务标题。");
    if (!taskTitle.ok) return taskTitle;
    const brief = readText(item.brief, TEXT_MAX, "先写任务说明。");
    if (!brief.ok) return brief;
    const doneWhen = readText(item.doneWhen, TEXT_MAX, "先写完成条件。");
    if (!doneWhen.ok) return doneWhen;
    const task = { title: taskTitle.value, brief: brief.value, doneWhen: doneWhen.value };
    if (Object.hasOwn(item, "parentIndex") && item.parentIndex !== undefined && item.parentIndex !== null && item.parentIndex !== "") {
      if (!Number.isInteger(item.parentIndex) || item.parentIndex < 0 || item.parentIndex >= index) return fail("父任务不对。");
      task.parentIndex = item.parentIndex;
    }
    tasks.push(task);
  }
  const body = {
    title: title.value,
    description: description.value,
    successCriteria: successCriteria.value,
    priority: priority.value,
  };
  if (due.value) body.dueAt = due.value;
  if (milestones.length) body.milestones = milestones;
  if (tasks.length) body.tasks = tasks;
  const conversationId = uuidOf(input.conversationId);
  if (conversationId) body.conversationId = conversationId;
  return { ok: true, body };
}

export function milestoneCreateBody(fields) {
  const source = fields && typeof fields === "object" ? fields : {};
  const title = readText(source.title, TITLE_MAX, "先写里程碑标题。");
  if (!title.ok) return title;
  const body = { title: title.value };
  if (Object.hasOwn(source, "order") && source.order !== "" && source.order != null) {
    const order = readOrder(source.order);
    if (!order.ok) return order;
    body.order = order.value;
  }
  return { ok: true, body };
}

export function taskCreateBody(fields) {
  const source = fields && typeof fields === "object" ? fields : {};
  const title = readText(source.title, TITLE_MAX, "先写任务标题。");
  if (!title.ok) return title;
  const brief = readText(source.brief, TEXT_MAX, "先写任务说明。");
  if (!brief.ok) return brief;
  const doneWhen = readText(source.doneWhen, TEXT_MAX, "先写完成条件。");
  if (!doneWhen.ok) return doneWhen;
  const body = { title: title.value, brief: brief.value, doneWhen: doneWhen.value };
  if (source.parentTaskId != null && source.parentTaskId !== "") {
    const parent = uuidOf(source.parentTaskId);
    if (!parent) return fail("父任务不对。");
    body.parentTaskId = parent;
  }
  return { ok: true, body };
}

export function editBody(kind, fields) {
  const source = fields && typeof fields === "object" ? fields : {};
  if (kind === "goal") {
    const title = readText(source.title, TITLE_MAX, "先写目标标题。");
    if (!title.ok) return title;
    const description = readText(source.description, TEXT_MAX, "先写目标描述。");
    if (!description.ok) return description;
    const successCriteria = readText(source.successCriteria, TEXT_MAX, "先写成功标准。");
    if (!successCriteria.ok) return successCriteria;
    const priority = readPriority(source.priority, "");
    if (!priority.ok) return priority;
    const due = readDue(source.dueAt, true);
    if (!due.ok) return due;
    return {
      ok: true,
      body: {
        action: "edit",
        title: title.value,
        description: description.value,
        successCriteria: successCriteria.value,
        priority: priority.value,
        dueAt: due.value,
      },
    };
  }
  if (kind === "milestone") {
    const title = readText(source.title, TITLE_MAX, "先写里程碑标题。");
    if (!title.ok) return title;
    const order = readOrder(source.order);
    if (!order.ok) return order;
    return { ok: true, body: { action: "edit", title: title.value, order: order.value } };
  }
  if (kind === "task") {
    const title = readText(source.title, TITLE_MAX, "先写任务标题。");
    if (!title.ok) return title;
    const brief = readText(source.brief, TEXT_MAX, "先写任务说明。");
    if (!brief.ok) return brief;
    const doneWhen = readText(source.doneWhen, TEXT_MAX, "先写完成条件。");
    if (!doneWhen.ok) return doneWhen;
    let parentTaskId = "";
    if (source.parentTaskId != null && source.parentTaskId !== "") {
      parentTaskId = uuidOf(source.parentTaskId);
      if (!parentTaskId) return fail("父任务不对。");
    }
    return {
      ok: true,
      body: { action: "edit", title: title.value, brief: brief.value, doneWhen: doneWhen.value, parentTaskId },
    };
  }
  return fail("没有这项操作。");
}

/** Pause, resume, complete, or archive. Anything else is not a status request. */
export function statusBody(action) {
  if (!STATUS_ACTIONS.has(action)) return null;
  return { action };
}

function goalStatusLabel(status) {
  return GOAL_LABELS[status] || "进行中";
}

export function taskStatusLabel(status) {
  return TASK_STATUS_LABELS[status] || "待派发";
}

function issuedExecution(row) {
  const id = typeof row?.runtimeAssignmentId === "string" ? row.runtimeAssignmentId : "";
  if (!UUID.test(id)) return null;
  const execution = row.execution;
  if (!execution || execution.runtimeAssignmentId !== id) return null;
  if (execution.location !== "cloud" && execution.location !== "local") return null;
  return execution;
}

export function shownTaskStatus(row) {
  const raw = typeof row?.status === "string" && row.status ? row.status : "ready";
  if (raw === "active" && !issuedExecution(row)) return "ready";
  return raw;
}

function priorityLabel(priority) {
  return PRIORITY_LABELS[priority] || "普通";
}

function countStatuses(rows) {
  const counts = { active: 0, paused: 0, completed: 0, archived: 0 };
  for (const row of rows) {
    if (row && Object.hasOwn(counts, row.status)) counts[row.status] += 1;
  }
  return counts;
}

function statusPhrase(noun, counts) {
  const parts = [];
  if (counts.active) parts.push(`${counts.active} 个进行中`);
  if (counts.paused) parts.push(`${counts.paused} 个已暂停`);
  if (counts.completed) parts.push(`${counts.completed} 个已完成`);
  if (counts.archived) parts.push(`${counts.archived} 个已归档`);
  return parts.length ? `${noun} ${parts.join("，")}` : `没有${noun}`;
}

function taskPhrase(tasks) {
  const counts = {};
  for (const task of tasks) {
    const status = shownTaskStatus(task);
    counts[status] = (counts[status] || 0) + 1;
  }
  const parts = [];
  for (const [status, count] of Object.entries(counts)) parts.push(`${count} 个${taskStatusLabel(status)}`);
  return parts.length ? `任务 ${parts.join("，")}` : "没有任务";
}

function workProgress(goals) {
  if (!goals.length) return EMPTY_PROGRESS;
  const tasks = goals.flatMap((goal) => (Array.isArray(goal.tasks) ? goal.tasks : []));
  const goalsLine = statusPhrase("目标", countStatuses(goals));
  if (!tasks.length) return `${goalsLine}。还没有任务。`;
  return `${goalsLine}。${taskPhrase(tasks)}。`;
}

function presentMilestone(row) {
  return {
    id: typeof row.id === "string" ? row.id : "",
    title: typeof row.title === "string" ? row.title : "",
    order: Number.isInteger(row.order) ? row.order : 0,
    status: row.status || "active",
    statusLabel: goalStatusLabel(row.status || "active"),
  };
}

function locationLabel(execution) {
  if (execution?.location === "cloud") return "云端";
  if (execution?.location === "local") return "本机";
  return "";
}

function stepReason(row) {
  const reason = row?.execution?.next?.reason;
  if (typeof reason !== "string") return "";
  const text = reason.trim();
  return text.length > 200 ? text.slice(0, 200) : text;
}

function presentTask(row, depth) {
  const issued = issuedExecution(row);
  const status = shownTaskStatus(row);
  return {
    id: typeof row.id === "string" ? row.id : "",
    title: typeof row.title === "string" ? row.title : "",
    brief: typeof row.brief === "string" ? row.brief : "",
    doneWhen: typeof row.doneWhen === "string" ? row.doneWhen : "",
    status,
    statusLabel: taskStatusLabel(status),
    depth,
    pending: locationLabel(issued),
    step: stepReason(row),
    parentTaskId: typeof row.parentTaskId === "string" ? row.parentTaskId : "",
    stateVersion: Number.isInteger(row.stateVersion) && row.stateVersion >= 0 ? row.stateVersion : 0,
    requiredCapabilities: Array.isArray(row.requiredCapabilities)
      ? row.requiredCapabilities.filter((c) => typeof c === "string" && c.trim()).map((c) => c.trim())
      : [],
    dependsOnTaskIds: Array.isArray(row.dependsOnTaskIds)
      ? row.dependsOnTaskIds.filter((d) => typeof d === "string" && d.trim()).map((d) => d.trim())
      : [],
    planningRationale: typeof row.planningRationale === "string" ? row.planningRationale.trim() : "",
  };
}

/** Merge incoming task rows without letting an older stateVersion overwrite newer client state. */
export function mergeMonotonicTasks(current, incoming) {
  const byId = new Map();
  for (const row of Array.isArray(current) ? current : []) {
    if (row && typeof row.id === "string" && row.id) byId.set(row.id, row);
  }
  const merged = [];
  for (const next of Array.isArray(incoming) ? incoming : []) {
    if (!next || typeof next.id !== "string" || !next.id) continue;
    const prev = byId.get(next.id);
    const prevVer = Number.isInteger(prev?.stateVersion) ? prev.stateVersion : -1;
    const nextVer = Number.isInteger(next.stateVersion) ? next.stateVersion : -1;
    const TERMINAL = new Set(["completed", "cancelled", "archived", "failed"]);
    if (prev && prevVer >= 0 && nextVer < 0) {
      merged.push(prev);
      continue;
    }
    if (prev && nextVer >= 0 && prevVer >= 0 && nextVer < prevVer) {
      merged.push(prev);
      continue;
    }
    if (prev && nextVer >= 0 && prevVer >= 0 && nextVer === prevVer && TERMINAL.has(prev.status) && !TERMINAL.has(next.status)) {
      merged.push(prev);
      continue;
    }
    merged.push(next);
  }
  return merged;
}

/** Merge an incoming coreAgent tree with the current tree using monotonic task stateVersion rules. */
export function mergeMonotonicTree(currentTree, incomingTree) {
  if (!incomingTree || typeof incomingTree !== "object") return currentTree ?? null;
  if (!currentTree || typeof currentTree !== "object") return incomingTree;
  const prevGoals = new Map(
    (Array.isArray(currentTree.goals) ? currentTree.goals : [])
      .filter((g) => g && typeof g.id === "string" && g.id)
      .map((g) => [g.id, g]),
  );
  const nextGoals = (Array.isArray(incomingTree.goals) ? incomingTree.goals : []).map((goal) => {
    if (!goal || typeof goal !== "object") return goal;
    const prevGoal = prevGoals.get(goal.id);
    if (!prevGoal || !Array.isArray(goal.tasks)) return goal;
    return { ...goal, tasks: mergeMonotonicTasks(prevGoal.tasks, goal.tasks) };
  });
  return { ...incomingTree, goals: nextGoals };
}

function arrangeTasks(tasks) {
  const list = Array.isArray(tasks) ? tasks.filter((task) => task && typeof task === "object") : [];
  const children = new Map();
  for (const task of list) {
    const parent = typeof task.parentTaskId === "string" ? task.parentTaskId : "";
    const rows = children.get(parent) || [];
    rows.push(task);
    children.set(parent, rows);
  }
  const ordered = [];
  const seen = new Set();
  const walk = (parentId, depth) => {
    for (const task of children.get(parentId) || []) {
      if (!task.id || seen.has(task.id)) continue;
      seen.add(task.id);
      ordered.push(presentTask(task, depth));
      walk(task.id, depth + 1);
    }
  };
  walk("", 0);
  for (const task of list) {
    if (!task.id || seen.has(task.id)) continue;
    seen.add(task.id);
    ordered.push(presentTask(task, 0));
    walk(task.id, 1);
  }
  return ordered;
}

function arrangeDraft(tasks) {
  const children = new Map();
  tasks.forEach((task, index) => {
    const parent = Number.isInteger(task.parentIndex) ? task.parentIndex : -1;
    const rows = children.get(parent) || [];
    rows.push(index);
    children.set(parent, rows);
  });
  const ordered = [];
  const seen = new Set();
  const walk = (parent, depth) => {
    for (const index of children.get(parent) || []) {
      if (seen.has(index)) continue;
      seen.add(index);
      const task = tasks[index];
      ordered.push(presentTask({ ...task, id: "", parentTaskId: "" }, depth));
      walk(index, depth + 1);
    }
  };
  walk(-1, 0);
  return ordered;
}

function presentGoal(goal) {
  const milestones = Array.isArray(goal.milestones) ? [...goal.milestones] : [];
  milestones.sort((left, right) => (left.order ?? 0) - (right.order ?? 0) || String(left.id || "").localeCompare(String(right.id || "")));
  return {
    id: typeof goal.id === "string" ? goal.id : "",
    draft: false,
    title: typeof goal.title === "string" ? goal.title : "",
    description: typeof goal.description === "string" ? goal.description : "",
    successCriteria: typeof goal.successCriteria === "string" ? goal.successCriteria : "",
    status: goal.status || "active",
    progressCheck: goal.progressCheck,
    botWork: goal.botWork,
    statusLabel: goalStatusLabel(goal.status || "active"),
    priority: PRIORITIES.has(goal.priority) ? goal.priority : "normal",
    priorityLabel: priorityLabel(goal.priority),
    dueAt: typeof goal.dueAt === "string" ? goal.dueAt : "",
    fromConversation: Boolean(goal.sourceConversationId),
    milestones: milestones.map(presentMilestone),
    tasks: arrangeTasks(goal.tasks),
  };
}

export function presentTree(coreAgent) {
  const goals = coreAgent && Array.isArray(coreAgent.goals) ? coreAgent.goals : [];
  return {
    displayName: coreAgent && typeof coreAgent.displayName === "string" ? coreAgent.displayName : "",
    progress: workProgress(goals),
    goals: goals.map(presentGoal),
  };
}

export function presentDraft(fields) {
  const built = goalCreateBody(fields);
  if (!built.ok) return built;
  const body = built.body;
  return {
    ok: true,
    goal: {
      id: "",
      draft: true,
      title: body.title,
      description: body.description,
      successCriteria: body.successCriteria,
      status: "active",
      statusLabel: "进行中",
      priority: body.priority,
      priorityLabel: priorityLabel(body.priority),
      dueAt: body.dueAt || "",
      fromConversation: Boolean(body.conversationId),
      milestones: (body.milestones || []).map((row) => presentMilestone({ ...row, status: "active" })),
      tasks: arrangeDraft(body.tasks || []),
    },
  };
}

export function findOwned(coreAgent, kind, id) {
  const key = uuidOf(id);
  if (!key) return null;
  for (const goal of presentTree(coreAgent).goals) {
    if (kind === "goal" && goal.id === key) return { goal, item: goal };
    if (kind === "milestone") {
      const item = goal.milestones.find((row) => row.id === key);
      if (item) return { goal, item };
    }
    if (kind === "task") {
      const item = goal.tasks.find((row) => row.id === key);
      if (item) return { goal, item };
    }
  }
  return null;
}

function element(document, tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function labeled(document, text, field) {
  const label = document.createElement("label");
  const name = element(document, "span", "", text);
  label.append(name, field);
  return label;
}

function textBlock(document, name, text) {
  const block = element(document, "p", "block");
  const title = element(document, "b", "", name);
  block.append(title, document.createTextNode(` ${text}`));
  return block;
}

function actionButton(document, kind, id, action, label) {
  const button = element(document, "button", "ghost", label);
  button.type = "button";
  button.dataset.kind = kind;
  button.dataset.id = id;
  button.dataset.action = action;
  return button;
}

function actionRow(document, kind, id) {
  const row = element(document, "div", "row");
  for (const [action, label] of [["edit", "编辑"], ["pause", "暂停"], ["resume", "恢复"], ["complete", "完成"], ["archive", "归档"]]) {
    row.append(actionButton(document, kind, id, action, label));
  }
  return row;
}

function noteFor(document, id) {
  const note = element(document, "p", "note", "");
  note.dataset.note = id;
  note.setAttribute("role", "status");
  return note;
}

function field(document, tag, name, value, max) {
  const control = document.createElement(tag);
  control.name = name;
  if (max) control.maxLength = max;
  control.value = value == null ? "" : String(value);
  return control;
}

function prioritySelect(document, value) {
  const select = document.createElement("select");
  select.name = "priority";
  for (const [id, label] of [["low", "低"], ["normal", "普通"], ["high", "高"]]) {
    const option = element(document, "option", "", label);
    option.value = id;
    select.append(option);
  }
  select.value = PRIORITIES.has(value) ? value : "normal";
  return select;
}

function parentSelect(document, tasks, selfId, current) {
  const select = document.createElement("select");
  select.name = "parentTaskId";
  const none = element(document, "option", "", "无");
  none.value = "";
  select.append(none);
  for (const task of tasks) {
    if (!task.id || task.id === selfId) continue;
    const option = element(document, "option", "", task.title);
    option.value = task.id;
    select.append(option);
  }
  select.value = uuidOf(current) || "";
  return select;
}

function saveButton(document, label) {
  const button = element(document, "button", "btn", label);
  button.type = "submit";
  return button;
}

function cancelButton(document) {
  const button = element(document, "button", "ghost", "取消");
  button.type = "button";
  button.dataset.action = "cancel";
  return button;
}

function buttonRow(document, ...buttons) {
  const row = element(document, "div", "row");
  row.append(...buttons);
  return row;
}

export function buildEditForm(document, kind, item, goal) {
  const form = element(document, "form", "draft-row");
  form.dataset.edit = kind;
  form.dataset.id = item.id;
  if (kind === "goal") {
    const due = item.dueAt ? String(item.dueAt).slice(0, 10) : "";
    const date = field(document, "input", "dueAt", due);
    date.type = "date";
    form.append(
      labeled(document, "标题", field(document, "input", "title", item.title, TITLE_MAX)),
      labeled(document, "描述", field(document, "textarea", "description", item.description, TEXT_MAX)),
      labeled(document, "成功标准", field(document, "textarea", "successCriteria", item.successCriteria, TEXT_MAX)),
      labeled(document, "优先级", prioritySelect(document, item.priority)),
      labeled(document, "截止日期（可选）", date),
    );
  } else if (kind === "milestone") {
    const order = field(document, "input", "order", item.order);
    order.type = "number";
    order.min = "0";
    order.max = "10000";
    form.append(
      labeled(document, "里程碑标题", field(document, "input", "title", item.title, TITLE_MAX)),
      labeled(document, "顺序", order),
    );
  } else {
    form.append(
      labeled(document, "任务标题", field(document, "input", "title", item.title, TITLE_MAX)),
      labeled(document, "说明", field(document, "textarea", "brief", item.brief, TEXT_MAX)),
      labeled(document, "完成条件", field(document, "textarea", "doneWhen", item.doneWhen, TEXT_MAX)),
      labeled(document, "父任务", parentSelect(document, goal?.tasks || [], item.id, item.parentTaskId)),
    );
  }
  form.append(buttonRow(document, saveButton(document, "保存"), cancelButton(document)));
  return form;
}

function addForms(document, goal) {
  const milestone = element(document, "details", "extra");
  const milestoneSummary = element(document, "summary", "", "添加里程碑");
  const milestoneForm = document.createElement("form");
  milestoneForm.dataset.add = "milestone";
  milestoneForm.dataset.id = goal.id;
  milestoneForm.append(
    labeled(document, "里程碑标题", field(document, "input", "title", "", TITLE_MAX)),
    buttonRow(document, saveButton(document, "添加")),
  );
  milestone.append(milestoneSummary, milestoneForm);

  const task = element(document, "details", "extra");
  const taskSummary = element(document, "summary", "", "添加任务");
  const taskForm = document.createElement("form");
  taskForm.dataset.add = "task";
  taskForm.dataset.id = goal.id;
  taskForm.append(
    labeled(document, "任务标题", field(document, "input", "title", "", TITLE_MAX)),
    labeled(document, "说明", field(document, "textarea", "brief", "", TEXT_MAX)),
    labeled(document, "完成条件", field(document, "textarea", "doneWhen", "", TEXT_MAX)),
    labeled(document, "父任务", parentSelect(document, goal.tasks, "", "")),
    buttonRow(document, saveButton(document, "添加")),
  );
  task.append(taskSummary, taskForm);
  return [milestone, task];
}

function renderMilestone(document, milestone) {
  const box = element(document, "div", "piece");
  if (milestone.id) {
    box.dataset.item = milestone.id;
    box.dataset.kind = "milestone";
  }
  const title = element(document, "h3", "", milestone.title);
  const meta = element(document, "p", "meta", `顺序 ${milestone.order} · ${milestone.statusLabel}`);
  box.append(title, meta);
  if (milestone.id) box.append(actionRow(document, "milestone", milestone.id), noteFor(document, milestone.id));
  return box;
}

function renderTask(document, task) {
  const box = element(document, "div", "piece");
  if (task.depth) box.style.marginLeft = `${task.depth * 16}px`;
  if (task.id) {
    box.dataset.item = task.id;
    box.dataset.kind = "task";
  }
  const meta = [task.statusLabel, task.pending, task.step].filter(Boolean).join(" · ");
  box.append(
    element(document, "h3", "", task.title),
    element(document, "p", "meta", meta),
    textBlock(document, "说明", task.brief),
    textBlock(document, "完成条件", task.doneWhen),
  );
  const planHints = [];
  if (Array.isArray(task.requiredCapabilities) && task.requiredCapabilities.length) {
    planHints.push(`所需能力：${task.requiredCapabilities.join("、")}`);
  }
  if (Array.isArray(task.dependsOnTaskIds) && task.dependsOnTaskIds.length) {
    planHints.push(`前置依赖：${task.dependsOnTaskIds.length} 项`);
  }
  if (planHints.length) {
    box.append(element(document, "p", "quiet", planHints.join(" · ")));
  }
  if (task.planningRationale) {
    box.append(element(document, "p", "quiet", `规划依据：${task.planningRationale}`));
  }
  if (task.id) {
    const run = element(document, "div", "row");
    run.append(
      actionButton(document, "task", task.id, "bot-matches", "推荐执行者"),
      actionButton(document, "task", task.id, "authorize", "授权"),
      actionButton(document, "task", task.id, "dispatch", "派发"),
      actionButton(document, "task", task.id, "execution", "查看执行"),
      actionButton(document, "task", task.id, "stop-run", "停止"),
      actionButton(document, "task", task.id, "approve-run", "批准"),
    );
    box.append(actionRow(document, "task", task.id), run, noteFor(document, task.id));
  }
  return box;
}

function renderCollection(document, title, rows, renderRow, emptyText, showEmpty) {
  if (!rows.length && !showEmpty) return [];
  const nodes = [element(document, "h4", "", title)];
  if (!rows.length) nodes.push(element(document, "p", "quiet", emptyText));
  else for (const row of rows) nodes.push(renderRow(row));
  return nodes;
}

function renderGoal(document, goal) {
  const card = element(document, "article", "goal");
  if (goal.id) {
    card.dataset.item = goal.id;
    card.dataset.kind = "goal";
  }
  const meta = [goal.statusLabel, goal.priorityLabel];
  if (goal.dueAt) meta.push(`截止 ${String(goal.dueAt).slice(0, 10)}`);
  card.append(
    element(document, "h3", "", goal.title),
    element(document, "p", "meta", meta.join(" · ")),
    textBlock(document, "描述", goal.description),
    textBlock(document, "成功标准", goal.successCriteria),
  );
  if (goal.fromConversation) {
    card.append(element(document, "p", "quiet", goal.draft ? "会记下当前这组对话。" : "已记下创建时的对话。"));
  }
  if (goal.id) {
    const planRow = element(document, "div", "row");
    planRow.append(
      actionButton(document, "goal", goal.id, "execution-plan", "查看执行顺序"),
      actionButton(document, "goal", goal.id, "follow-up", "查看跟进"),
    );
    if (goal.status === "active") planRow.append(actionButton(document, "goal", goal.id, "decide-next", "推进下一步"));
    const check = goal.progressCheck;
    if (check || goal.status === "active") {
      planRow.append(actionButton(document, "goal", goal.id, check ? "disable-progress-check" : "enable-progress-check",
        check ? "关闭每小时检查" : "开启每小时进度检查"));
    }
    card.append(actionRow(document, "goal", goal.id), planRow);
    if (check) {
      const work = goal.botWork;
      if (!work && goal.status === "active") {
        const limit = element(document, "select");
        limit.dataset.botBudget = "true";
        for (const value of [1, 2, 3]) {
          const option = element(document, "option", "", value + " 个额度单位");
          option.value = String(value);
          limit.append(option);
        }
        planRow.append(labeled(document, "本次自动推进预算", limit));
      }
      if (work || goal.status === "active") {
        planRow.append(actionButton(document, "goal", goal.id, work ? "disable-bot-work" : "enable-bot-work",
          work ? "关闭自动推进" : "开启本地 Bot 自动推进（每小时一步，最多三步）"));
      }
      if (work) {
        const usage = work.quotaLimit
          ? "本次预算 " + work.quotaLimit + " 个额度单位 · 已扣 " + work.charged + " · 冻结 " + work.held
          : "旧计划缺少预算，请关闭后重新确认。";
        card.append(element(document, "p", "quiet", usage));
        const schedule = work.quotaLimit && work.remaining && goal.status === "active" ? "下次检查 " + new Date(work.nextAt).toLocaleString() : "";
        card.append(element(document, "p", "quiet", ["自动推进剩余 " + work.remaining + " 步", schedule, work.reason].filter(Boolean).join(" · ")));
      }
      if (check.unread && check.progressId && goal.status === "active") {
        const read = actionButton(document, "goal", goal.id, "read-progress-check", "标为已读");
        read.dataset.progressId = check.progressId;
        card.append(element(document, "strong", "", "新跟进提醒"), read);
      }
      const result = check.checkedAt ? `上次检查 ${new Date(check.checkedAt).toLocaleString()}：` : "";
      const next = goal.status === "paused" ? "检查已暂停" : check.nextAt ? `下次检查 ${new Date(check.nextAt).toLocaleString()}` : "";
      card.append(element(document, "p", "quiet", [result + (check.reason || ""), next].filter(Boolean).join(" · ")));
    }
  }
  card.append(
    ...renderCollection(document, "里程碑", goal.milestones, (row) => renderMilestone(document, row), "还没有里程碑。", Boolean(goal.id)),
    ...renderCollection(document, "任务", goal.tasks, (row) => renderTask(document, row), "还没有任务。", Boolean(goal.id)),
  );
  if (goal.id) card.append(noteFor(document, goal.id), ...addForms(document, goal));
  return card;
}

export function paintGoals(document, list, coreAgent) {
  const view = presentTree(coreAgent);
  list.replaceChildren(...view.goals.map((goal) => renderGoal(document, goal)));
  return view;
}

export function paintDraft(document, container, fields) {
  const presented = presentDraft(fields);
  if (!presented.ok) {
    container.replaceChildren();
    return presented;
  }
  container.replaceChildren(renderGoal(document, presented.goal));
  return presented;
}

function stayedOn(origin, response) {
  if (!response || !response.url) return true;
  try {
    return new URL(response.url).origin === new URL(origin).origin;
  } catch {
    return false;
  }
}

async function fetchJson(fetchImpl, url, init, origin) {
  let response;
  try {
    response = await fetchImpl(url, init);
  } catch {
    return null;
  }
  if (!stayedOn(origin, response)) return null;
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, ok: response.ok, body };
}

function interpret(sent) {
  const payload = sent?.body;
  if (!sent || !payload || payload.ok !== true) {
    return { ok: false, message: publicNote(payload?.message), status: sent?.status ?? 0 };
  }
  return {
    ok: true,
    status: sent.status,
    message: typeof payload.message === "string" ? publicNote(payload.message) : "",
    performed: payload.performed === true,
    execution: payload.execution ?? null,
    next: payload.next ?? null,
    authorization: payload.authorization ?? null,
    notify: payload.notify ?? null,
    coreAgent: payload.coreAgent ?? null,
    goal: payload.goal ?? null,
    milestone: payload.milestone ?? null,
    task: payload.task ?? null,
  };
}

async function callCore(fetchImpl, payOrigin, token, method, path, body) {
  const origin = payOriginOf(payOrigin);
  const session = coreBearer(token);
  if (!origin || !session || typeof fetchImpl !== "function" || typeof path !== "string" || !path.startsWith("/api/core-agent")) {
    return { ok: false, message: "网络错误，稍后重试", status: 0 };
  }
  if (body !== undefined && modelShaped(body)) return { ok: false, message: "模型回复不能把目标标成完成。", status: 0 };
  const headers = { accept: "application/json", authorization: `Bearer ${session}` };
  const init = { method, headers };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return interpret(await fetchJson(fetchImpl, `${origin}${path}`, init, origin));
}

export function loadCoreAgent({ fetchImpl, payOrigin, token }) {
  return callCore(fetchImpl, payOrigin, token, "GET", "/api/core-agent");
}

export const CORE_EXPORT_FILENAME = "lingqitu-core-agent.json";

export function corePackageFile(pkg) {
  if (!pkg || pkg.schemaVersion !== 2 || pkg.format !== "core-agent" || typeof pkg.exportedAt !== "string") return null;
  return {
    filename: CORE_EXPORT_FILENAME,
    type: "application/json",
    text: `${JSON.stringify(pkg, null, 2)}\n`,
  };
}

export async function exportCoreAgent({ fetchImpl, payOrigin, token }) {
  const origin = payOriginOf(payOrigin);
  const session = coreBearer(token);
  if (!origin || !session || typeof fetchImpl !== "function") {
    return { ok: false, message: "网络错误，稍后重试", status: 0 };
  }
  const sent = await fetchJson(fetchImpl, `${origin}/api/core-agent/export`, {
    method: "GET",
    headers: { accept: "application/json", authorization: `Bearer ${session}` },
  }, origin);
  const payload = sent?.body;
  const file = sent?.status === 200 ? corePackageFile(payload) : null;
  if (!file) return { ok: false, message: publicNote(payload?.message), status: sent?.status ?? 0 };
  return { ok: true, status: sent.status, package: payload, file };
}

export function createGoal({ fetchImpl, payOrigin, token, fields }) {
  const built = goalCreateBody(fields);
  if (!built.ok) return Promise.resolve({ ...built, status: 0 });
  return callCore(fetchImpl, payOrigin, token, "POST", "/api/core-agent/goals", built.body);
}

function itemPath(kind, id) {
  const key = uuidOf(id);
  if (!key) return "";
  if (kind === "goal") return `/api/core-agent/goals/${key}`;
  if (kind === "milestone") return `/api/core-agent/milestones/${key}`;
  if (kind === "task") return `/api/core-agent/tasks/${key}`;
  return "";
}

export function postCoreAction({ fetchImpl, payOrigin, token, kind, id, action, progressId, quotaLimit }) {
  let body = kind === "goal" && ["enable-progress-check", "disable-progress-check"].includes(action) ? { action } : statusBody(action);
  if (kind === "goal" && action === "read-progress-check" && progressId) body = { action, progressId };
  const path = itemPath(kind, id);
  if (path && kind === "goal" && (action === "enable-bot-work" || action === "disable-bot-work")) {
    const enabled = action === "enable-bot-work";
    return callCore(fetchImpl, payOrigin, token, "POST", path + "/bot-work", { enabled, confirm: enabled, ...(enabled ? { quotaLimit } : {}) });
  }
  if (!body || !path) return Promise.resolve({ ok: false, message: "没有这项操作。", status: 0 });
  return callCore(fetchImpl, payOrigin, token, "POST", path, body);
}

export function postCoreEdit({ fetchImpl, payOrigin, token, kind, id, fields }) {
  const built = editBody(kind, fields);
  const path = itemPath(kind, id);
  if (!built.ok) return Promise.resolve({ ...built, status: 0 });
  if (!path) return Promise.resolve({ ok: false, message: "没有这项操作。", status: 0 });
  return callCore(fetchImpl, payOrigin, token, "POST", path, built.body);
}

function taskRunPath(id, leaf) {
  const key = uuidOf(id);
  return key ? `/api/core-agent/tasks/${key}/${leaf}` : "";
}

const NOD_ACTIONS = new Set(["spend", "send", "delete", "pay", "outbound", "publish", "remove"]);

export function authorizeTask({ fetchImpl, payOrigin, token, capability, action, resourceScope, decisionMode, expiresAt }) {
  if (typeof capability !== "string" || !capability || typeof action !== "string" || !action || NOD_ACTIONS.has(action)) {
    return Promise.resolve({ ok: false, message: "这一步要单独点头。", status: 0 });
  }
  if (typeof resourceScope !== "string" || !resourceScope.startsWith("tasks/") || resourceScope.includes("..")) {
    return Promise.resolve({ ok: false, message: "授权范围不对。", status: 0 });
  }
  return callCore(fetchImpl, payOrigin, token, "POST", "/api/core-agent/grants", {
    capability,
    action,
    resourceScope,
    ...(expiresAt ? { expiresAt } : {}),
    decisionMode: decisionMode === "edits" || decisionMode === "auto" || decisionMode === "full" ? decisionMode : "ask",
  });
}

export function revokeBotGrant({ fetchImpl, payOrigin, token, grantId }) {
  const key = uuidOf(grantId);
  if (!key) return Promise.resolve({ ok: false, message: "授权无效。" });
  return callCore(fetchImpl, payOrigin, token, "POST", "/api/core-agent/grants/" + key + "/revoke", {});
}

export function dispatchTask({ fetchImpl, payOrigin, token, taskId, capabilityId, action }) {
  const path = taskRunPath(taskId, "dispatch");
  if (!path || typeof capabilityId !== "string" || !capabilityId || typeof action !== "string" || !action) {
    return Promise.resolve({ ok: false, message: "没有这项操作。", status: 0 });
  }
  return callCore(fetchImpl, payOrigin, token, "POST", path, { capabilityId, action });
}

export function loadExecution({ fetchImpl, payOrigin, token, taskId }) {
  const path = taskRunPath(taskId, "execution");
  if (!path) return Promise.resolve({ ok: false, message: "没有这项操作。", status: 0 });
  return callCore(fetchImpl, payOrigin, token, "GET", path);
}

export function cancelTask({ fetchImpl, payOrigin, token, taskId }) {
  const path = taskRunPath(taskId, "cancel");
  if (!path) return Promise.resolve({ ok: false, message: "没有这项操作。", status: 0 });
  return callCore(fetchImpl, payOrigin, token, "POST", path, {});
}

export function approveTask({ fetchImpl, payOrigin, token, taskId }) {
  const path = taskRunPath(taskId, "approve");
  if (!path) return Promise.resolve({ ok: false, message: "没有这项操作。", status: 0 });
  return callCore(fetchImpl, payOrigin, token, "POST", path, { confirm: true });
}

export function postCoreCreateChild({ fetchImpl, payOrigin, token, goalId, kind, fields }) {
  const built = kind === "milestone" ? milestoneCreateBody(fields) : kind === "task" ? taskCreateBody(fields) : fail("没有这项操作。");
  const key = uuidOf(goalId);
  const path = key && kind === "milestone"
    ? `/api/core-agent/goals/${key}/milestones`
    : key && kind === "task"
      ? `/api/core-agent/goals/${key}/tasks`
      : "";
  if (!built.ok) return Promise.resolve({ ...built, status: 0 });
  if (!path) return Promise.resolve({ ok: false, message: "没有这项操作。", status: 0 });
  return callCore(fetchImpl, payOrigin, token, "POST", path, built.body);
}

/** Request a natural-language planning clarification or Core Plan draft from Pay. */
export async function generateCorePlanRequest({ fetchImpl = fetch, payOrigin, token, sourceText, requestId, answers } = {}) {
  const origin = typeof payOrigin === "string" ? payOrigin.replace(/\/+$/, "") : "";
  const text = typeof sourceText === "string" ? sourceText.trim() : "";
  if (!origin || !token) return { ok: false, status: 401, message: "请先登录。" };
  if (!text) return { ok: false, status: 400, message: "先写你的目标原话。" };
  const body = { sourceText: text };
  if (typeof requestId === "string" && requestId.trim()) body.requestId = requestId.trim();
  if (answers && typeof answers === "object" && !Array.isArray(answers)) body.answers = answers;
  let response;
  try {
    response = await fetchImpl(`${origin}/api/core-agent/plans/generate`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, status: 0, unavailable: true, message: "网络错误，稍后重试" };
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    return { ok: false, status: response.status, message: "服务返回格式不对。" };
  }
  if (!response.ok || !data?.ok) {
    return {
      ok: false,
      status: response.status,
      unavailable: Boolean(data?.unavailable),
      reason: typeof data?.reason === "string" ? data.reason : "",
      message: typeof data?.message === "string" && data.message ? data.message : "暂时无法生成计划。",
    };
  }
  if (data.kind === "clarification") {
    return { ok: true, kind: "clarification", questions: Array.isArray(data.questions) ? data.questions : [] };
  }
  return { ok: true, kind: "proposal", plan: data.plan ?? null, idempotent: Boolean(data.idempotent) };
}

/** Edit, accept, reject, or revoke a stored Core Plan draft. */
export async function planActionRequest({ fetchImpl = fetch, payOrigin, token, planId, action, proposal, sourceText, expectedRevision, taskKeys } = {}) {
  const origin = typeof payOrigin === "string" ? payOrigin.replace(/\/+$/, "") : "";
  if (!origin || !token) return { ok: false, status: 401, message: "请先登录。" };
  if (!planId || !action) return { ok: false, status: 400, message: "缺少计划或操作。" };
  const payload = { action };
  if (proposal && typeof proposal === "object") payload.proposal = proposal;
  if (typeof sourceText === "string") payload.sourceText = sourceText;
  if (action === "edit" && Array.isArray(taskKeys)) payload.taskKeys = taskKeys;
  if (Number.isInteger(expectedRevision)) payload.expectedRevision = expectedRevision;
  let response;
  try {
    response = await fetchImpl(`${origin}/api/core-agent/plans/${encodeURIComponent(planId)}`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
  } catch {
    return { ok: false, status: 0, message: "网络错误，稍后重试" };
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    return { ok: false, status: response.status, message: "服务返回格式不对。" };
  }
  if (!response.ok || !data?.ok) {
    return { ok: false, status: response.status, message: typeof data?.message === "string" ? data.message : "操作失败。" };
  }
  return { ok: true, plan: data.plan ?? null, goal: data.goal ?? null };
}

/** List stored Core Plan drafts for the active account so refresh restores drafts. */
export async function listPlansRequest({ fetchImpl = fetch, payOrigin, token } = {}) {
  const origin = typeof payOrigin === "string" ? payOrigin.replace(/\/+$/, "") : "";
  if (!origin || !token) return { ok: false, status: 401, plans: [] };
  try {
    const response = await fetchImpl(`${origin}/api/core-agent/plans`, {
      method: "GET",
      headers: { accept: "application/json", authorization: `Bearer ${token}` },
    });
    const data = await response.json();
    if (!response.ok || !data?.ok) return { ok: false, status: response.status, plans: [] };
    return { ok: true, status: 200, plans: Array.isArray(data.plans) ? data.plans : [] };
  } catch {
    return { ok: false, status: 0, plans: [] };
  }
}

/** Read-only query for explainable Bot capability matches on a task. Never creates grants or dispatches. */
export async function loadTaskBotMatches({ fetchImpl = fetch, payOrigin, token, taskId }) {
  if (!token || !taskId) return { ok: false, message: "缺少任务或登录信息。" };
  let response;
  try {
    response = await fetchImpl(`${payOrigin}/api/core-agent/tasks/${encodeURIComponent(taskId)}/bot-matches`, {
      method: "GET",
      headers: { accept: "application/json", authorization: `Bearer ${token}` },
    });
  } catch {
    return { ok: false, message: "网络错误，稍后重试。" };
  }
  let body = null;
  try { body = await response.json(); } catch { body = null; }
  if (!response.ok || body?.ok !== true || !body?.match) {
    return { ok: false, status: response.status, message: body?.message || "暂时无法获取推荐执行者。" };
  }
  return { ok: true, match: body.match };
}

/** Pure DOM renderer for Bot recommendations, reasons, authorization state, and capability gaps. */
export function paintBotMatch(document, container, match) {
  if (!container) return;
  container.replaceChildren();
  if (!match || typeof match !== "object") return;
  const box = document.createElement("div");
  box.className = "bot-match-panel";
  const candidates = Array.isArray(match.candidates) ? match.candidates : [];
  const chosen = match.recommendedBotId ? candidates.find((c) => c?.botId === match.recommendedBotId) : null;

  const title = document.createElement("strong");
  if (chosen) {
    title.textContent = `推荐执行者：${chosen.name || chosen.botId}`;
  } else if (match.status === "missing_capability") {
    title.textContent = "当前没有可执行此任务的 Bot。";
  } else if (match.status === "offline") {
    title.textContent = "匹配的 Bot 当前离线，暂不可直接派发。";
  } else if (match.status === "blocked_dependency") {
    title.textContent = "前置依赖任务尚未完成，暂不可派发。";
  } else if (match.status === "unknown_side_effect") {
    title.textContent = "任务存在未知副作用状态，禁止重复派发。";
  } else if (match.status === "needs_selection") {
    title.textContent = "多个 Bot 均满足要求，请选择执行者。";
  } else {
    title.textContent = "暂无推荐结果。";
  }
  box.append(title);

  const reasons = Array.isArray(match.reasons) ? match.reasons : [];
  if (reasons.length) {
    const ul = document.createElement("ul");
    for (const r of reasons) {
      const li = document.createElement("li");
      li.textContent = chosen ? `✓ ${r}` : r;
      ul.append(li);
    }
    box.append(ul);
  }
  if (Array.isArray(match.missingCapabilities) && match.missingCapabilities.length) {
    const gap = document.createElement("p");
    gap.textContent = `缺少能力：${match.missingCapabilities.join("、")}。建议：为现有 Bot 启用对应技能。`;
    box.append(gap);
  }
  if (chosen) {
    const auth = document.createElement("p");
    auth.textContent = chosen.authorization === "granted" ? "执行权限：已授权" : "执行权限：需要确认";
    box.append(auth);
  }
  for (const candidate of candidates) {
    if (!candidate.autoGrantId && !candidate.eligible) continue;
    const button = actionButton(document, "task", match.taskId, candidate.autoGrantId ? "revoke-bot" : "grant-bot",
      candidate.autoGrantId ? "撤销 " + candidate.name + " 的自动授权" : "授权 " + candidate.name + " 自动执行此任务（24 小时）");
    button.dataset.capability = candidate.capabilityId;
    if (candidate.autoGrantId) button.dataset.grantId = candidate.autoGrantId;
    box.append(button);
  }
  container.append(box);
}

/** Read-only query for topological dependency waves and ready/blocked tasks of a goal. */
export async function loadGoalExecutionPlan({ fetchImpl = fetch, payOrigin, token, goalId }) {
  const origin = typeof payOrigin === "string" ? payOrigin.replace(/\/+$/, "") : "";
  if (!origin || !token || !goalId) return { ok: false, message: "缺少目标或登录信息。" };
  let response;
  try {
    response = await fetchImpl(`${origin}/api/core-agent/goals/${encodeURIComponent(goalId)}/execution-plan`, {
      method: "GET",
      headers: { accept: "application/json", authorization: `Bearer ${token}` },
    });
  } catch {
    return { ok: false, message: "网络错误，稍后重试。" };
  }
  if (!stayedOn(origin, response)) return { ok: false, message: "网络错误，稍后重试。" };
  let body = null;
  try { body = await response.json(); } catch { body = null; }
  if (!response.ok || body?.ok !== true || !body?.plan) {
    return { ok: false, status: response.status, message: body?.message || "暂时无法获取执行顺序。" };
  }
  return { ok: true, plan: body.plan };
}

/** Pure DOM renderer for goal execution waves, ready tasks, blocked dependencies, and cycles. */
export function paintExecutionPlan(document, container, plan) {
  if (!container) return;
  container.replaceChildren();
  if (!plan || typeof plan !== "object") return;
  const box = document.createElement("div");
  box.className = "execution-plan-panel";
  const heading = document.createElement("strong");
  heading.textContent = "任务执行顺序";
  box.append(heading);
  const waves = Array.isArray(plan.waves) ? plan.waves : [];
  if (waves.length) {
    const ol = document.createElement("ol");
    for (const wave of waves) {
      const li = document.createElement("li");
      li.textContent = wave.map((t) => `${t.title || t.taskId}（${t.status}）`).join("、");
      ol.append(li);
    }
    box.append(ol);
  }
  const readyCount = Array.isArray(plan.readyTaskIds) ? plan.readyTaskIds.length : 0;
  const blocked = Array.isArray(plan.blockedTasks) ? plan.blockedTasks : [];
  const summary = document.createElement("p");
  summary.textContent = `当前可立即派发：${readyCount} 项｜等待前置依赖：${blocked.length} 项`;
  box.append(summary);
  if (blocked.length) {
    const ul = document.createElement("ul");
    for (const b of blocked) {
      const li = document.createElement("li");
      const waiting = Array.isArray(b.blockingTitles) ? b.blockingTitles.join("、") : "";
      li.textContent = `${b.title || b.taskId} — 等待：${waiting}`;
      ul.append(li);
    }
    box.append(ul);
  }
  if (Array.isArray(plan.cycleTaskIds) && plan.cycleTaskIds.length) {
    const warn = document.createElement("p");
    warn.textContent = `检测到循环依赖任务：${plan.cycleTaskIds.join("、")}`;
    box.append(warn);
  }
  container.append(box);
}

/** Read-only query for a goal's follow-up status, attention items, and decideable flag. */
export async function loadGoalFollowUp({ fetchImpl = fetch, payOrigin, token, goalId }) {
  const origin = typeof payOrigin === "string" ? payOrigin.replace(/\/+$/, "") : "";
  if (!origin || !token || !goalId) return { ok: false, message: "缺少目标或登录信息。" };
  let response;
  try {
    response = await fetchImpl(`${origin}/api/core-agent/goals/${encodeURIComponent(goalId)}/follow-up`, {
      method: "GET",
      headers: { accept: "application/json", authorization: `Bearer ${token}` },
    });
  } catch {
    return { ok: false, message: "网络错误，稍后重试。" };
  }
  if (!stayedOn(origin, response)) return { ok: false, message: "网络错误，稍后重试。" };
  let body = null;
  try { body = await response.json(); } catch { body = null; }
  if (!response.ok || body?.ok !== true || !body?.followUp) {
    return { ok: false, status: response.status, message: body?.message || "暂时无法获取跟进状态。" };
  }
  return { ok: true, followUp: body.followUp, goal: body.goal ?? null };
}

/** Explicit user-triggered request for Core Agent to advance one authorized step on a goal. */
export async function decideGoalNextRequest({ fetchImpl = fetch, payOrigin, token, goalId }) {
  const origin = typeof payOrigin === "string" ? payOrigin.replace(/\/+$/, "") : "";
  if (!origin || !token || !goalId) return { ok: false, message: "缺少目标或登录信息。" };
  let response;
  try {
    response = await fetchImpl(`${origin}/api/core-agent/goals/${encodeURIComponent(goalId)}/decide`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({}),
    });
  } catch {
    return { ok: false, message: "网络错误，稍后重试。" };
  }
  if (!stayedOn(origin, response)) return { ok: false, message: "网络错误，稍后重试。" };
  let body = null;
  try { body = await response.json(); } catch { body = null; }
  if (!body || typeof body !== "object") {
    return { ok: false, status: response.status, message: "推进失败，稍后重试。" };
  }
  return {
    ok: response.ok && body.ok === true,
    status: response.status,
    decided: body.decided || "",
    performed: body.performed === true,
    message: body.message || (body.decided === "allowed" ? "已按授权推进下一步。" : "已停下等待处理。"),
    recommendedBotId: body.recommendedBotId || null,
    missingCapabilities: Array.isArray(body.missingCapabilities) ? body.missingCapabilities : [],
    blockingTaskIds: Array.isArray(body.blockingTaskIds) ? body.blockingTaskIds : [],
    goal: body.goal ?? null,
  };
}

/** Read-only query for account-level follow-up summary across active/paused goals. */
export async function loadAccountFollowUp({ fetchImpl = fetch, payOrigin, token }) {
  const origin = typeof payOrigin === "string" ? payOrigin.replace(/\/+$/, "") : "";
  if (!origin || !token) return { ok: false, message: "请先登录。" };
  let response;
  try {
    response = await fetchImpl(`${origin}/api/core-agent/follow-up`, {
      method: "GET",
      headers: { accept: "application/json", authorization: `Bearer ${token}` },
    });
  } catch {
    return { ok: false, message: "网络错误，稍后重试。" };
  }
  if (!stayedOn(origin, response)) return { ok: false, message: "网络错误，稍后重试。" };
  let body = null;
  try { body = await response.json(); } catch { body = null; }
  if (!response.ok || body?.ok !== true || !body?.summary) {
    return { ok: false, status: response.status, message: body?.message || "暂时无法获取跟进汇总。" };
  }
  return { ok: true, summary: body.summary, goals: Array.isArray(body.goals) ? body.goals : [] };
}

/** Explicit user-triggered state reconciliation for running/verifying tasks on a goal. */
export async function reconcileGoalFollowUp({ fetchImpl = fetch, payOrigin, token, goalId }) {
  const origin = typeof payOrigin === "string" ? payOrigin.replace(/\/+$/, "") : "";
  if (!origin || !token || !goalId) return { ok: false, message: "缺少目标或登录信息。" };
  let response;
  try {
    response = await fetchImpl(`${origin}/api/core-agent/goals/${encodeURIComponent(goalId)}/follow-up/reconcile`, {
      method: "POST",
      headers: { accept: "application/json", authorization: `Bearer ${token}` },
    });
  } catch {
    return { ok: false, message: "网络错误，稍后重试。" };
  }
  if (!stayedOn(origin, response)) return { ok: false, message: "网络错误，稍后重试。" };
  let body = null;
  try { body = await response.json(); } catch { body = null; }
  if (!response.ok || body?.ok !== true || !body?.followUp) {
    return { ok: false, status: response.status, message: body?.message || "暂时无法对账运行状态。" };
  }
  return { ok: true, followUp: body.followUp, goal: body.goal ?? null };
}

/** Pure DOM renderer for a goal's follow-up status, attention items, recent records, and explicit reconcile button. */
export function paintFollowUp(document, container, followUp, goalId = "") {
  if (!container) return;
  container.replaceChildren();
  if (!followUp || typeof followUp !== "object") return;
  const box = document.createElement("div");
  box.className = "follow-up-panel";
  const heading = document.createElement("strong");
  heading.textContent = "目标跟进状态";
  box.append(heading);
  const summary = document.createElement("p");
  if (followUp.decideable === true) {
    summary.textContent = "存在已授权且依赖已就绪的下一步，可点击「推进下一步」。";
  } else if (followUp.next?.reason) {
    summary.textContent = `当前状态：${followUp.next.reason}`;
  } else {
    summary.textContent = "暂无需要处理的事项。";
  }
  box.append(summary);
  if (goalId && followUp.next?.kind === "await_evidence") {
    box.append(actionButton(document, "goal", goalId, "reconcile-follow-up", "对账运行状态"));
  }
  const attention = Array.isArray(followUp.attention) ? followUp.attention : [];
  if (attention.length) {
    const ul = document.createElement("ul");
    for (const item of attention) {
      const li = document.createElement("li");
      li.textContent = `${item.kind || "notice"}：${item.reason || ""}`;
      ul.append(li);
    }
    box.append(ul);
  }
  const records = Array.isArray(followUp.records) ? followUp.records.slice(0, 5) : [];
  if (records.length) {
    const recTitle = document.createElement("p");
    recTitle.textContent = "最近跟进记录：";
    box.append(recTitle);
    const recList = document.createElement("ul");
    for (const rec of records) {
      const li = document.createElement("li");
      const cap = [rec.capability, rec.action].filter(Boolean).join("/");
      const ver = rec.verified === true ? "已核验" : "未核验";
      li.textContent = `${rec.decision || "record"}${cap ? `（${cap}）` : ""} · ${ver}`;
      recList.append(li);
    }
    box.append(recList);
  }
  container.append(box);
}

/** Pure DOM renderer for the read-only account-level follow-up summary across active goals. */
export function paintAccountFollowUp(document, container, data) {
  if (!container) return;
  container.replaceChildren();
  if (!data || typeof data !== "object" || !data.summary) return;
  const s = data.summary;
  const box = document.createElement("div");
  box.className = "account-follow-up-panel";
  const heading = document.createElement("strong");
  heading.textContent = "全部目标跟进汇总";
  box.append(heading);
  const stats = document.createElement("p");
  stats.textContent = `进行中目标：${s.totalGoals ?? 0}｜需关注：${s.needsAttentionCount ?? 0}｜可推进：${s.decideableCount ?? 0}｜等待结果：${s.awaitingEvidenceCount ?? 0}`;
  box.append(stats);
  const goals = Array.isArray(data.goals) ? data.goals : [];
  if (goals.length) {
    const ul = document.createElement("ul");
    for (const g of goals) {
      const li = document.createElement("li");
      const statusText = g.attentionCount > 0
        ? `需关注（${g.attention[0]?.reason || g.attention[0]?.kind || "待处理"}）`
        : g.decideable
          ? "已授权，可推进下一步"
          : (g.next?.reason || "暂无待处理项");
      const line = document.createElement("span");
      line.textContent = `${g.title || g.goalId} — ${statusText}`;
      li.append(line);
      if (g.goalId) {
        const actions = document.createElement("div");
        actions.className = "row";
        actions.append(actionButton(document, "goal", g.goalId, "follow-up", "查看跟进"));
        if (g.decideable === true) {
          actions.append(actionButton(document, "goal", g.goalId, "decide-next", "推进下一步"));
        }
        if (g.next?.kind === "await_evidence") {
          actions.append(actionButton(document, "goal", g.goalId, "reconcile-follow-up", "对账运行状态"));
        }
        li.append(actions);
      }
      ul.append(li);
    }
    box.append(ul);
  }
  container.append(box);
}
