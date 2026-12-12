import { z } from "zod";

export const RUNTIME_SCHEMA_VERSION = 1;

/** An append-only occurrence in the event stream; consumers track `seq` for idempotent processing. */
export interface RuntimeEventRecord {
  seq: number;
  event: RuntimeEvent;
}

export interface RuntimeStore {
  readonly location: RuntimeStoreLocation;
  /** Creates the file, parent directory, schema, and indices when they do not exist. */
  open(): void;
  close(): void;
  ping(): void;
  appendEvent(event: RuntimeEvent): RuntimeEventRecord;
  listEvents(afterSeq?: number): RuntimeEventRecord[];
  getAssignment(id: string): Assignment | undefined;
  listAssignments(): Assignment[];
  /** Compare-and-swap on `expectedVersion`; returns false without writing when it does not match. */
  compareAndSwapAssignment(id: string, expectedVersion: number, patch: AssignmentPatch): boolean;
  /** Creates a dependency only when its dependent assignment exists. */
  createDependency(dependency: Dependency): boolean;
  listDependencies(): Dependency[];
  getExecution(id: string): Execution | undefined;
  listExecutions(): Execution[];
  /** Allocates an execution id and an idempotency key inside one transaction. */
  createExecution(execution: NewExecution): Execution;
  findExecutionByIdempotencyKey(key: string): Execution | undefined;
  saveCheckpoint(checkpoint: Checkpoint): void;
  getCheckpoint(executionId: string): Checkpoint | undefined;
  /**
   * Commits effects, execution/assignment projection updates, checkpoint, and append events atomically.
   * An existing effect key makes this a no-op replay: no second ledger row, projection change, or event.
   * The caller must not run the real side effect before this commit succeeds.
   */
  finalizeExecution(input: FinalizeExecutionInput): FinalizeExecutionResult;
  appendEffect(effect: Effect): boolean;
  findEffect(key: string): Effect | undefined;
  listEffects(): Effect[];
}

export type RuntimeStoreLocation = { kind: "memory" } | { kind: "sqlite"; path: string };

export type AssignmentStatus =
  | "pending"
  | "ready"
  | "leased"
  | "running"
  | "blocked"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "cancelled";

export type ExecutionStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";

export type EffectKind =
  | "tool.call"
  | "file.write"
  | "git.commit"
  | "browser.action"
  | "notification.send"
  | "other";

export type ApprovalState = "not_required" | "pending" | "approved" | "rejected";

export interface Assignment {
  id: string;
  projectId: string;
  goalId?: string;
  parentId?: string;
  rootId: string;
  title: string;
  instructions: string;
  allowedTools: string[];
  status: AssignmentStatus;
  version: number;
  attempt: number;
  workerId?: string;
  leaseExpiresAt?: string;
  createdAt: string;
  updatedAt: string;
  metadata: Record<string, unknown>;
}

export interface AssignmentPatch {
  status?: AssignmentStatus;
  attempt?: number;
  workerId?: string;
  leaseExpiresAt?: string;
  metadata?: Record<string, unknown>;
  updatedAt?: string;
}

export interface NewAssignment {
  projectId: string;
  title: string;
  instructions: string;
  allowedTools?: string[];
  goalId?: string;
  parentId?: string;
  rootId?: string;
  metadata?: Record<string, unknown>;
}

export interface Dependency {
  id: string;
  assignmentId: string;
  dependsOnAssignmentId: string;
  kind: "finish_to_start" | "data";
  createdAt: string;
}

