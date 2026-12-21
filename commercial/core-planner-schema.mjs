/** Strict schema validation for Core Agent natural-language planning outputs.
 * Uses existing repository dependency `zod` (v4.6.7, MIT) with `z.strictObject`
 * so unknown or privileged fields injected by a model are rejected outright.
 * Validates proposal structure, length bounds, capability references, and
 * dependency cycles without executing tools or creating goals. */

import { z } from "zod";

export const FORBIDDEN_MODEL_FIELDS = new Set([
  "ownerUserId",
  "coreAgentId",
  "goalId",
  "runtimeAssignmentId",
  "dispatchId",
  "grantId",
  "status",
  "verified",
  "passed",
  "accepted",
  "completionBasis",
  "evidence",
  "sideEffectStatus",
]);

export const PLANNER_LIMITS = {
  sourceTextMax: 4000,
  titleMax: 120,
  textMax: 2000,
  questionMax: 300,
  maxQuestions: 6,
  maxMilestones: 12,
  maxTasks: 24,
  maxCapabilitiesPerTask: 6,
  maxDependsOnPerTask: 8,
};

const nonEmptyTrimmed = (max) =>
  z.string().trim().min(1).max(max);

export const clarificationQuestionSchema = z.strictObject({
  key: z.string().trim().min(1).max(64).regex(/^[a-zA-Z0-9_.-]+$/),
  question: nonEmptyTrimmed(PLANNER_LIMITS.questionMax),
});

export const plannedMilestoneSchema = z.strictObject({
  title: nonEmptyTrimmed(PLANNER_LIMITS.titleMax),
  order: z.number().int().min(1).max(PLANNER_LIMITS.maxMilestones).optional(),
});

export const plannedTaskSchema = z.strictObject({
  title: nonEmptyTrimmed(PLANNER_LIMITS.titleMax),
  brief: nonEmptyTrimmed(PLANNER_LIMITS.textMax),
  doneWhen: nonEmptyTrimmed(PLANNER_LIMITS.textMax),
  parentIndex: z.number().int().min(0).max(PLANNER_LIMITS.maxTasks - 1).optional(),
  milestoneIndex: z.number().int().min(0).max(PLANNER_LIMITS.maxMilestones - 1).optional(),
  requiredCapabilities: z.array(nonEmptyTrimmed(120)).max(PLANNER_LIMITS.maxCapabilitiesPerTask).optional(),
  dependsOn: z.array(z.number().int().min(0).max(PLANNER_LIMITS.maxTasks - 1)).max(PLANNER_LIMITS.maxDependsOnPerTask).optional(),
  rationale: nonEmptyTrimmed(500).optional(),
});

export const plannedProposalSchema = z.strictObject({
  title: nonEmptyTrimmed(PLANNER_LIMITS.titleMax),
  description: nonEmptyTrimmed(PLANNER_LIMITS.textMax),
  successCriteria: nonEmptyTrimmed(PLANNER_LIMITS.textMax),
  priority: z.enum(["low", "normal", "high"]).optional(),
  dueAt: z.string().trim().min(1).max(64).optional(),
  milestones: z.array(plannedMilestoneSchema).max(PLANNER_LIMITS.maxMilestones).optional(),
  tasks: z.array(plannedTaskSchema).min(1).max(PLANNER_LIMITS.maxTasks),
  summary: nonEmptyTrimmed(600).optional(),
});

export const clarificationOutputSchema = z.strictObject({
  kind: z.literal("clarification"),
  questions: z.array(clarificationQuestionSchema).min(1).max(PLANNER_LIMITS.maxQuestions),
});

export const proposalOutputSchema = z.strictObject({
  kind: z.literal("proposal"),
  proposal: plannedProposalSchema,
});

export const planningOutputSchema = z.discriminatedUnion("kind", [
  clarificationOutputSchema,
  proposalOutputSchema,
]);

