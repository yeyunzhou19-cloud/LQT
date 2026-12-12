import { createHash } from "node:crypto";

/** Structured completion criteria and privacy-limited desktop observation helpers. */
export const CRITERIA_TYPES = ["file_output", "command_execution", "external_state", "human_confirmation"];
const MAX_CRITERIA = 20;
const MAX_FILES = 100;
const MAX_OBSERVATIONS = 20;
const TEXT_MAX = 4000;
const SECRET = /token|secret|password|authorization|bearer|api[-_]?key/i;
const AUTHORIZATION = /\bauthorization\s*:\s*[^\r\n]+/gi;
const SECRET_ASSIGNMENT = /\b(token|secret|password|api[-_]?key|cookie)\b\s*[:=]\s*[^\s,;]+/gi;
const BEARER_VALUE = /\bbearer\s+[a-z0-9._~+/=-]{8,}/gi;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gi;

const text = (value, max = TEXT_MAX) => String(value ?? "").replaceAll("\0", "").trim().slice(0, max);

/** Relative, normalized project paths only. Raw absolute paths and traversal are discarded. */
export function cleanRelativePaths(value) {
  if (!Array.isArray(value)) return [];
  const paths = [];
  for (const item of value) {
    if (typeof item !== "string" || item.includes("\0") || item.includes("\\")) continue;
    const path = item.trim().replace(/^\.\//, "").replace(/\/+/g, "/");
    if (!path || path.length > 500 || path.startsWith("/") || /^[A-Za-z]:/.test(path)) continue;
    const parts = path.split("/");
    if (parts.some((part) => !part || part === "." || part === "..")) continue;
    if (!paths.includes(path)) paths.push(path);
    if (paths.length >= MAX_FILES) break;
  }
  return paths;
}

export function cleanCommandResults(list) {
  if (!Array.isArray(list)) return [];
  const rows = [];
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const command = typeof item.command === "string" ? item.command.trim() : "";
    if (!command || command.length > 500 || SECRET.test(command) || command.includes("\0")) continue;
    const row = { command };
    if (Number.isInteger(item.exitCode)) row.exitCode = item.exitCode;
    if (typeof item.stdout === "string") {
      row.stdout = item.stdout.replaceAll("\0", "")
        .replace(PRIVATE_KEY, "[redacted]")
        .replace(AUTHORIZATION, "Authorization: [redacted]")
        .replace(SECRET_ASSIGNMENT, (_match, key) => `${key}=[redacted]`)
        .replace(BEARER_VALUE, "Bearer [redacted]")
        .slice(0, TEXT_MAX);
    }
    if (!Object.hasOwn(row, "exitCode") && !Object.hasOwn(row, "stdout")) continue;
    rows.push(row);
    if (rows.length >= 20) break;
  }
  return rows;
}

function cleanExpected(type, value) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  if (type === "file_output") {
    return { paths: cleanRelativePaths(source.paths ?? source.path ?? []) };
  }
  if (type === "command_execution") {
    const expected = {};
    if (Number.isInteger(source.exitCode) && source.exitCode >= 0 && source.exitCode <= 255) {
      expected.exitCode = source.exitCode;
    }
    const stdout = text(source.stdoutContains ?? source.stdout ?? "", 1000);
    if (stdout) expected.stdoutContains = stdout;
    return expected;
  }
  if (type === "external_state") {
    return { key: text(source.key, 100), value: source.value === undefined ? null : source.value };
  }
  return {};
}

export function cleanCriteria(value) {
  if (!Array.isArray(value) || value.length > MAX_CRITERIA) return [];
  return value.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const type = text(item.type, 40).toLowerCase();
    if (!CRITERIA_TYPES.includes(type)) return null;
    return {
      id: text(item.id || `criterion-${index + 1}`, 200),
      type,
      expected: cleanExpected(type, item.expected),
      required: item.required !== false,
    };
  }).filter(Boolean);
}

export function stableCriteria(criteria) {
  const normalized = cleanCriteria(criteria);
  return JSON.stringify(normalized);
}

