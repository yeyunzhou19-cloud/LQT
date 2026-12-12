import { randomUUID } from "node:crypto";
import type {
  Assignment,
  AssignmentPatch,
  AssignmentStatus,
  Checkpoint,
  Dependency,
  Effect,
  Execution,
  FinalizeExecutionInput,
  FinalizeExecutionResult,
  NewExecution,
  RuntimeEvent,
  RuntimeEventRecord,
  RuntimeStore,
  RuntimeStoreLocation,
} from "./types.js";
import { evidenceSchema, isAssignmentTerminal, isoNow } from "./types.js";
import { SqliteRuntimeStore } from "./sqlite-store.js";

export const RUNTIME_SCHEMA_VERSION = 1;

interface StoreRow {
  value: string;
}

/**
 * Storage boundary for execution state. The default desktop implementation is SQLite; memory is
 * deliberately limited to tests. Tool I/O and privileged effects never belong in this class.
 */
export class RuntimeStateStore implements RuntimeStore {
  readonly location: RuntimeStoreLocation;
  private readonly sqlite?: SqliteRuntimeStore;
  private readonly rows = new Map<string, Assignment>();
  private readonly dependencyRows = new Map<string, Dependency>();
  private readonly executionRows = new Map<string, Execution>();
  private readonly checkpointRows = new Map<string, Checkpoint>();
  private readonly effectRows = new Map<string, Effect>();
  private readonly events: RuntimeEventRecord[] = [];
  private sequence = 0;

  constructor(location: RuntimeStoreLocation = { kind: "memory" }) {
    this.location = location;
    if (location.kind === "sqlite") this.sqlite = new SqliteRuntimeStore(location.path);
  }

  open(): void { this.sqlite?.open(); }
  close(): void { this.sqlite?.close(); }
  ping(): void { this.sqlite?.ping(); }

  appendEvent(event: RuntimeEvent): RuntimeEventRecord {
    if (this.sqlite) return this.sqlite.appendEvent(event);
    const record = { seq: ++this.sequence, event };
    this.events.push(record);
    return record;
  }

  listEvents(afterSeq = 0): RuntimeEventRecord[] {
    return this.sqlite ? this.sqlite.listEvents(afterSeq) : this.events.filter((row) => row.seq > afterSeq);
  }

  getAssignment(id: string): Assignment | undefined {
    return this.sqlite ? this.sqlite.getAssignment(id) : this.rows.get(id);
  }

  listAssignments(): Assignment[] {
    return this.sqlite ? this.sqlite.listAssignments() : [...this.rows.values()];
  }

  compareAndSwapAssignment(id: string, expectedVersion: number, patch: AssignmentPatch): boolean {
    if (this.sqlite) return this.sqlite.compareAndSwapAssignment(id, expectedVersion, patch);
    const current = this.rows.get(id);
    if (!current || current.version !== expectedVersion) return false;
    const next = { ...current, ...patch, version: current.version + 1, updatedAt: patch.updatedAt ?? isoNow() };
    this.rows.set(id, next);
    this.appendEvent({ type: "assignment.status_changed", at: next.updatedAt, assignmentId: id, from: current.status, to: next.status, version: next.version });
    return true;
  }

  createDependency(dependency: Dependency): boolean {
    if (this.sqlite) return this.sqlite.createDependency(dependency);
    if (!this.rows.has(dependency.assignmentId) || !this.rows.has(dependency.dependsOnAssignmentId)) return false;
    if (this.dependencyRows.has(dependency.id)) return false;
    this.dependencyRows.set(dependency.id, dependency);
    return true;
  }

  listDependencies(): Dependency[] {
    return this.sqlite ? this.sqlite.listDependencies() : [...this.dependencyRows.values()];
  }

  getExecution(id: string): Execution | undefined {
    return this.sqlite ? this.sqlite.getExecution(id) : this.executionRows.get(id);
  }

  listExecutions(): Execution[] {
    return this.sqlite ? this.sqlite.listExecutions() : [...this.executionRows.values()];
  }

  createExecution(execution: NewExecution): Execution {
    if (this.sqlite) return this.sqlite.createExecution(execution);
    const key = execution.idempotencyKey ?? randomUUID();
    const existing = this.findExecutionByIdempotencyKey(key);
    if (existing) return existing;
    const at = isoNow();
    const row: Execution = {
      ...execution,
      id: randomUUID(),
      idempotencyKey: key,
      input: execution.input ?? {},
      status: "queued",
      approvalState: execution.approvalState ?? "not_required",
      createdAt: at,
      updatedAt: at,
    };
    this.executionRows.set(row.id, row);
    return row;
  }

