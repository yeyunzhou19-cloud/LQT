// Host turns for one account's runtime.db. The store remains the execution record.
import { basename, dirname, resolve } from "node:path";

import { approvalModeWidens, type ApprovalMode } from "../shared/approval-mode.ts";
import { assignmentLevel } from "./runtime/level.ts";
import { Runtime } from "./runtime/runtime.ts";
import { openRuntimeStore, type EvidenceReceipt, type RuntimeStore } from "./runtime/store.ts";
import type { RunResult, TurnEvidence, TurnRunner } from "./runtime/types.ts";

const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODES = new Set<ApprovalMode>(["ask", "edits", "auto", "full"]);
const OWN_ENGINE = /^(claude|codex|gemini|grok|openai)/i;

export interface ExecuteResult {
  text: string;
  evidence?: TurnEvidence;
}

export interface DispatchRequest {
  userId: string;
  runtimeDbPath: string;
  taskId: string;
  brief: string;
  doneWhen: string;
  capabilityId: string;
  level: ApprovalMode;
  location: "cloud" | "local";
  execute: (signal: AbortSignal) => Promise<ExecuteResult>;
}

export interface ExecutionView {
  runtimeAssignmentId: string;
  rootAssignmentId: string;
  location: "cloud" | "local";
  status: string;
  evidence: TurnEvidence | null;
  events: Array<{ kind: string; at: number; detail?: string }>;
}

interface Live {
  store: RuntimeStore;
  runtime: Runtime;
  jobs: Map<string, (signal: AbortSignal) => Promise<ExecuteResult>>;
}

const openRuntimes = new Map<string, Live>();

function modeOf(value: ApprovalMode): ApprovalMode {
  return MODES.has(value) ? value : "ask";
}

/** The level a child may run at. Never wider than `parent`. Custom does not travel. */
export function tightenHandoff(input: { parent: ApprovalMode; requested: ApprovalMode; driverKind?: string }): { level: ApprovalMode; source: string; refused?: boolean } {
  if (input.requested === "custom" || input.parent === "custom") return { level: "ask", source: "tightened", refused: true };
  if (input.driverKind && OWN_ENGINE.test(input.driverKind)) return { level: "ask", source: "tightened", refused: true };
  const parent = modeOf(input.parent);
  const requested = modeOf(input.requested);
  const decided = assignmentLevel({
    own: requested,
    chief: parent,
    origin: "person",
    chiefLineage: true,
    driverKind: input.driverKind,
  });
  if (!MODES.has(decided.level) || approvalModeWidens(parent, decided.level)) return { level: parent, source: "tightened" };
  return { level: decided.level, source: decided.source };
}

function runtimePath(runtimeDbPath: string, userId: string): string {
  if (!USER_ID.test(userId)) throw new Error("runtime path");
  const resolved = resolve(runtimeDbPath);
  if (basename(resolved) !== "runtime.db" || basename(dirname(resolved)) !== userId.toLowerCase()) throw new Error("runtime path");
  return resolved;
}

function liveRuntime(path: string): Live {
  const existing = openRuntimes.get(path);
  if (existing) return existing;
  const jobs = new Map<string, (signal: AbortSignal) => Promise<ExecuteResult>>();
  const runner: TurnRunner = {
    validate: () => undefined,
    canStart: (assignment) => jobs.has(assignment.id),
    run: (assignment, _input, signal) => {
      const job = jobs.get(assignment.id);
      if (!job) return Promise.resolve({ kind: "failed", outcome: "refused", text: "" });
      return job(signal).then((produced): RunResult => ({
        kind: "completed",
        text: produced.text,
        ...(produced.evidence ? { evidence: produced.evidence } : {}),
      })).catch((): RunResult => ({ kind: "failed", outcome: "provider_error", text: "" }));
    },
    park: () => undefined,
    report: () => undefined,
    changed: () => undefined,
    names: (assignment) => ({ requester: "core-agent", assignee: assignment.assignee.botId }),
  };
  const store = openRuntimeStore(path);
  const runtime = new Runtime(store, runner, { log: () => undefined });
  runtime.open();
  const live = { store, runtime, jobs };
  openRuntimes.set(path, live);
  return live;
}

function eventView(store: RuntimeStore, id: string): ExecutionView["events"] {
  return store.events(id).map((event) => {
    const detail = event.detail && event.detail.length <= 200 ? event.detail : undefined;
    return { kind: event.kind, at: event.at, ...(detail ? { detail } : {}) };
  });
}

