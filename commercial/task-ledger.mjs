/** S2-B durable state-transition guard, per-operation side-effect ledger,
 * and content-bound idempotency helpers for commercial Core Agent tasks.
 *
 * Explicit transaction boundary:
 *   1. Commercial ledger commits reservations/stateVersion atomically BEFORE calling Runtime.
 *   2. Runtime executes in its own runtime.db (SQLite WAL BEGIN IMMEDIATE) outside this commit.
 *   3. Settlement reconciles back with expectedStateVersion CAS; unknown outcomes block auto-retry.
 *
 * Does not modify existing `evidenceOk`, `acceptance.outcome`, `completionBasis`, or `dispatch.sideEffect`. */

import { createHash } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { evaluateTaskTransition } from "./task-state.mjs";

const SIDE_EFFECT_STATES = new Set(["not_started", "in_progress", "done", "unknown"]);

function ensureMap(tables, key) {
  if (!tables[key] || typeof tables[key].get !== "function") {
    tables[key] = new Map();
  }
  return tables[key];
}

export function ensureLedgerTables(tables) {
  ensureMap(tables, "coreSideEffects");
  ensureMap(tables, "coreObservations");
  ensureMap(tables, "coreIdempotency");
  return tables;
}

function canonicalJson(value) {
  if (value === undefined) return "undefined";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}

export function computeContentDigest(payload) {
  return createHash("sha256").update(canonicalJson(payload)).digest("hex");
}

/** Idempotency key bound to account, task, operation kind, and canonical request content. */
export function computeIdempotencyKey({ ownerUserId, taskId, kind, payload }) {
  return createHash("sha256")
    .update(canonicalJson({
      ownerUserId: String(ownerUserId || "").toLowerCase(),
      taskId: String(taskId || "").toLowerCase(),
      kind: String(kind || ""),
      contentDigest: computeContentDigest(payload ?? null),
    }))
    .digest("hex");
}

