/**
 * Core Agent → desktop tool bridge.
 *
 * The commercial Core Agent is a cloud MJS service (commercial/server.mjs).
 * It must not import the desktop bundle, and it does not hold the tool host
 * (Electron only). Dispatch crosses process boundaries by IPC:
 *
 *   orchestration.mjs  → POST /api/core-agent/dispatch/:accountId → here
 *     → loadBundledRuntime().runtime  → createExecution/runWorkerLoop
 *     → local ToolHost (or desktopBridge) → results
 *     → turn digest + evidence  →  orchestration reportEvidence
 *
 * Everything the agent receives is a digest — no file content, no secrets, no
 * tool payload. The ToolHost itself lives in this process and is constructed by
 * the caller (server.ts wires the real Electron host via desktopBridge).
 */
import { createHash } from "node:crypto";
import type { ToolHost } from "./tools/types.js";
import type { Runtime } from "./runtime/index.js";
import type { TurnEvidence } from "./runtime/types.js";

export interface CoreDispatchRequest {
  dispatchId: string;
  taskId: string;
  accountId: string;
  projectId: string;
  title: string;
  instructions: string;
  criteriaSnapshot?: unknown;
  allowedTools: string[];
}

export interface CoreDispatchResult {
  dispatchId: string;
  ok: boolean;
  summary: string;
  /** Digest-only evidence; persisted on the commercial dispatch row. */
  evidence: Record<string, unknown>;
  /** Raw (non-digest) counts for orchestration's publicEvidence. */
  counts: { toolCalls: number; okToolCalls: number; commands: number; filesChanged: string[] };
  error?: string;
  runtimeAssignmentId?: string;
  runtimeStatus?: string;
  /** Non-blocking observation for the desktop socket; empty until a host reports. */
  observation?: { app: string; title: string; files?: string[]; commands?: Array<{ command: string; exitCode?: number; stdout?: string }> };
}

const digest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex");

/** Sanitize a raw TurnEvidence into digest-only form for the agent and the dispatch row. */
export function digestEvidence(raw: TurnEvidence): Record<string, unknown> {
  return {
    turnId: raw.turnId,
    observedAt: raw.observedAt,
    toolCalls: raw.toolCalls.map((c) => ({
      toolName: c.toolName,
      argsDigest: c.argsDigest,
      resultDigest: c.resultDigest,
      ok: c.ok,
      startedAt: c.startedAt,
      finishedAt: c.finishedAt,
    })),
    artifacts: raw.artifacts.map((a) => ({ path: a.path, kind: a.kind, sha256: a.sha256 })),
    commands: raw.commands.map((c) => ({ command: c.command, exitCode: c.exitCode, stdoutDigest: c.stdoutDigest })),
    approvals: raw.approvals.map((a) => ({ approvalId: a.approvalId, decision: a.decision, by: a.by, at: a.at })),
  };
}

export class CoreDispatchBridge {
  constructor(
    private readonly runtime: Runtime,
    private readonly host: ToolHost,
    private readonly actor = { workerId: "core-dispatch" },
  ) {}

