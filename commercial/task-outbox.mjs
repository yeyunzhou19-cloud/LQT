/** S2-C durable desktop evidence Outbox with classified HTTP 409 handling.
 *
 * Security & persistence contract:
 *   - Never stores digest-only records to substitute for file-content acceptance.
 *   - Stores only already-validated payloads (no secrets, no truncated bodies) with explicit TTL.
 *   - On Unix, directory/file modes are restricted to 0700/0600; on Windows, callers MUST apply
 *     per-user ACL protection in the runtime directory (Unix mode bits alone do not protect Windows).
 *   - HTTP 409 responses are NEVER blindly deleted: each conflictKind maps to an explicit action. */

import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { classifyConflict, computeContentDigest } from "./task-ledger.mjs";

const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function writeAtomic(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeFileSync(fd, JSON.stringify(data), "utf8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, filePath);
}

export function loadOutbox(filePath) {
  if (!filePath || !existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    return Array.isArray(parsed?.entries) ? parsed.entries : [];
  } catch {
    return [];
  }
}

export function saveOutbox(filePath, entries) {
  writeAtomic(filePath, { version: 1, entries });
}

/** Enqueue one already-validated observation payload into the durable Outbox. */
export function enqueueOutbox(filePath, entry, now = Date.now()) {
  const observationId = typeof entry?.observationId === "string" ? entry.observationId.trim() : "";
  if (!observationId) return { ok: false, reason: "missing_observation_id" };
  const entries = loadOutbox(filePath);
  const contentDigest = computeContentDigest(entry.payload ?? null);
  const existing = entries.find((item) => item.observationId === observationId);
  if (existing) {
    if (existing.contentDigest !== contentDigest) {
      return { ok: false, reason: "observation_content_conflict", conflictKind: "identity_mismatch" };
    }
    return { ok: true, idempotent: true, entry: existing };
  }
  const record = {
    observationId,
    ownerUserId: String(entry.ownerUserId || "").toLowerCase(),
    taskId: String(entry.taskId || "").toLowerCase(),
    dispatchId: String(entry.dispatchId || "").toLowerCase(),
    runtimeAssignmentId: String(entry.runtimeAssignmentId || "").toLowerCase(),
    payload: entry.payload ?? {},
    contentDigest,
    status: "pending",
    attempts: 0,
    createdAt: now,
    expiresAt: now + (Number.isFinite(entry.maxAgeMs) ? entry.maxAgeMs : DEFAULT_MAX_AGE_MS),
  };
  entries.push(record);
  saveOutbox(filePath, entries);
  return { ok: true, idempotent: false, entry: record };
}

/** Apply server acknowledgment or classified 409 conflict without blindly deleting entries. */
export function settleOutboxEntry(filePath, observationId, result, now = Date.now()) {
  const entries = loadOutbox(filePath);
  const idx = entries.findIndex((item) => item.observationId === observationId);
  if (idx === -1) return { ok: false, reason: "not_found" };
  const entry = entries[idx];

  // Reliable server persistence confirmation (200 ok) or duplicate already persisted: safe to remove.
  if (result?.ok === true && result?.persisted === true) {
    entries.splice(idx, 1);
    saveOutbox(filePath, entries);
    return { ok: true, action: "acked_and_removed" };
  }

  const kind = result?.conflictKind || classifyConflict(result?.reason);
  if (kind === "duplicate_persisted") {
    entries.splice(idx, 1);
    saveOutbox(filePath, entries);
    return { ok: true, action: "acked_and_removed", conflictKind: kind };
  }
  if (kind === "transient_conflict") {
    entry.status = "pending";
    entry.attempts += 1;
    entry.lastReason = String(result?.reason || "transient_conflict");
    entry.updatedAt = now;
    saveOutbox(filePath, entries);
    return { ok: true, action: "retained_for_reconcile", conflictKind: kind };
  }
  if (kind === "stale_revision") {
    entry.status = "stale_stopped";
    entry.lastReason = String(result?.reason || "stale_revision");
    entry.updatedAt = now;
    delete entry.payload; // Drop file text body once stopped for stale revision; keep audit metadata.
    saveOutbox(filePath, entries);
    return { ok: true, action: "stopped_audit_kept", conflictKind: kind };
  }
  if (kind === "identity_mismatch") {
    entry.status = "quarantined";
    entry.lastReason = String(result?.reason || "identity_mismatch");
    entry.updatedAt = now;
    saveOutbox(filePath, entries);
    return { ok: true, action: "quarantined_security_event", conflictKind: kind };
  }
  entry.status = "archived_rejected";
  entry.lastReason = String(result?.reason || "terminal_rejected");
  entry.updatedAt = now;
  delete entry.payload;
  saveOutbox(filePath, entries);
  return { ok: true, action: "archived_with_reason", conflictKind: "terminal_rejected" };
}

/** Return pending entries that are not expired; expired entries are purged of payload text. */
export function pendingOutbox(filePath, now = Date.now()) {
  const entries = loadOutbox(filePath);
  let dirty = false;
  const active = [];
  for (const entry of entries) {
    if (entry.status !== "pending") continue;
    if (now >= entry.expiresAt) {
      entry.status = "expired";
      delete entry.payload;
      dirty = true;
      continue;
    }
    active.push(entry);
  }
  if (dirty) saveOutbox(filePath, entries);
  return active;
}