export function criteriaHash(criteria) {
  return createHash("sha256").update(stableCriteria(criteria)).digest("hex");
}

/** Task.criteria is the current definition; a dispatch carries the exact immutable snapshot used. */
export function criteriaSnapshot(value) {
  if (!value || typeof value !== "object") return null;
  const criteria = cleanCriteria(value.criteria);
  if (!criteria.length || !Number.isInteger(value.revision) || value.revision < 1) return null;
  const hash = text(value.hash, 64);
  return hash === criteriaHash(criteria) ? { criteria, revision: value.revision, hash } : null;
}

export function nextCriteria(value, previous) {
  const criteria = cleanCriteria(value);
  if (!criteria.length) return null;
  const old = criteriaSnapshot(previous);
  const revision = old && old.hash !== criteriaHash(criteria) ? old.revision + 1 : old?.revision ?? 1;
  return { criteria, revision, hash: criteriaHash(criteria) };
}

export function storedCriteria(value) {
  return criteriaSnapshot(value);
}

export function dispatchCriteria(criteria) {
  const snapshot = criteriaSnapshot(criteria);
  return snapshot ? { criteriaSnapshot: snapshot } : {};
}

/** Only window/app metadata and relative paths cross this boundary. */
export function desktopObservation(input = {}, root = "") {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const app = text(input.app, 120);
  const title = text(input.title, 500);
  const files = cleanRelativePaths(input.files);
  if (!app && !title && !files.length) return null;
  const projectRoot = text(root, 500);
  return {
    app,
    title,
    files,
    observedAt: text(input.observedAt, 50) || new Date().toISOString(),
    source: "desktop_observation",
    ...(projectRoot ? { projectRoot } : {}),
  };
}

/** Never copy raw screenshot, desktop title contents beyond its cap, or arbitrary app data. */
export function sanitizeEvidence(evidence, root = "") {
  if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) return null;
  const observation = desktopObservation({
    app: evidence.app,
    title: evidence.title,
    files: evidence.files ?? evidence.filesChanged,
    observedAt: evidence.observedAt,
  }, root);
  return observation;
}

export function keptObservations(evidence, observation) {
  const old = Array.isArray(evidence?.observations) ? evidence.observations : [];
  const current = observation ? [observation] : [];
  return [...old, ...current].filter((item) => item && item.source === "desktop_observation")
    .map((item) => desktopObservation(item, item.projectRoot))
    .filter(Boolean).slice(-MAX_OBSERVATIONS);
}

export function combineEvidence(counts, observation, prior) {
  const observations = keptObservations(prior, observation);
  const priorResults = cleanCommandResults(prior?.commandResults);
  const currentResults = cleanCommandResults(counts?.commandResults);
  const commandResults = currentResults.length ? currentResults : priorResults;
  if (!observations.length && !commandResults.length) return counts ?? null;
  const base = counts
    ? { ...counts }
    : { toolCalls: 0, okToolCalls: 0, commands: 0, filesChanged: [] };
  if (!cleanCommandResults(base.commandResults).length && commandResults.length) {
    base.commandResults = commandResults;
  }
  if (observations.length) base.observations = observations;
  return base;
}

export function attachObservations(dispatch, observation) {
  if (!dispatch || !observation) return dispatch;
  const evidence = combineEvidence(dispatch.evidence ?? {}, observation, dispatch.evidence);
  dispatch.evidence = evidence;
  return dispatch;
}

export function usableObservations(dispatch, current) {
  const snapshot = criteriaSnapshot(dispatch?.criteriaSnapshot);
  if (!snapshot || !current || snapshot.revision !== current.revision || snapshot.hash !== current.hash) return [];
  const observations = Array.isArray(dispatch?.evidence?.observations) ? dispatch.evidence.observations : [];
  return observations.map((item) => desktopObservation(item, item.projectRoot)).filter(Boolean)
    .map((item) => ({ ...item, dispatchId: dispatch.id, id: `${dispatch.id}:${item.observedAt}` }));
}
