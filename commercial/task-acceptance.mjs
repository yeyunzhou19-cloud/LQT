import { randomUUID } from "node:crypto";
import { cleanCommandResults, cleanRelativePaths, criteriaSnapshot, storedCriteria, usableObservations } from "./task-criteria.mjs";

/** Acceptance is recomputed from durable observations, never copied from a task status. */
export const ACCEPTANCE_OUTCOMES = [
  "no_criteria", "completed", "incomplete", "partially_completed", "needs_review", "criteria_changed",
];

const LIMIT = 500;
const text = (value, max = LIMIT) => String(value ?? "").replaceAll("\0", "").trim().slice(0, max);
const id = (value) => /^[A-Za-z0-9_-]{8,128}$/.test(String(value ?? "")) ? String(value) : null;

function filesFromObservations(observations) {
  return observations.flatMap((observation) => observation.files);
}

function fileView(file) {
  const basename = file.split("/").at(-1) || file;
  return { path: file, basename, present: true, verified: false };
}

function mergeFiles(...groups) {
  return [...new Set(groups.flat().map((file) => text(file, 500)).filter(Boolean))].slice(0, 100);
}

function judgeCriterion(item, evidence) {
  const type = text(item?.type, 40).toLowerCase();
  const expected = item?.expected && typeof item.expected === "object" && !Array.isArray(item.expected)
    ? item.expected : {};
  if (type === "file_output") {
    const paths = cleanRelativePaths(expected.paths ?? expected.path ?? []);
    if (!paths.length) return { status: "needs_review", reasons: ["file_output_requires_paths"], matched: [] };
    const missing = paths.filter((path) => !evidence.files.includes(path));
    return {
      status: missing.length ? "incomplete" : "completed",
      reasons: missing.length ? ["files_not_observed"] : ["files_observed"],
      expected: paths,
      matched: paths.filter((path) => evidence.files.includes(path)),
      missing,
    };
  }
  if (type === "command_execution") {
    const exitCode = Number.isInteger(expected.exitCode) ? expected.exitCode : 0;
    const stdout = text(expected.stdoutContains ?? expected.stdout ?? "", 1000);
    if (!stdout && !Number.isInteger(expected.exitCode)) {
      return { status: "needs_review", reasons: ["command_requires_success_signal"], matched: [] };
    }
    const matched = evidence.commands.filter((command) => command.exitCode === exitCode
      && (!stdout || String(command.stdout ?? "").includes(stdout)));
    return {
      status: matched.length ? "completed" : "incomplete",
      reasons: [matched.length ? "command_observed" : "matching_command_not_observed"],
      matched: matched.slice(0, 20),
      required: { exitCode, ...(stdout ? { stdoutContains: stdout } : {}) },
    };
  }
  if (type === "external_state") {
    const key = text(expected.key, 100);
    if (!key || !Object.hasOwn(expected, "value")) {
      return { status: "needs_review", reasons: ["external_state_requires_key_and_value"], matched: [] };
    }
    const matched = evidence.rereads.filter((reread) => reread.key === key && reread.value === expected.value);
    return {
      status: matched.length ? "completed" : "incomplete",
      reasons: [matched.length ? "state_reread_matched" : "state_reread_not_matched"],
      matched: matched.slice(0, 20),
      required: { key, value: expected.value },
    };
  }
  if (type === "human_confirmation") {
    const confirmed = evidence.confirmations.filter((item) => item.decision === "confirmed");
    return {
      status: confirmed.length ? "completed" : "incomplete",
      reasons: [confirmed.length ? "human_confirmed" : "human_confirmation_required"],
      matched: confirmed.slice(0, 20),
    };
  }
  return { status: "needs_review", reasons: ["unsupported_criterion_type"], matched: [] };
}

function itemView(item, judgement) {
  return {
    id: text(item?.id, 200),
    type: text(item?.type, 40),
    expected: item?.expected ?? {},
    required: item?.required !== false,
    status: judgement.status,
    reasons: judgement.reasons,
    ...(judgement.matched !== undefined ? { matched: judgement.matched } : {}),
    ...(judgement.missing ? { missing: judgement.missing } : {}),
  };
}

