/** An explicit, revocable goal plan for one account.
 * A plan starts as a stored draft beside goals. It is not a goal and runs nothing.
 * The user's own sentence stays on the plan as sourceText, so the proposal is
 * traceable to what the user actually asked for.
 * A draft can be edited (the revision bumps and the previous proposal is kept in
 * history) or rejected. Rejecting materializes nothing.
 * Accepting a draft materializes exactly one goal through the existing goal
 * creation path; the parsed proposal is a valid goal-creation input.
 * Revoking an accepted plan archives that goal only while no dispatch row has
 * touched any of its tasks. Executed work is never revoked away.
 * The split between Goal, Project, Task, and Thread stays an open question:
 * a plan proposes goals, milestones, and tasks only, and stays revocable.
 * Model replies are rejected by the core-agent router before they reach here. */

import { isRetained } from "./retention.mjs";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TEXT_MAX = 4000;
const MAX_PLANS = 40;
const MAX_HISTORY = 20;
const NOT_NOW = "这一步现在不能做。";
const NO_ACTION = "没有这项操作。";
const NO_FIELDS = "没有要改的内容。";
const NETWORK = "网络错误，稍后重试";
const ACTIONS = new Set(["edit", "accept", "reject", "revoke"]);

function fail(status, message) {
  return { status, body: { ok: false, message } };
}

function uuid(value) {
  return typeof value === "string" && ID.test(value) ? value.toLowerCase() : "";
}

function stamp(now) {
  return new Date(now).toISOString();
}

function pathId(raw) {
  try {
    return decodeURIComponent(String(raw ?? ""));
  } catch {
    return "";
  }
}

function plansTable(tables) {
  if (!tables.corePlans) tables.corePlans = new Map();
  return tables.corePlans;
}

function planOf(tables, userId, raw) {
  const id = uuid(raw);
  const row = id ? plansTable(tables).get(id) : null;
  if (!row || isRetained(row) || row.ownerUserId !== userId) return null;
  return row;
}

function byCreated(a, b) {
  return String(a.createdAt).localeCompare(String(b.createdAt)) || a.id.localeCompare(b.id);
}