  findExecutionByIdempotencyKey(key: string): Execution | undefined {
    if (this.sqlite) return this.sqlite.findExecutionByIdempotencyKey(key);
    return [...this.executionRows.values()].find((row) => row.idempotencyKey === key);
  }

  saveCheckpoint(checkpoint: Checkpoint): void {
    if (this.sqlite) { this.sqlite.saveCheckpoint(checkpoint); return; }
    this.checkpointRows.set(checkpoint.executionId, checkpoint);
    this.appendEvent({ type: "checkpoint.saved", at: checkpoint.updatedAt, executionId: checkpoint.executionId, seq: checkpoint.seq });
  }

  getCheckpoint(executionId: string): Checkpoint | undefined {
    return this.sqlite ? this.sqlite.getCheckpoint(executionId) : this.checkpointRows.get(executionId);
  }

  finalizeExecution(input: FinalizeExecutionInput): FinalizeExecutionResult {
    if (this.sqlite) return this.sqlite.finalizeExecution(input);
    const execution = this.executionRows.get(input.executionId);
    if (!execution) throw new Error(`Unknown execution: ${input.executionId}`);
    const effects = input.effects.map((effect) => ({ ...effect, id: effect.id ?? randomUUID(), createdAt: effect.createdAt ?? isoNow() })) as Effect[];
    const already = effects.find((effect) => this.effectRows.has(effect.key));
    if (already) return { replayed: true, execution, assignment: this.rows.get(execution.assignmentId), effects: [already], events: [] };
    const at = input.finishedAt ?? isoNow();
    const status = input.outcome;
    const nextExecution: Execution = { ...execution, status, output: input.output, error: input.error, finishedAt: at, updatedAt: at };
    this.executionRows.set(execution.id, nextExecution);
    const assignment = this.rows.get(execution.assignmentId);
    if (assignment) {
      const nextStatus: AssignmentStatus = status === "succeeded" ? "completed" : status === "cancelled" ? "cancelled" : "failed";
      this.rows.set(assignment.id, { ...assignment, status: nextStatus, version: assignment.version + 1, updatedAt: at });
    }
    for (const effect of effects) this.effectRows.set(effect.key, effect);
    if (input.checkpoint) this.checkpointRows.set(execution.id, { executionId: execution.id, seq: this.sequence + 1, state: input.checkpoint, updatedAt: at });
    const eventRecords = effects.map((effect) => this.appendEvent({ type: "effect.recorded", at, effect }));
    eventRecords.push(this.appendEvent({ type: "execution.completed", at, executionId: execution.id, assignmentId: execution.assignmentId, outcome: status, evidence: input.evidence }));
    return { replayed: false, execution: nextExecution, assignment: this.rows.get(execution.assignmentId), effects, events: eventRecords };
  }

  appendEffect(effect: Effect): boolean {
    if (this.sqlite) return this.sqlite.appendEffect(effect);
    if (this.effectRows.has(effect.key)) return false;
    this.effectRows.set(effect.key, effect);
    this.appendEvent({ type: "effect.recorded", at: effect.createdAt, effect });
    return true;
  }

  findEffect(key: string): Effect | undefined {
    return this.sqlite ? this.sqlite.findEffect(key) : this.effectRows.get(key);
  }

  listEffects(): Effect[] {
    return this.sqlite ? this.sqlite.listEffects() : [...this.effectRows.values()];
  }
}

export function createAssignment(input: {
  projectId: string;
  title: string;
  instructions: string;
  allowedTools?: string[];
  goalId?: string;
  parentId?: string;
  rootId?: string;
  metadata?: Record<string, unknown>;
}): Assignment {
  const at = isoNow();
  return {
    id: randomUUID(),
    projectId: input.projectId,
    goalId: input.goalId,
    parentId: input.parentId,
    rootId: input.rootId ?? input.parentId ?? "root",
    title: input.title,
    instructions: input.instructions,
    allowedTools: input.allowedTools ?? [],
    status: "pending",
    version: 1,
    attempt: 0,
    metadata: input.metadata ?? {},
    createdAt: at,
    updatedAt: at,
  };
}

export function executionEvidence(value: unknown) {
  return evidenceSchema.safeParse(value);
}

export function rowValue(row: StoreRow | undefined): unknown {
  return row ? JSON.parse(row.value) : undefined;
}

export function terminalAssignment(status: AssignmentStatus): boolean {
  return isAssignmentTerminal(status);
}