export interface Execution {
  id: string;
  assignmentId: string;
  assignmentVersion: number;
  idempotencyKey: string;
  status: ExecutionStatus;
  attempt: number;
  workerId?: string;
  input: Record<string, unknown>;
  output?: Record<string, unknown>;
  error?: { code: string; message: string; retryable: boolean };
  approvalState: ApprovalState;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface NewExecution {
  assignmentId: string;
  assignmentVersion: number;
  idempotencyKey?: string;
  attempt: number;
  workerId?: string;
  input?: Record<string, unknown>;
  approvalState?: ApprovalState;
}

export interface FinalizeExecutionInput {
  executionId: string;
  outcome: "succeeded" | "failed" | "cancelled";
  output?: Record<string, unknown>;
  error?: { code: string; message: string; retryable: boolean };
  evidence?: TurnEvidence;
  /** A durable checkpoint record written in the same transaction as the effects. */
  checkpoint?: Record<string, unknown>;
  effects: Array<Omit<Effect, "id" | "createdAt"> & { id?: string; createdAt?: string }>;
  finishedAt?: string;
}

export interface FinalizeExecutionResult {
  replayed: boolean;
  execution?: Execution;
  assignment?: Assignment;
  effects: Effect[];
  events: RuntimeEventRecord[];
}

export interface Effect {
  id: string;
  executionId: string;
  assignmentId: string;
  key: string;
  kind: EffectKind;
  requestDigest: string;
  status: "recorded" | "completed" | "failed";
  resultDigest?: string;
  evidence: Record<string, unknown>;
  createdAt: string;
}

export interface Checkpoint {
  executionId: string;
  seq: number;
  state: Record<string, unknown>;
  updatedAt: string;
}

/** A resume record with a stable idempotency key and a compact list of already-finalized steps. */
export interface RunResumeRecord {
  /** Stable caller identity for this logical run. Reusing it must not repeat a finalized step. */
  runId: string;
  assignmentId: string;
  /** Persisted before the first tool call; updated after every finalized step. */
  cursor: { nextIndex: number; status: "running" | "completed" | "failed" };
  steps: Array<{
    index: number;
    toolName: string;
    /** Unique within one run; a repeated call returns the recorded effect/result. */
    idempotencyKey: string;
    requestDigest: string;
    status: "pending" | "finalized";
    effectId?: string;
    result?: unknown;
  }>;
  createdAt: string;
  updatedAt: string;
}

export interface ResumePlan {
  runId: string;
  assignmentId: string;
  pendingSteps: Array<{ index: number; toolName: string; idempotencyKey: string }>;
  finalizedEffects: Effect[];
  execution?: Execution;
}

export interface RuntimeActor {
  workerId: string;
  runId?: string;
  metadata?: Record<string, unknown>;
}

export interface RuntimeInspection {
  assignment: Assignment;
  executions: Execution[];
  effects: Effect[];
  dependencies: Dependency[];
  children: Assignment[];
  latestCheckpoint?: Checkpoint;
  lastEventSeq: number;
}

export type RuntimeEvent =
  | { type: "assignment.created"; eventId?: string; at: string; actor?: RuntimeActor; assignment: Assignment }
  | { type: "assignment.status_changed"; eventId?: string; at: string; actor?: RuntimeActor; assignmentId: string; from: AssignmentStatus; to: AssignmentStatus; version: number }
  | { type: "execution.started"; eventId?: string; at: string; actor?: RuntimeActor; execution: Execution }
  | { type: "execution.completed"; eventId?: string; at: string; actor?: RuntimeActor; executionId: string; assignmentId: string; outcome: ExecutionStatus; evidence?: TurnEvidence }
  | { type: "effect.recorded"; eventId?: string; at: string; actor?: RuntimeActor; effect: Effect }
  | { type: "approval.requested"; eventId?: string; at: string; actor?: RuntimeActor; executionId: string; assignmentId: string; reason: string }
  | { type: "approval.decided"; eventId?: string; at: string; actor?: RuntimeActor; executionId: string; assignmentId: string; decision: "approved" | "rejected"; by: string }
  | { type: "checkpoint.saved"; eventId?: string; at: string; actor?: RuntimeActor; executionId: string; seq: number }
  | { type: "run.compensated"; eventId?: string; at: string; actor?: RuntimeActor; assignmentId: string; executionId?: string; reason: string; compensations: Array<{ effectId: string; action: string; status: "completed" | "failed" | "skipped" }> };

/** Tool-generated facts only; no assistant-authored "done" claim is accepted as evidence. */
export interface TurnEvidence {
  turnId: string;
  toolCalls: Array<{
    callId: string;
    toolName: string;
    argsDigest: string;
    resultDigest: string;
    ok: boolean;
    startedAt: string;
    finishedAt: string;
  }>;
  approvals: Array<{ approvalId: string; decision: "approved" | "rejected"; by: string; at: string }>;
  artifacts: Array<{ path: string; sha256?: string; kind: string }>;
  commands: Array<{ command: string; exitCode?: number; stdoutDigest?: string }>;
  /** Runtime-observed command results used by structured task acceptance. */
  commandResults?: Array<{
    command: string;
    exitCode?: number;
    stdout?: string;
  }>;
  observedAt: string;
}

export const isoNow = () => new Date().toISOString();

export const evidenceSchema = z.object({
  turnId: z.string().min(1),
  toolCalls: z.array(z.object({
    callId: z.string().min(1),
    toolName: z.string().min(1),
    argsDigest: z.string().min(1),
    resultDigest: z.string().min(1),
    ok: z.boolean(),
    startedAt: z.string().min(1),
    finishedAt: z.string().min(1),
  })),
  approvals: z.array(z.object({
    approvalId: z.string().min(1),
    decision: z.enum(["approved", "rejected"]),
    by: z.string().min(1),
    at: z.string().min(1),
  })),
  artifacts: z.array(z.object({ path: z.string().min(1), sha256: z.string().optional(), kind: z.string().min(1) })),
  commands: z.array(z.object({ command: z.string().min(1), exitCode: z.number().int().optional(), stdoutDigest: z.string().optional() })),
  commandResults: z.array(z.object({
    command: z.string().min(1).max(500),
    exitCode: z.number().int().optional(),
    stdout: z.string().max(4000).optional(),
  })).max(20).optional(),
  observedAt: z.string().min(1),
});

export function isAssignmentTerminal(status: AssignmentStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

export function isExecutionTerminal(status: ExecutionStatus): boolean {
  return status === "succeeded" || status === "failed" || status === "cancelled";
}