/** Pure acceptance calculation. It does not alter the task's existing lifecycle status. */
export function calculateTaskAcceptance(task, dispatches = [], options = {}) {
  const current = criteriaSnapshot(task);
  const hasCriteria = Boolean(storedCriteria(task?.criteria));
  const requestedRevision = Number.isInteger(options.revision) ? options.revision : undefined;
  if (requestedRevision !== undefined && (!current || requestedRevision !== current.revision)) {
    return {
      taskId: id(task?.id) ?? "unknown-task",
      outcome: "criteria_changed",
      calculatedAt: new Date().toISOString(),
      criteriaRevision: current?.revision ?? null,
      requestedRevision,
      criteria: [],
      evidence: { used: 0, dispatches: [], observations: [] },
      reasons: ["acceptance_criteria_revision_mismatch"],
    };
  }
  if (!current || !hasCriteria) {
    return {
      taskId: id(task?.id) ?? "unknown-task",
      outcome: "no_criteria",
      calculatedAt: new Date().toISOString(),
      criteriaRevision: current?.revision ?? null,
      criteria: [],
      evidence: { used: 0, dispatches: [], observations: [] },
      reasons: ["no_structured_acceptance_criteria"],
    };
  }
  const aligned = dispatches.filter((dispatch) => {
    const snapshot = criteriaSnapshot(dispatch);
    return snapshot && snapshot.revision === current.revision && snapshot.hash === current.hash;
  });
  const body = options.evidence && typeof options.evidence === "object" ? options.evidence : {};
  const observations = aligned.flatMap((dispatch) => usableObservations(dispatch, current));
  const commandResults = aligned.flatMap((dispatch) => cleanCommandResults(dispatch.evidence?.commandResults));
  const evidence = {
    files: mergeFiles(filesFromObservations(observations), body.files),
    commands: commandResults.concat(Array.isArray(body.commands) ? body.commands : []),
    rereads: Array.isArray(body.rereads) ? body.rereads : [],
    confirmations: Array.isArray(body.confirmations) ? body.confirmations : [],
  };
  const items = current.criteria.map((item) => itemView(item, judgeCriterion(item, evidence)));
  const required = items.filter((item) => item.required);
  const completed = required.filter((item) => item.status === "completed").length;
  const review = items.some((item) => item.status === "needs_review");
  const outcome = review ? "needs_review"
    : completed === required.length ? "completed"
      : completed || items.some((item) => item.status === "completed") ? "partially_completed" : "incomplete";
  const used = observations.length + commandResults.length;
  return {
    taskId: id(task?.id) ?? "unknown-task",
    outcome,
    calculatedAt: new Date().toISOString(),
    criteriaRevision: current.revision,
    criteria: items,
    evidence: {
      used,
      dispatches: aligned.map((dispatch) => id(dispatch.id)).filter(Boolean),
      observations: observations.map((observation) => observation.id),
    },
    reasons: [outcome === "completed" ? "all_required_criteria_satisfied" : "acceptance_requires_more_evidence"],
  };
}

export function taskAcceptance(tables, task, options = {}) {
  if (!task || !id(task.id)) throw new Error("An existing task is required.");
  const dispatches = [...(tables.coreDispatches?.values?.() ?? [])]
    .filter((dispatch) => dispatch.taskId === task.id)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  return calculateTaskAcceptance(task, dispatches, options);
}

/**
 * Additive evidence write; it never changes task.status or invokes the existing completion hooks.
 * Desktop observations are sanitized by task-criteria before being stored on a dispatch.
 */
export function recordTaskEvidence(tables, input = {}) {
  const taskId = id(input.taskId);
  const dispatchId = id(input.dispatchId);
  if (!taskId || !dispatchId || !tables.coreTasks?.has(taskId) || !tables.coreDispatches?.has(dispatchId)) {
    throw new Error("A valid task and dispatch are required.");
  }
  const dispatch = tables.coreDispatches.get(dispatchId);
  if (dispatch.taskId !== taskId) throw new Error("Dispatch does not belong to this task.");
  const observation = input.observation && typeof input.observation === "object" ? input.observation : {};
  const record = {
    id: randomUUID(),
    taskId,
    dispatchId,
    observedAt: new Date().toISOString(),
    observer: text(input.observer ?? "desktop", 40),
    files: cleanRelativePaths(observation.files),
    app: text(observation.app, 120),
    title: text(observation.title, 500),
    source: "runtime_observation",
  };
  if (!tables.coreEvidence) tables.coreEvidence = new Map();
  tables.coreEvidence.set(record.id, record);
  return record;
}