/** Recursively detect forbidden privileged fields before or alongside schema validation. */
export function findForbiddenModelField(value, path = "$") {
  if (!value || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = findForbiddenModelField(value[i], `${path}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_MODEL_FIELDS.has(key)) return { field: key, path: `${path}.${key}` };
    const hit = findForbiddenModelField(value[key], `${path}.${key}`);
    if (hit) return hit;
  }
  return null;
}

/** Detect cycles or out-of-range indices in task dependency lists. */
export function validateTaskReferences(tasks) {
  const n = Array.isArray(tasks) ? tasks.length : 0;
  for (let i = 0; i < n; i += 1) {
    const task = tasks[i];
    if (task.parentIndex !== undefined) {
      if (task.parentIndex < 0 || task.parentIndex >= n || task.parentIndex === i) {
        return { ok: false, reason: "invalid_parent_index", index: i };
      }
    }
    if (Array.isArray(task.dependsOn)) {
      for (const dep of task.dependsOn) {
        if (dep < 0 || dep >= n || dep === i) {
          return { ok: false, reason: "invalid_dependency_index", index: i, dep };
        }
      }
    }
  }
  // 3-color DFS cycle detection for dependsOn
  const color = new Uint8Array(n); // 0=unvisited, 1=visiting, 2=done
  const dfs = (u) => {
    color[u] = 1;
    const deps = Array.isArray(tasks[u].dependsOn) ? tasks[u].dependsOn : [];
    for (const v of deps) {
      if (color[v] === 1) return true;
      if (color[v] === 0 && dfs(v)) return true;
    }
    color[u] = 2;
    return false;
  };
  for (let i = 0; i < n; i += 1) {
    if (color[i] === 0 && dfs(i)) return { ok: false, reason: "dependency_cycle", index: i };
  }
  return { ok: true };
}

/** Validate capability references against an optional allow-list of known capability IDs. */
export function validateCapabilityReferences(tasks, allowedCapabilities) {
  if (!allowedCapabilities) return { ok: true };
  const allowed = new Set(allowedCapabilities);
  for (let i = 0; i < tasks.length; i += 1) {
    const caps = tasks[i].requiredCapabilities;
    if (!Array.isArray(caps)) continue;
    for (const cap of caps) {
      if (!allowed.has(cap)) {
        return { ok: false, reason: "unknown_capability", index: i, capability: cap };
      }
    }
  }
  return { ok: true };
}

/** Convert a validated planning proposal into the existing `readGoalInput()` contract
 * while returning validated planning metadata separately so old goal interfaces stay clean. */
export function toGoalInput(proposal) {
  const milestones = Array.isArray(proposal.milestones)
    ? proposal.milestones.map((m) => ({ title: m.title }))
    : [];
  const tasks = proposal.tasks.map((t) => {
    const row = {
      title: t.title,
      brief: t.brief,
      doneWhen: t.doneWhen,
    };
    if (t.parentIndex !== undefined) row.parentIndex = t.parentIndex;
    if (t.milestoneIndex !== undefined && t.milestoneIndex < milestones.length) {
      row.milestoneIndex = t.milestoneIndex;
    }
    return row;
  });
  const goalInput = {
    title: proposal.title,
    description: proposal.description,
    successCriteria: proposal.successCriteria,
    ...(proposal.priority ? { priority: proposal.priority } : {}),
    ...(proposal.dueAt ? { dueAt: proposal.dueAt } : {}),
    ...(milestones.length ? { milestones } : {}),
    tasks,
  };
  const planningMeta = {
    ...(proposal.summary ? { summary: proposal.summary } : {}),
    tasks: proposal.tasks.map((t, index) => ({
      index,
      title: t.title,
      ...(Array.isArray(t.requiredCapabilities) && t.requiredCapabilities.length
        ? { requiredCapabilities: [...t.requiredCapabilities] }
        : {}),
      ...(Array.isArray(t.dependsOn) && t.dependsOn.length
        ? { dependsOn: [...t.dependsOn] }
        : {}),
      ...(t.rationale ? { rationale: t.rationale } : {}),
    })),
  };
  return { goalInput, planningMeta };
}