function viewOf(store: RuntimeStore, id: string, rootId: string, location: "cloud" | "local"): ExecutionView | null {
  const row = store.get(id);
  if (!row) return null;
  return {
    runtimeAssignmentId: row.id,
    rootAssignmentId: rootId,
    location,
    status: row.status,
    evidence: row.evidence ?? null,
    events: eventView(store, row.id),
  };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A `bot:<id>` capability assigns the turn to that existing bot, in its own work thread. */
function assigneeOf(capabilityId: string): { botId: string; workThread: string } {
  const bot = /^bot:([A-Za-z0-9._:-]{1,80})$/.exec(capabilityId)?.[1];
  if (bot) return { botId: bot, workThread: `bot-${bot}-work` };
  return { botId: capabilityId, workThread: `${capabilityId}-work` };
}

/** Admit a child through the runtime, run that turn, and return the store's row. */
export async function dispatchAssignment(input: DispatchRequest): Promise<ExecutionView> {
  const path = runtimePath(input.runtimeDbPath, input.userId);
  const level: ApprovalMode = modeOf(input.level);
  const live = liveRuntime(path);
  const assignee = assigneeOf(input.capabilityId);
  const root = live.runtime.begin({
    origin: { kind: "person", source: "api", ref: input.taskId },
    requester: { kind: "person", threadId: input.taskId, chief: true },
    assignee: { botId: "core-agent", destination: { kind: "standing_thread", threadId: input.taskId } },
    brief: input.brief,
    level,
    reply: "poll",
  });
  const enqueued = live.runtime.enqueue({
    parentId: root.id,
    origin: { kind: "person", source: "api", ref: input.taskId },
    requester: { kind: "bot_turn", botId: "core-agent", threadId: input.taskId, chief: true },
    assignee: { botId: assignee.botId, destination: { kind: "work_thread", threadId: assignee.workThread } },
    brief: input.brief,
    doneWhen: input.doneWhen,
    mode: "work",
    reply: "resume",
    levels: { own: level, chief: level },
    rework: true,
  });
  if (!enqueued.ok) throw new Error("runtime refused");
  live.jobs.set(enqueued.assignment.id, input.execute);
  live.runtime.tick();
  await flush();
  const view = viewOf(live.store, enqueued.assignment.id, root.id, input.location);
  if (!view) throw new Error("runtime missing");
  return view;
}

/** Open the stored runtime and reconcile a restart. Does not tick, so a finished side effect is not run again. */
export function reconcileAssignment(runtimeDbPath: string, userId: string, assignmentId: string, location: "cloud" | "local"): ExecutionView | null {
  let path: string;
  try { path = runtimePath(runtimeDbPath, userId); } catch { return null; }
  const live = liveRuntime(path);
  const row = live.store.get(assignmentId);
  return row ? viewOf(live.store, assignmentId, row.rootId, location) : null;
}

function storedEvidence(value: TurnEvidence | null): TurnEvidence | null {
  if (!value) return null;
  const evidence: TurnEvidence = {};
  for (const key of ["toolCalls", "okToolCalls", "commands"] as const) {
    const number = value[key];
    if (typeof number === "number" && Number.isInteger(number) && number >= 0 && number <= 10000) evidence[key] = number;
  }
  if (Array.isArray(value.commandResults)) {
    const commandResults = value.commandResults.flatMap((item) => {
      if (!item || typeof item.command !== "string" || !item.command || item.command.length > 500 || item.command.includes("\0")) return [];
      const row: NonNullable<TurnEvidence["commandResults"]>[number] = { command: item.command };
      if (Number.isInteger(item.exitCode)) row.exitCode = item.exitCode;
      if (typeof item.stdout === "string") row.stdout = item.stdout.replaceAll("\0", "").slice(0, 4000);
      return row.exitCode === undefined && row.stdout === undefined ? [] : [row];
    }).slice(0, 20);
    if (commandResults.length) evidence.commandResults = commandResults;
  }
  if (Array.isArray(value.filesChanged)) {
    const files = value.filesChanged.filter((item) => typeof item === "string" && item.length > 0 && item.length <= 200 && !item.startsWith("/") && !item.includes("..") && !item.includes("\\") && !item.includes("\0"));
    if (files.length) evidence.filesChanged = files.slice(0, 20);
  }
  if (!evidence.toolCalls && !evidence.okToolCalls && !evidence.commands && !evidence.commandResults?.length && !evidence.filesChanged?.length) return null;
  return evidence;
}

export interface EvidenceReceiptInput {
  observationId: string;
  ownerUserId: string;
  desktopId: string;
  taskId: string;
  dispatchId: string;
  botId: string;
  threadId: string;
  criteriaSchemaVersion: string | null;
  criteriaRevision: number | null;
  contentDigest: string;
}

export class EvidenceReceiptMismatchError extends Error {
  readonly code = "EVIDENCE_IDENTITY_MISMATCH";
  readonly conflictKind = "identity_mismatch";
  constructor(message = "Evidence receipt identity or content mismatch") {
    super(message);
    this.name = "EvidenceReceiptMismatchError";
  }
}

function receiptMatches(existing: EvidenceReceipt, expected: EvidenceReceiptInput, assignmentId: string): boolean {
  return existing.ownerUserId === expected.ownerUserId
    && existing.desktopId === expected.desktopId
    && existing.taskId === expected.taskId
    && existing.dispatchId === expected.dispatchId
    && existing.runtimeAssignmentId === assignmentId
    && existing.botId === expected.botId
    && existing.threadId === expected.threadId
    && existing.criteriaSchemaVersion === expected.criteriaSchemaVersion
    && existing.criteriaRevision === expected.criteriaRevision
    && existing.contentDigest === expected.contentDigest;
}

/** Read-only lookup of a committed authoritative SQLite evidence receipt. */
export function readEvidenceReceipt(runtimeDbPath: string, userId: string, observationId: string): EvidenceReceipt | null {
  if (!observationId) return null;
  let path: string;
  try { path = runtimePath(runtimeDbPath, userId); } catch { return null; }
  const live = openRuntimes.get(path);
  if (live) return live.store.getEvidenceReceipt(observationId) ?? null;
  const store = openRuntimeStore(path);
  try {
    return store.getEvidenceReceipt(observationId) ?? null;
  } finally {
    store.close();
  }
}

/** Writes evidence and an optional authoritative receipt atomically in a single SQLite transaction. */
export function recordAssignmentEvidence(
  runtimeDbPath: string,
  userId: string,
  assignmentId: string,
  evidence: TurnEvidence | null,
  location: "cloud" | "local",
  receipt?: EvidenceReceiptInput,
): (ExecutionView & { receiptDuplicate?: boolean }) | null {
  let path: string;
  try { path = runtimePath(runtimeDbPath, userId); } catch { return null; }
  if (!USER_ID.test(assignmentId)) return null;
  const live = liveRuntime(path);
  const loc = location === "cloud" ? "cloud" : "local";
  return live.store.transaction(() => {
    if (receipt?.observationId) {
      const existing = live.store.getEvidenceReceipt(receipt.observationId);
      if (existing) {
        if (!receiptMatches(existing, receipt, assignmentId)) {
          throw new EvidenceReceiptMismatchError();
        }
        const parsed = JSON.parse(existing.resultJson) as ExecutionView;
        return { ...parsed, receiptDuplicate: true };
      }
    }
    const row = live.store.get(assignmentId);
    if (!row) return null;
    const clean = storedEvidence(evidence);
    if (clean && !clean.commandResults && row.evidence?.commandResults) clean.commandResults = row.evidence.commandResults;
    if (clean) row.evidence = clean;
    else delete row.evidence;
    const now = Date.now();
    live.store.update(row, { kind: "progress", at: now, detail: clean ? "evidence" : "no evidence" });
    const view = viewOf(live.store, assignmentId, row.rootId, loc);
    if (receipt?.observationId) {
      live.store.insertEvidenceReceipt({
        observationId: receipt.observationId,
        ownerUserId: receipt.ownerUserId,
        desktopId: receipt.desktopId,
        taskId: receipt.taskId,
        dispatchId: receipt.dispatchId,
        runtimeAssignmentId: assignmentId,
        botId: receipt.botId,
        threadId: receipt.threadId,
        criteriaSchemaVersion: receipt.criteriaSchemaVersion,
        criteriaRevision: receipt.criteriaRevision,
        contentDigest: receipt.contentDigest,
        resultJson: JSON.stringify(view),
        committedAt: now,
      });
    }
    return view;
  });
}

export function readAssignment(runtimeDbPath: string, userId: string, assignmentId: string, location: "cloud" | "local"): ExecutionView | null {
  let path: string;
  try { path = runtimePath(runtimeDbPath, userId); } catch { return null; }
  const live = openRuntimes.get(path);
  if (live) {
    const row = live.store.get(assignmentId);
    return row ? viewOf(live.store, assignmentId, row.rootId, location) : null;
  }
  const store = openRuntimeStore(path);
  try {
    const row = store.get(assignmentId);
    return row ? viewOf(store, assignmentId, row.rootId, location) : null;
  } finally {
    store.close();
  }
}

export function cancelAssignment(runtimeDbPath: string, userId: string, assignmentId: string, location: "cloud" | "local"): ExecutionView | null {
  let path: string;
  try { path = runtimePath(runtimeDbPath, userId); } catch { return null; }
  const live = liveRuntime(path);
  live.runtime.cancel(assignmentId, "Stopped by user");
  const row = live.store.get(assignmentId);
  return row ? viewOf(live.store, assignmentId, row.rootId, location) : null;
}

export function closeDispatchRuntimes(): void {
  for (const live of openRuntimes.values()) live.store.close();
  openRuntimes.clear();
}
