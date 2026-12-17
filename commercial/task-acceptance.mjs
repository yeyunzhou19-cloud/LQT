/** Read-only acceptance for versioned task criteria.
 * `outcome` is a calculation. It is not `task.status`, `verified`, or `performed`.
 * A desktop observation is used only when its revision is the dispatch snapshot's
 * revision and that snapshot is still the criteria being judged.
 * File, command, and external checks need content, a command result, or a re-read.
 * A path, a tool `ok`, or a call count is not that evidence. These functions do not
 * read or write an external system. Human confirmation passes only from a user
 * record for that criterion id. `config.passed` and any other self-reported pass flag are ignored.
 * The calculation is completed only when every required criterion is passed and no criterion failed.
 * `doneWhen` is not read. */

import { cleanCommandResults, serverObservations, storedCriteria } from "./task-criteria.mjs";

const IGNORED = new Set([
  "passed", "accepted", "ok", "verified", "status", "result",
  "complete", "completed", "criterionId", "source", "doneWhen",
]);

function plainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function canonical(value) {
  if (value === undefined) return "undefined";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (plainObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function ruleConfig(config) {
  if (!plainObject(config)) return {};
  const copy = {};
  for (const key of Object.keys(config)) {
    if (IGNORED.has(key)) continue;
    copy[key] = config[key];
  }
  return copy;
}

function fileChecks(config) {
  const checks = [];
  if (typeof config.contains === "string" && config.contains) checks.push((text) => text.includes(config.contains));
  if (typeof config.equals === "string") checks.push((text) => text === config.equals);
  if (config.format === "json") {
    checks.push((text) => {
      try {
        JSON.parse(text);
        return true;
      } catch {
        return false;
      }
    });
  }
  if (plainObject(config.structure)) {
    const expected = config.structure;
    checks.push((text) => {
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        return false;
      }
      if (!plainObject(parsed)) return false;
      return Object.keys(expected).every((key) => canonical(parsed[key]) === canonical(expected[key]));
    });
  }
  return checks;
}

/** Content, format, or structure. A path without file text stays inconclusive. */
export function validateFileOutput(criterion, evidence) {
  const config = ruleConfig(criterion?.config);
  const checks = fileChecks(config);
  const path = typeof config.path === "string" ? config.path : "";
  if (!path || !checks.length) return { result: "inconclusive", reason: "no_rule" };
  const files = Array.isArray(evidence?.files) ? evidence.files : [];
  const file = files.find((item) => item && typeof item === "object" && item.path === path);
  if (!file || typeof file.text !== "string") return { result: "inconclusive", reason: "no_content" };
  const matched = checks.every((check) => check(file.text));
  return matched ? { result: "passed", reason: "content" } : { result: "failed", reason: "content" };
}

function commandChecks(config) {
  const checks = [];
  if (Number.isInteger(config.exitCode)) {
    checks.push((row) => (Number.isInteger(row.exitCode) ? row.exitCode === config.exitCode : null));
  }
  if (typeof config.stdoutContains === "string" && config.stdoutContains) {
    checks.push((row) => (typeof row.stdout === "string" ? row.stdout.includes(config.stdoutContains) : null));
  }
  if (typeof config.stdoutEquals === "string") {
    checks.push((row) => (typeof row.stdout === "string" ? row.stdout === config.stdoutEquals : null));
  }
  return checks;
}

function judge(checks, row) {
  let missing = false;
  for (const check of checks) {
    const answer = check(row);
    if (answer === false) return "failed";
    if (answer !== true) missing = true;
  }
  return missing || !checks.length ? "inconclusive" : "passed";
}

/** A command result. Tool `ok` and call counts are not a result. */
export function validateCommandExecution(criterion, evidence) {
  const config = ruleConfig(criterion?.config);
  const command = typeof config.command === "string" && config.command
    ? config.command
    : typeof config.cmd === "string" && config.cmd ? config.cmd : "";
  const checks = commandChecks(config);
  if (!command || !checks.length) return { result: "inconclusive", reason: "no_rule" };
  const rows = Array.isArray(evidence?.commands) ? evidence.commands : [];
  const found = rows.filter((item) => item && typeof item === "object" && item.command === command);
  if (!found.length) return { result: "inconclusive", reason: "no_result" };
  const verdict = judge(checks, found[found.length - 1]);
  if (verdict === "inconclusive") return { result: "inconclusive", reason: "no_result" };
  return { result: verdict, reason: "result" };
}

function isReread(item, target) {
  if (!plainObject(item) || item.read !== true || item.write === true) return false;
  if (typeof item.method === "string" && item.method.toUpperCase() !== "GET") return false;
  if (item.target !== target || !Object.hasOwn(item, "state")) return false;
  return true;
}

function externalChecks(config) {
  const checks = [];
  if (Object.hasOwn(config, "expect")) checks.push((row) => canonical(row.state) === canonical(config.expect));
  if (typeof config.contains === "string" && config.contains) {
    checks.push((row) => typeof row.state === "string" && row.state.includes(config.contains));
  }
  return checks;
}

/** A re-read of final state. This does not contact the target. */
export function validateExternalState(criterion, evidence) {
  const config = ruleConfig(criterion?.config);
  const target = typeof config.target === "string" && config.target ? config.target : "";
  const checks = externalChecks(config);
  if (!target || !checks.length) return { result: "inconclusive", reason: "no_rule" };
  const rows = Array.isArray(evidence?.rereads) ? evidence.rereads : [];
  const found = rows.filter((item) => isReread(item, target));
  if (!found.length) return { result: "inconclusive", reason: "no_reread" };
  const matched = checks.every((check) => check(found[found.length - 1]));
  return matched ? { result: "passed", reason: "state" } : { result: "failed", reason: "state" };
}

/** A user record for this criterion id. Task completion is not that record. */
export function validateHumanConfirmation(criterion, evidence) {
  const id = typeof criterion?.id === "string" ? criterion.id : "";
  const rows = Array.isArray(evidence?.confirmations) ? evidence.confirmations : [];
  const own = rows.filter((item) => plainObject(item) && item.criterionId === id && item.by === "user");
  if (own.some((item) => item.confirmed === false)) return { result: "failed", reason: "confirmation" };
  if (own.some((item) => item.confirmed === true)) return { result: "passed", reason: "confirmation" };
  return { result: "inconclusive", reason: "no_confirmation" };
}

function judgeCriterion(criterion, evidence) {
  if (criterion.type === "file_output") return validateFileOutput(criterion, evidence);
  if (criterion.type === "command_execution") return validateCommandExecution(criterion, evidence);
  if (criterion.type === "external_state") return validateExternalState(criterion, evidence);
  if (criterion.type === "human_confirmation") return validateHumanConfirmation(criterion, evidence);
  return { result: "inconclusive", reason: "no_rule" };
}

function outcomeOf(items) {
  const required = items.filter((item) => item.required === true);
  const everyRequiredPassed = required.length > 0 && required.every((item) => item.result === "passed");
  const anyFailed = items.some((item) => item.result === "failed");
  if (everyRequiredPassed && !anyFailed) return "completed";
  const someRequiredPassed = required.some((item) => item.result === "passed");
  const openHuman = items.some((item) => item.type === "human_confirmation" && item.result !== "passed");
  if (!anyFailed && someRequiredPassed && openHuman) return "needs_review";
  if (!anyFailed && someRequiredPassed) return "partially_completed";
  if (!anyFailed && required.some((item) => item.type === "human_confirmation")) return "needs_review";
  return "incomplete";
}

function sameCriteria(left, right) {
  return left.schemaVersion === right.schemaVersion
    && left.revision === right.revision
    && JSON.stringify(left.criteria) === JSON.stringify(right.criteria);
}

function versionOf(criteria) {
  return criteria ? { schemaVersion: criteria.schemaVersion, revision: criteria.revision } : null;
}

function noCriteria(criteria) {
  return {
    computed: true,
    outcome: "no_criteria",
    criteria: versionOf(criteria),
    evidence: { schemaVersion: null, revision: null, matched: false, used: 0 },
    items: [],
  };
}

function itemView(item, judged) {
  return {
    id: item.id,
    type: item.type,
    required: item.required,
    result: judged.result,
    reason: judged.reason,
  };
}

function filesFromObservations(observations) {
  const map = new Map();
  for (const item of observations) {
    for (const entry of item.fileContents || []) {
      if (!entry || typeof entry !== "object" || entry.truncated === true || entry.redacted === true) continue;
      if (typeof entry.path !== "string" || typeof entry.text !== "string") continue;
      map.set(entry.path, { path: entry.path, text: entry.text });
    }
    for (const path of item.filesChanged || []) {
      if (typeof path !== "string" || map.has(path)) continue;
      map.set(path, { path });
    }
  }
  return [...map.values()];
}

function mergeFiles(observed, supplied) {
  const map = new Map(observed.map((file) => [file.path, typeof file.text === "string" ? { path: file.path, text: file.text } : { path: file.path }]));
  if (!Array.isArray(supplied)) return [...map.values()];
  for (const file of supplied) {
    if (!plainObject(file) || typeof file.path !== "string" || !file.path) continue;
    const row = { path: file.path };
    if (typeof file.text === "string") row.text = file.text;
    map.set(file.path, row);
  }
  return [...map.values()];
}

function dispatchId(dispatch) {
  return typeof dispatch?.id === "string" ? dispatch.id.toLowerCase() : "";
}

function usableObservations(dispatch, criteria) {
  const id = dispatchId(dispatch);
  if (!id) return [];
  const expectedTaskId = typeof dispatch?.taskId === "string" ? dispatch.taskId.toLowerCase() : "";
  const expectedAssignmentId = typeof dispatch?.runtimeAssignmentId === "string" ? dispatch.runtimeAssignmentId.toLowerCase() : "";
  const used = [];
  for (const item of serverObservations(dispatch.evidence?.observations)) {
    if (item.source !== "desktop" || item.dispatchId !== id) continue;
    if (item.taskId && expectedTaskId && item.taskId !== expectedTaskId) continue;
    if (expectedAssignmentId && item.runtimeAssignmentId !== expectedAssignmentId) continue;
    if (item.criteriaRevision !== criteria.revision || item.criteriaSchemaVersion !== criteria.schemaVersion) continue;
    used.push(item);
  }
  return used;
}

/** Calculated acceptance. Dispatch counts, model text, and `doneWhen` are not evidence. */
export function evaluateAcceptance(input) {
  const body = plainObject(input) ? input : {};
  const current = storedCriteria(body.criteria);
  if (!current || current.criteria.length === 0) return noCriteria(current);
  const dispatches = Array.isArray(body.dispatches) ? body.dispatches : [];
  const aligned = [];
  let refused = null;
  for (const dispatch of dispatches) {
    if (dispatch?.retainUntil) continue;
    const snapshot = storedCriteria(dispatch?.criteriaSnapshot);
    if (!snapshot) continue;
    if (sameCriteria(snapshot, current)) {
      aligned.push(dispatch);
      continue;
    }
    if (!refused || snapshot.revision > refused.revision) {
      refused = { schemaVersion: snapshot.schemaVersion, revision: snapshot.revision };
    }
  }
  if (!aligned.length && refused) {
    return {
      computed: true,
      outcome: "criteria_changed",
      criteria: versionOf(current),
      evidence: { schemaVersion: refused.schemaVersion, revision: refused.revision, matched: false, used: 0 },
      items: current.criteria.map((item) => itemView(item, { result: "inconclusive", reason: "revision" })),
    };
  }
  const observations = aligned.flatMap((dispatch) => usableObservations(dispatch, current));
  const commandResults = aligned.flatMap((dispatch) => cleanCommandResults(dispatch.evidence?.commandResults));
  const evidence = {
    files: mergeFiles(filesFromObservations(observations), body.files),
    commands: commandResults.concat(Array.isArray(body.commands) ? body.commands : []),
    rereads: Array.isArray(body.rereads) ? body.rereads : [],
    confirmations: Array.isArray(body.confirmations) ? body.confirmations : [],
  };
  const items = current.criteria.map((item) => itemView(item, judgeCriterion(item, evidence)));
  const used = observations.length + commandResults.length;
  return {
    computed: true,
    outcome: outcomeOf(items),
    criteria: versionOf(current),
    evidence: {
      schemaVersion: used ? current.schemaVersion : null,
      revision: used ? current.revision : null,
      matched: true,
      used,
    },
    items,
  };
}

/** Acceptance from stored rows. Task status, counts, and desktop self-reports are not confirmations. */
export function taskAcceptance(tables, task) {
  const dispatches = [];
  const table = tables?.coreDispatches;
  if (task && table && typeof table.values === "function") {
    for (const row of table.values()) {
      if (!row || row.retainUntil || row.taskId !== task.id || row.ownerUserId !== task.ownerUserId) continue;
      dispatches.push(row);
    }
  }
  return evaluateAcceptance({ criteria: task?.criteria, dispatches });
}