/** Atomic JSON snapshot write via temp file + fsync + rename. */
export function atomicWriteJson(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  const content = JSON.stringify(data);
  const fd = openSync(tmpPath, "w", 0o600);
  try {
    writeFileSync(fd, content, "utf8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmpPath, filePath);
}

export function currentStateVersion(task) {
  return Number.isInteger(task?.stateVersion) && task.stateVersion >= 0 ? task.stateVersion : 0;
}

/** Classify conflict outcomes so S2-C Outbox never treats every HTTP 409 as "safe to delete". */
export function classifyConflict(reason) {
  if (reason === "duplicate_persisted" || reason === "already_completed") return "duplicate_persisted";
  if (
    reason === "stale_version"
    || reason === "prior_dispatch_active"
    || reason === "not_accepting_evidence"
    || reason === "observation_in_progress"
  ) {
    return "transient_conflict";
  }
  if (reason === "criteria_changed" || reason === "stale_revision") return "stale_revision";
  if (
    reason === "identity_mismatch"
    || reason === "observation_identity_mismatch"
    || reason === "observation_content_conflict"
    || reason === "assignment_mismatch"
  ) {
    return "identity_mismatch";
  }
  return "terminal_rejected";
}

/** Persisted atomic transition using evaluateTaskTransition + monotonic stateVersion CAS.
 * If `persist` throws, task status and stateVersion are rolled back to their prior values. */
export function applyTaskTransition(tables, task, event, guards = {}, options = {}) {
  if (!task || typeof task !== "object") {
    return { ok: false, status: 404, reason: "missing_task", conflictKind: "terminal_rejected" };
  }
  const prevStatus = task.status;
  const prevVersion = currentStateVersion(task);
  const prevUpdatedAt = task.updatedAt;
  const prevBlockingReason = task.blockingReason;

  if (options.expectedStateVersion !== undefined && options.expectedStateVersion !== prevVersion) {
    return {
      ok: false,
      status: 409,
      reason: "stale_version",
      conflictKind: classifyConflict("stale_version"),
      expectedStateVersion: options.expectedStateVersion,
      actualStateVersion: prevVersion,
    };
  }

  const verdict = evaluateTaskTransition(prevStatus, event, guards);
  if (!verdict.allowed) {
    return {
      ok: false,
      status: 409,
      reason: verdict.reason,
      conflictKind: classifyConflict(verdict.reason),
      stateVersion: prevVersion,
    };
  }

  if (verdict.idempotent === true && verdict.to === prevStatus) {
    return { ok: true, idempotent: true, from: prevStatus, to: verdict.to, stateVersion: prevVersion };
  }

  const nextVersion = prevVersion + 1;
  task.status = verdict.to;
  task.stateVersion = nextVersion;
  if (options.now !== undefined) task.updatedAt = new Date(options.now).toISOString();
  if (verdict.blockingReason !== undefined) task.blockingReason = verdict.blockingReason;
  else if (verdict.to === "completed" || verdict.to === "cancelled" || verdict.to === "ready" || verdict.to === "running") {
    delete task.blockingReason;
  }

  if (typeof options.persist === "function") {
    try {
      options.persist(tables, task);
    } catch (error) {
      task.status = prevStatus;
      task.stateVersion = prevVersion;
      if (prevUpdatedAt === undefined) delete task.updatedAt;
      else task.updatedAt = prevUpdatedAt;
      if (prevBlockingReason === undefined) delete task.blockingReason;
      else task.blockingReason = prevBlockingReason;
      throw error;
    }
  }

  return {
    ok: true,
    idempotent: false,
    from: prevStatus,
    to: verdict.to,
    stateVersion: nextVersion,
    ...(verdict.blockingReason ? { blockingReason: verdict.blockingReason } : {}),
  };
}

function sideEffectKey({ ownerUserId, taskId, dispatchId, operationId }) {
  return `${String(ownerUserId).toLowerCase()}:${String(taskId).toLowerCase()}:${String(dispatchId)}:${String(operationId)}`;
}

/** Track multiple independent side-effect operations under one task/dispatch.
 * Unknown outcomes are never auto-downgraded back to not_started. */
export function recordSideEffect(tables, entry, now = Date.now()) {
  ensureLedgerTables(tables);
  if (!entry || !SIDE_EFFECT_STATES.has(entry.status)) {
    return { ok: false, status: 400, reason: "invalid_side_effect_status" };
  }
  if (!entry.ownerUserId || !entry.taskId || !entry.dispatchId || !entry.operationId) {
    return { ok: false, status: 400, reason: "incomplete_side_effect_key" };
  }
  const key = sideEffectKey(entry);
  const existing = tables.coreSideEffects.get(key);
  if (existing && existing.status === "done" && entry.status !== "done") {
    return { ok: false, status: 409, reason: "side_effect_already_done", record: existing };
  }
  if (existing && existing.status === "unknown" && entry.status === "not_started") {
    return { ok: false, status: 409, reason: "side_effect_unknown", record: existing };
  }
  const record = {
    ownerUserId: String(entry.ownerUserId).toLowerCase(),
    taskId: String(entry.taskId).toLowerCase(),
    dispatchId: String(entry.dispatchId),
    operationId: String(entry.operationId),
    status: entry.status,
    ...(entry.detail ? { detail: String(entry.detail).slice(0, 200) } : {}),
    updatedAt: new Date(now).toISOString(),
  };
  tables.coreSideEffects.set(key, record);
  return { ok: true, record };
}

export function getSideEffect(tables, ref) {
  ensureLedgerTables(tables);
  return tables.coreSideEffects.get(sideEffectKey(ref)) ?? null;
}

export function aggregateSideEffectStatus(tables, { ownerUserId, taskId, dispatchId }) {
  ensureLedgerTables(tables);
  const prefix = `${String(ownerUserId).toLowerCase()}:${String(taskId).toLowerCase()}:${String(dispatchId)}:`;
  let sawInProgress = false;
  let sawDone = false;
  let sawNotStarted = false;
  for (const [key, row] of tables.coreSideEffects.entries()) {
    if (!key.startsWith(prefix)) continue;
    if (row.status === "unknown") return "unknown";
    if (row.status === "in_progress") sawInProgress = true;
    else if (row.status === "done") sawDone = true;
    else if (row.status === "not_started") sawNotStarted = true;
  }
  if (sawInProgress) return "in_progress";
  if (sawDone && !sawNotStarted) return "done";
  if (sawDone) return "in_progress";
  return "not_started";
}

function observationIdentityOf(obs) {
  return {
    ownerUserId: String(obs.ownerUserId || "").toLowerCase(),
    desktopId: String(obs.desktopId || ""),
    taskId: String(obs.taskId || "").toLowerCase(),
    dispatchId: String(obs.dispatchId || "").toLowerCase(),
    runtimeAssignmentId: String(obs.runtimeAssignmentId || "").toLowerCase(),
    botId: String(obs.botId || ""),
    threadId: String(obs.threadId || ""),
    criteriaSchemaVersion: obs.criteriaSchemaVersion ?? null,
    criteriaRevision: obs.criteriaRevision ?? null,
  };
}

/** Two-phase observation reservation (adapted from AWS Powertools IdempotencyHandler lifecycle):
 *   1. reserveObservation -> marks in_progress BEFORE persisting to Runtime.
 *   2. confirmObservation -> marks persisted AFTER Runtime confirms durable write.
 *   3. releaseObservation -> removes in_progress reservation on explicit failure (e.g. 503) so retry succeeds.
 * Only persisted records return `duplicate_persisted`; in_progress duplicates return 409 transient_conflict. */
export function reserveObservation(tables, obs, now = Date.now()) {
  ensureLedgerTables(tables);
  const observationId = typeof obs?.observationId === "string" ? obs.observationId.trim() : "";
  if (!observationId) {
    return { ok: false, status: 400, reason: "missing_observation_id", conflictKind: "terminal_rejected" };
  }
  const identity = observationIdentityOf(obs);
  const contentDigest = computeContentDigest(obs.content ?? null);
  const existing = tables.coreObservations.get(observationId);
  if (existing) {
    const sameIdentity = canonicalJson(existing.identity) === canonicalJson(identity);
    if (!sameIdentity) {
      return {
        ok: false,
        status: 409,
        reason: "observation_identity_mismatch",
        conflictKind: classifyConflict("observation_identity_mismatch"),
      };
    }
    if (existing.contentDigest !== contentDigest) {
      return {
        ok: false,
        status: 409,
        reason: "observation_content_conflict",
        conflictKind: classifyConflict("observation_content_conflict"),
      };
    }
    // Legacy rows without status are treated as persisted for backward compatibility.
    if (existing.status === "commit_unknown") {
      return {
        ok: false,
        status: 409,
        reason: "commit_unknown",
        conflictKind: "commit_unknown",
        needsReconcile: true,
        record: existing,
      };
    }
    if (existing.status === "in_progress") {
      return {
        ok: false,
        status: 409,
        reason: "observation_in_progress",
        conflictKind: classifyConflict("observation_in_progress"),
      };
    }
    return {
      ok: true,
      idempotent: true,
      conflictKind: "duplicate_persisted",
      record: existing,
    };
  }
  const record = {
    observationId,
    identity,
    contentDigest,
    status: "in_progress",
    reservedAt: new Date(now).toISOString(),
  };
  tables.coreObservations.set(observationId, record);
  return { ok: true, idempotent: false, reserved: true, record };
}

export function confirmObservation(tables, observationId, receipt = null, now = Date.now()) {
  ensureLedgerTables(tables);
  const existing = tables.coreObservations.get(observationId);
  if (!existing) return { ok: false, reason: "not_found" };
  const updated = {
    ...existing,
    status: "persisted",
    persistedAt: new Date(now).toISOString(),
    ...(receipt ? { receipt } : {}),
  };
  tables.coreObservations.set(observationId, updated);
  return { ok: true, record: updated };
}

export function markObservationUnknown(tables, observationId, now = Date.now()) {
  ensureLedgerTables(tables);
  const existing = tables.coreObservations.get(observationId);
  if (!existing || existing.status === "persisted") return { ok: false, reason: "not_reconcilable" };
  const updated = {
    ...existing,
    status: "commit_unknown",
    unknownAt: new Date(now).toISOString(),
  };
  tables.coreObservations.set(observationId, updated);
  return { ok: true, record: updated };
}

export function releaseObservation(tables, observationId) {
  ensureLedgerTables(tables);
  const existing = tables.coreObservations.get(observationId);
  if (!existing || (existing.status !== "in_progress" && existing.status !== "commit_unknown")) return false;
  tables.coreObservations.delete(observationId);
  return true;
}

/** Convenience single-step registration for already-persisted observations. */
export function registerObservation(tables, obs, now = Date.now()) {
  const reserved = reserveObservation(tables, obs, now);
  if (!reserved.ok || reserved.idempotent) return reserved;
  const confirmed = confirmObservation(tables, reserved.record.observationId, null, now);
  return { ok: true, idempotent: false, record: confirmed.record };
}

/** Generic idempotent claim for one-shot actions: task_close, memory_write, downstream_trigger, dispatch. */
export function claimOnce(tables, { ownerUserId, taskId, kind, payload }, now = Date.now()) {
  ensureLedgerTables(tables);
  const key = computeIdempotencyKey({ ownerUserId, taskId, kind, payload });
  const existing = tables.coreIdempotency.get(key);
  if (existing) {
    return { ok: true, claimed: false, duplicate: true, key, record: existing };
  }
  const record = {
    key,
    ownerUserId: String(ownerUserId || "").toLowerCase(),
    taskId: String(taskId || "").toLowerCase(),
    kind: String(kind || ""),
    claimedAt: new Date(now).toISOString(),
  };
  tables.coreIdempotency.set(key, record);
  return { ok: true, claimed: true, duplicate: false, key, record };
}