  /**
   * Persist the assignment before any tool runs, hand it to the real worker loop, then
   * append an execution.completed event carrying evidence. Effects stay in the Runtime
   * event ledger; the agent only ever sees digests.
   */
  async dispatch(req: CoreDispatchRequest): Promise<CoreDispatchResult> {
    const startedAt = new Date().toISOString();
    const evidence: TurnEvidence = {
      turnId: req.dispatchId,
      toolCalls: [],
      approvals: [],
      artifacts: [],
      commands: [],
      observedAt: startedAt,
    };
    const counts = { toolCalls: 0, okToolCalls: 0, commands: 0, filesChanged: [] as string[] };
    try {
      const assignment = await this.runtime.createAssignment({
        projectId: req.projectId,
        title: req.title,
        instructions: req.instructions,
        allowedTools: req.allowedTools,
        metadata: { dispatchId: req.dispatchId, taskId: req.taskId, accountId: req.accountId, source: "core-agent", ...(req.criteriaSnapshot ? { criteriaSnapshot: req.criteriaSnapshot } : {}) },
      });
      const executed = await this.runtime.executeAssignment(assignment, this.host, this.actor);
      // ToolHost evidence is authoritative; a claim in instructions never creates evidence.
      const hostEvidence = (this.host as unknown as { lastEvidence?: TurnEvidence }).lastEvidence;
      const finalEvidence = hostEvidence ?? executed.evidence ?? evidence;
      for (const c of finalEvidence.toolCalls) {
        counts.toolCalls += 1;
        if (c.ok) counts.okToolCalls += 1;
      }
      counts.commands = finalEvidence.commands.length;
      for (const a of finalEvidence.artifacts) {
        if (a.kind === "file" && counts.filesChanged.length < 100) counts.filesChanged.push(a.path);
      }
      const observation = (this.host as unknown as { lastObservation?: CoreDispatchResult["observation"] }).lastObservation;
      return {
        dispatchId: req.dispatchId,
        ok: executed.ok,
        summary: executed.summary,
        evidence: digestEvidence(finalEvidence),
        counts,
        error: executed.error,
        runtimeAssignmentId: assignment.id,
        runtimeStatus: this.runtime.store.getAssignment(assignment.id)?.status,
        observation,
      };
    } catch (error) {
      return {
        dispatchId: req.dispatchId,
        ok: false,
        summary: "dispatch failed",
        evidence: digestEvidence({ ...evidence, observedAt: new Date().toISOString() }),
        counts,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** Report-only observation from the desktop: this path never runs a tool or tool loop. */
  async reportEvidence(req: CoreDispatchRequest & { evidence?: Record<string, unknown> }): Promise<CoreDispatchResult> {
    const at = new Date().toISOString();
    return {
      dispatchId: req.dispatchId,
      ok: true,
      summary: "desktop evidence recorded; no tool was executed",
      evidence: { turnId: req.dispatchId, observedAt: at, source: "desktop.report", ...req.evidence },
      counts: { toolCalls: 0, okToolCalls: 0, commands: 0, filesChanged: [] },
      runtimeStatus: "observed",
    };
  }
}

/** Feed a completed Runtime execution's evidence back into a dispatch row. */
export function recordAssignmentEvidence(
  store: { listEvents(afterSeq?: number): Array<{ event: unknown }> },
  assignmentId: string,
): { evidence?: Record<string, unknown>; counts?: { toolCalls: number; okToolCalls: number; commands: number; filesChanged: string[] } } {
  const events = store.listEvents();
  const completed = events.find((row) => {
    const event = row.event as { type?: string; assignmentId?: string };
    return event.type === "execution.completed" && event.assignmentId === assignmentId;
  });
  if (!completed) return {};
  const raw = (completed.event as { evidence?: TurnEvidence }).evidence;
  if (!raw) return {};
  const counts = { toolCalls: raw.toolCalls.length, okToolCalls: raw.toolCalls.filter((c) => c.ok).length, commands: raw.commands.length, filesChanged: raw.artifacts.filter((a) => a.kind === "file").map((a) => a.path).slice(0, 100) };
  return { evidence: digestEvidence(raw), counts };
}

/** A desktop-only observation can update evidence without invoking a ToolHost. */
export function storedEvidence(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const evidence: Record<string, unknown> = {};
  for (const key of ["toolCalls", "okToolCalls", "commands"]) {
    const count = (value as Record<string, unknown>)[key];
    if (typeof count === "number" && Number.isFinite(count)) {
      evidence[key] = Math.max(0, Math.min(100000, Math.trunc(count)));
    }
  }
  const files = (value as Record<string, unknown>).filesChanged;
  if (Array.isArray(files)) {
    evidence.filesChanged = files.filter((file): file is string => typeof file === "string" && file.length > 0 && file.length < 1000 && !file.includes("\0")).slice(0, 100);
  }
  if (Array.isArray(value.commandResults)) {
    const commandResults = value.commandResults.flatMap((item) => {
      if (
        !item
        || typeof item.command !== "string"
        || !item.command
        || item.command.length > 500
        || item.command.includes("\0")
      ) return [];
      const row: NonNullable<TurnEvidence["commandResults"]>[number] = {
        command: item.command,
      };
      if (Number.isInteger(item.exitCode)) row.exitCode = item.exitCode;
      if (typeof item.stdout === "string") {
        row.stdout = item.stdout.replaceAll("\0", "").slice(0, 4000);
      }
      return row.exitCode === undefined && row.stdout === undefined ? [] : [row];
    }).slice(0, 20);
    if (commandResults.length) evidence.commandResults = commandResults;
  }
  return Object.keys(evidence).length || evidence.filesChanged ? evidence : {};
}