function planView(row) {
  return {
    id: row.id,
    ownerUserId: row.ownerUserId,
    coreAgentId: row.coreAgentId,
    sourceText: row.sourceText,
    proposal: row.proposal,
    ...(row.planningMeta ? { planningMeta: row.planningMeta } : {}),
    status: row.status,
    revision: row.revision,
    goalId: row.goalId,
    history: row.history.map((entry) => ({ ...entry })),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function note(row, action, now, previous) {
  row.history.push({
    revision: row.revision,
    action,
    at: stamp(now),
    ...(previous ? { proposal: previous } : {}),
  });
  if (row.history.length > MAX_HISTORY) row.history.splice(0, row.history.length - MAX_HISTORY);
  row.updatedAt = stamp(now);
}

function readSourceText(value) {
  if (typeof value !== "string" || !value.trim()) return fail(400, "先写你的原话。");
  const text = value.trim();
  if ([...text].length > TEXT_MAX) return fail(400, "写得太长了。");
  return { value: text };
}

function createPlan(tables, user, input, now, hooks) {
  const sourceText = readSourceText(input.sourceText);
  if (sourceText.status) return sourceText;
  if (!input.proposal || typeof input.proposal !== "object" || Array.isArray(input.proposal)) return fail(400, "计划格式不对。");
  const read = hooks.readGoal(input.proposal);
  if (read.status) return read;
  const table = plansTable(tables);
  let count = 0;
  for (const row of table.values()) if (row && !isRetained(row) && row.ownerUserId === user.id) count += 1;
  if (count >= MAX_PLANS) return fail(400, "计划太多了。");
  const at = stamp(now);
  const row = {
    id: crypto.randomUUID(),
    ownerUserId: user.id,
    coreAgentId: "",
    sourceText: sourceText.value,
    proposal: read.value,
    ...(input.planningMeta && typeof input.planningMeta === "object" && !Array.isArray(input.planningMeta) ? { planningMeta: input.planningMeta } : {}),
    status: "draft",
    revision: 1,
    goalId: "",
    history: [],
    createdAt: at,
    updatedAt: at,
  };
  note(row, "create", now);
  table.set(row.id, row);
  return { status: 200, body: { ok: true, plan: planView(row) } };
}

function editPlan(tables, user, row, input, now, hooks) {
  if (row.status !== "draft") return fail(409, NOT_NOW);
  if (!Object.hasOwn(input, "proposal") && !Object.hasOwn(input, "sourceText")) return fail(400, NO_FIELDS);
  if (input.proposal !== undefined && (!input.proposal || typeof input.proposal !== "object" || Array.isArray(input.proposal))) {
    return fail(400, "计划格式不对。");
  }
  const merged = { ...row.proposal, ...input.proposal };
  const read = hooks.readGoal(merged);
  if (read.status) return read;
  let sourceText = row.sourceText;
  if (Object.hasOwn(input, "sourceText")) {
    const next = readSourceText(input.sourceText);
    if (next.status) return next;
    sourceText = next.value;
  }
  const previous = row.proposal;
  row.proposal = read.value;
  if (input.planningMeta && typeof input.planningMeta === "object" && !Array.isArray(input.planningMeta)) {
    row.planningMeta = input.planningMeta;
  } else if (row.planningMeta?.tasks) {
    // Reconcile metadata against edited tasks by real index or exact unique task signature when shifted by deletion.
    const prevTasks = Array.isArray(previous?.tasks) ? previous.tasks : [];
    const nextTasks = Array.isArray(read.value.tasks) ? read.value.tasks : [];
    const oldToNew = new Map();
    const usedNew = new Set();
    for (const meta of row.planningMeta.tasks) {
      const idx = meta?.index;
      if (!Number.isInteger(idx) || idx < 0) continue;
      if (idx < nextTasks.length && nextTasks[idx]?.title === meta.title && !usedNew.has(idx)) {
        oldToNew.set(idx, idx);
        usedNew.add(idx);
        continue;
      }
      const prev = prevTasks[idx];
      if (!prev) continue;
      const matches = nextTasks
        .map((t, ni) => ({ t, ni }))
        .filter(({ t, ni }) => !usedNew.has(ni) && t?.title === prev.title && t?.brief === prev.brief && t?.doneWhen === prev.doneWhen);
      if (matches.length === 1) {
        oldToNew.set(idx, matches[0].ni);
        usedNew.add(matches[0].ni);
      }
    }
    const matched = [];
    for (const meta of row.planningMeta.tasks) {
      if (!oldToNew.has(meta?.index)) continue;
      const nextIdx = oldToNew.get(meta.index);
      const nextMeta = { ...meta, index: nextIdx };
      if (Array.isArray(meta.dependsOn)) {
        const dependsOn = meta.dependsOn
          .map((dep) => oldToNew.get(dep))
          .filter((dep) => Number.isInteger(dep) && dep >= 0 && dep < nextTasks.length && dep !== nextIdx);
        if (dependsOn.length) nextMeta.dependsOn = [...new Set(dependsOn)];
        else delete nextMeta.dependsOn;
      }
      matched.push(nextMeta);
    }
    row.planningMeta = {
      ...(row.planningMeta.summary ? { summary: row.planningMeta.summary } : {}),
      tasks: matched,
    };
  }
  row.sourceText = sourceText;
  row.revision += 1;
  note(row, "edit", now, previous);
  return { status: 200, body: { ok: true, plan: planView(row) } };
}

function acceptPlan(tables, user, row, input, now, hooks) {
  if (row.status !== "draft") return fail(409, NOT_NOW);
  const hasExpected = Boolean(input && Object.hasOwn(input, "expectedRevision"));
  const requiresRevision = hasExpected || Boolean(row.planningMeta) || row.revision > 1;
  if (requiresRevision) {
    if (!hasExpected || !Number.isInteger(input.expectedRevision) || input.expectedRevision !== row.revision) {
      return { status: 409, body: { ok: false, reason: "stale_revision", conflictKind: "stale_revision", message: "计划已更新，请重新审阅后再接受。" } };
    }
  }
  const made = hooks.createGoal(row.proposal, row.planningMeta);
  if (made.status !== 200 || !made.body?.goal) return made;
  row.status = "accepted";
  row.goalId = made.body.goal.id;
  row.coreAgentId = made.body.goal.coreAgentId;
  note(row, "accept", now);
  return { status: 200, body: { ok: true, plan: planView(row), goal: made.body.goal } };
}

function rejectPlan(row, now) {
  if (row.status !== "draft") return fail(409, NOT_NOW);
  row.status = "rejected";
  note(row, "reject", now);
  return { status: 200, body: { ok: true, plan: planView(row) } };
}

function revokePlan(tables, user, row, now) {
  if (row.status !== "accepted") return fail(409, NOT_NOW);
  const goal = tables.goals.get(row.goalId);
  if (!goal || isRetained(goal) || goal.ownerUserId !== user.id) return fail(404, "没有这个目标。");
  const taskIds = new Set();
  for (const task of tables.coreTasks.values()) {
    if (task && !isRetained(task) && task.goalId === goal.id) taskIds.add(task.id);
  }
  for (const dispatch of tables.coreDispatches?.values?.() ?? []) {
    if (dispatch && !isRetained(dispatch) && dispatch.ownerUserId === user.id && taskIds.has(dispatch.taskId)) {
      return fail(409, "这个目标已经开始执行，不能撤销计划，可以归档目标。");
    }
  }
  goal.status = "archived";
  goal.updatedAt = stamp(now);
  row.status = "revoked";
  note(row, "revoke", now);
  return { status: 200, body: { ok: true, plan: planView(row) } };
}

/** Null when `path` is not a plan route. The caller has already rejected model replies. */
export function routeCorePlan(method, path, input, user, tables, now, hooks) {
  if (path !== "/api/core-agent/plans" && !path.startsWith("/api/core-agent/plans/")) return null;
  if (method === "GET" && path === "/api/core-agent/plans") {
    const plans = [...plansTable(tables).values()]
      .filter((row) => row && !isRetained(row) && row.ownerUserId === user.id)
      .sort(byCreated)
      .map(planView);
    return { status: 200, body: { ok: true, plans } };
  }
  if (method === "POST" && path === "/api/core-agent/plans") return createPlan(tables, user, input, now, hooks);
  const item = path.match(/^\/api\/core-agent\/plans\/([^/]+)$/);
  if (!item) return fail(404, NETWORK);
  const row = planOf(tables, user.id, pathId(item[1]));
  if (!row) return fail(404, "没有这份计划。");
  if (method === "GET") return { status: 200, body: { ok: true, plan: planView(row) } };
  if (method !== "POST") return fail(404, NETWORK);
  const action = typeof input.action === "string" && ACTIONS.has(input.action) ? input.action : "";
  if (!action) return fail(400, NO_ACTION);
  if (action === "edit") return editPlan(tables, user, row, input, now, hooks);
  if (action === "accept") return acceptPlan(tables, user, row, input, now, hooks);
  if (action === "reject") return rejectPlan(row, now);
  return revokePlan(tables, user, row, now);
}
