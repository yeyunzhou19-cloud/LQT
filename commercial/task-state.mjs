/** Explicit state semantics for one Core Agent task.
 * Task status is the lifecycle row the user acts on. Runtime status is the assignment's execution state.
 * Acceptance outcome is calculated from aligned evidence. Completion basis says why a lifecycle row closed.
 * A legacy no-criteria execution can close a task without becoming structured acceptance.
 * Invariant: execution completed !== acceptance completed !== task completed. */

const TASK_MEANINGS = Object.freeze({
  ready: "可派发，尚未开始执行。",
  running: "已派发，当前没有可核验的终态。",
  verifying: "执行已到终态或等待证据，验收尚未完成。",
  waiting_approval: "等待人对下一步或回复确认，不是任务完成。",
  blocked: "当前不能继续，原因应在下一步或审计里。",
  paused: "环境离线或目标暂停，没有执行。",
  completed: "任务生命周期已关闭；是否客观验收看 acceptance 和 completion。",
  failed: "执行或 Runtime 已失败。",
  cancelled: "任务被取消，没有完成含义。",
  archived: "任务已归档，不再作为当前工作。",
});

const RUNTIME_MEANINGS = Object.freeze({
  none: "还没有 Runtime assignment。",
  queued: "Runtime 已接受，尚未开始。",
  running: "Runtime 正在执行。",
  needs_input: "Runtime 等待输入。",
  waiting: "Runtime 等待子任务。",
  resume: "Runtime 等待恢复执行。",
  completed: "Runtime assignment 已到完成终态；这不等于验收通过。",
  failed: "Runtime assignment 已失败。",
  cancelled: "Runtime assignment 已取消。",
  offline: "目标环境离线，没有执行。",
});

const ACCEPTANCE_MEANINGS = Object.freeze({
  completed: "当前 revision 的结构化条件全部由对齐证据通过。",
  incomplete: "有条件可计算，但证据不足。",
  partially_completed: "部分条件通过，至少一个必需条件未通过。",
  needs_review: "需要人复核的条件还没有通过。",
  no_criteria: "没有可计算的结构化条件；不能表示客观验收通过。",
  criteria_changed: "证据绑定的是旧 revision，不能用于当前条件。",
  uncomputed: "还没有可计算的验收结果。",
});

const COMPLETION_MEANINGS = Object.freeze({
  none: "任务生命周期尚未关闭。",
  structured_acceptance: "由当前条件的结构化验收关闭。",
  legacy_execution_counts: "无结构化条件的旧路径：只说明观察到执行证据，不说明客观验收。",
  user_marked_completed: "用户动作关闭，没有对应 dispatch 验收。",
  unverified_completion: "任务已关闭，但现有记录不能解释为由验收或旧执行路径关闭。",
});

const BLOCKING_REASONS = Object.freeze({
  awaiting_evidence: "执行已到等待验收阶段，但证据尚不足以判定全部条件（待补证）。",
  acceptance_failed: "至少一条验收条件明确未通过，需人工检查或重新派发。",
  needs_review: "存在需要用户人工确认的验收条件。",
  criteria_changed: "任务验收条件已变更，旧证据不再适用。",
  execution_failed: "Runtime 执行失败。",
  side_effect_unknown: "外部副作用执行状态未知，必须先做只读对账，不得自动重试。",
  interrupted: "执行或恢复过程被中断，无法确认最新状态。",
  offline: "目标环境离线，任务已暂停等待重连。",
  rejected: "用户已拒绝当前确认项。",
  blocked: "当前任务被阻塞，原因见审计或下一步。",
});

const TERMINAL_TASK_STATUSES = new Set(["completed", "failed", "cancelled", "archived"]);
const PAUSABLE_STATUSES = new Set(["ready", "running", "verifying", "waiting_approval", "blocked"]);
const NON_TERMINAL_STATUSES = new Set(["ready", "running", "verifying", "waiting_approval", "blocked", "paused"]);

function meaning(map, value, fallback) {
  return Object.hasOwn(map, value) ? map[value] : fallback;
}

function text(value, fallback) {
  return typeof value === "string" && value ? value : fallback;
}

/** `structured_acceptance` is the only completion basis that means verified acceptance. */
export function completionBasis(task, dispatch, acceptance) {
  if (!task || task.status !== "completed") return "none";
  if (acceptance?.outcome === "completed" && dispatch?.verified === true) return "structured_acceptance";
  if (!dispatch) return "user_marked_completed";
  if (acceptance?.outcome === "no_criteria" && (dispatch.sideEffect === "done" || dispatch.verified === true)) return "legacy_execution_counts";
  return "unverified_completion";
}

/** Read-only derived reason separating awaiting evidence, failed criteria, review, and interruptions.
 * Does not modify `acceptance.outcome` or `evidenceOk`. */
export function deriveBlockingReason(task, dispatch, acceptance) {
  const status = text(task?.status, "ready");
  if (status === "completed" || status === "cancelled" || status === "archived" || status === "ready") return null;

  const outcome = text(acceptance?.outcome, "uncomputed");
  const items = Array.isArray(acceptance?.items) ? acceptance.items : [];
  const runtimeStatus = text(dispatch?.runtimeStatus, "none");
  const sideEffectStatus = text(dispatch?.sideEffectStatus, "");
  const nextReason = text(dispatch?.next?.reason, "");

  if (sideEffectStatus === "unknown") return "side_effect_unknown";
  if (runtimeStatus === "offline" || status === "paused") return "offline";
  if (outcome === "criteria_changed") return "criteria_changed";
  if (status === "failed" || runtimeStatus === "failed") return "execution_failed";
  if (items.some((item) => item?.result === "failed")) return "acceptance_failed";
  if (status === "waiting_approval" || outcome === "needs_review") return "needs_review";
  if (nextReason === "rejected") return "rejected";
  if (nextReason === "interrupted") return "interrupted";
  if (
    status === "verifying"
    || outcome === "incomplete"
    || outcome === "partially_completed"
    || items.some((item) => item?.result === "inconclusive")
  ) {
    return status === "running" && runtimeStatus !== "completed" ? null : "awaiting_evidence";
  }
  if (status === "blocked") return "blocked";
  return null;
}

function allow(to, extra = {}) {
  return { allowed: true, to, ...extra };
}

function deny(reason) {
  return { allowed: false, reason };
}

/** Pure, deterministic S2-A state transition guard.
 * Every transition returns a unique target status or an explicit denial reason.
 * No implicit cross-state jumps are permitted. */
export function evaluateTaskTransition(fromStatus, event, guards = {}) {
  const from = text(fromStatus, "");
  if (!Object.hasOwn(TASK_MEANINGS, from)) return deny("unknown_status");
  if (typeof event !== "string" || !event) return deny("unknown_event");

  if (event === "user_cancel") {
    if (NON_TERMINAL_STATUSES.has(from)) return allow("cancelled");
    return deny("already_terminal");
  }

  if (event === "user_archive") {
    if (from === "completed" || from === "failed" || from === "cancelled") return allow("archived");
    return deny("not_archivable");
  }

  if (event === "user_pause") {
    if (PAUSABLE_STATUSES.has(from)) return allow("paused");
    return deny("not_pausable");
  }

  if (event === "duplicate_evidence") {
    if (from === "completed") return allow("completed", { idempotent: true });
    return deny("not_completed");
  }

  if (event === "cancel_evidence_race") {
    if (from === "cancelled") return deny("cancelled_wins");
    return deny("not_cancelled");
  }

  switch (event) {
    case "dispatch":
      if (from !== "ready") return deny("not_ready");
      if (!guards.goalMutable || !guards.grantValid || !guards.executable) return deny("dispatch_guard_failed");
      return allow("running");

    case "turn_opened":
      if (from !== "running") return deny("not_running");
      if (!guards.assignmentMatched) return deny("assignment_mismatch");
      // Deterministic target: claim transition enters verifying; unclaimed observation stays running.
      return guards.claimTransition === true ? allow("verifying") : allow("running", { idempotent: true });

    case "runtime_needs_input":
      if (from !== "running" && from !== "verifying") return deny("not_active");
      return allow("waiting_approval", { blockingReason: "needs_review" });

    case "runtime_offline":
      if (from !== "running" && from !== "verifying") return deny("not_active");
      return allow("paused", { blockingReason: "offline" });

    case "runtime_reconnected":
      if (from !== "paused") return deny("not_paused");
      return guards.sideEffectDone === true ? allow("verifying", { blockingReason: "awaiting_evidence" }) : allow("running");

    case "user_approve":
      if (from !== "waiting_approval") return deny("not_waiting_approval");
      return guards.sideEffectDone === true ? allow("verifying", { blockingReason: "awaiting_evidence" }) : allow("running");

    case "user_reject":
      if (from !== "waiting_approval") return deny("not_waiting_approval");
      return allow("blocked", { blockingReason: "rejected" });

    case "user_resume":
      if (from !== "paused") return deny("not_paused");
      if (!guards.goalMutable || !guards.online) return deny("resume_guard_failed");
      return guards.sideEffectDone === true ? allow("verifying", { blockingReason: "awaiting_evidence" }) : allow("ready");

    case "user_retry":
      if (from !== "blocked" && from !== "failed") return deny("not_retryable");
      if (guards.sideEffectStatus === "unknown") return deny("side_effect_unknown");
      if (guards.priorDispatchTerminal !== true) return deny("prior_dispatch_active");
      return allow("ready");

    case "criteria_changed":
      if (from !== "running" && from !== "verifying" && from !== "waiting_approval") return deny("not_active");
      return allow("blocked", { blockingReason: "criteria_changed" });

    case "evidence_reported":
      if (from === "cancelled") return deny("cancelled_wins");
      if (from === "completed") return deny("already_completed");
      if (from !== "running" && from !== "verifying" && from !== "blocked") return deny("not_accepting_evidence");
      if (guards.identityMatched === false) return deny("identity_mismatch");
      if (guards.criteriaRevisionMatched === false) return allow("blocked", { blockingReason: "criteria_changed" });
      if (guards.verified === true || guards.legacyComplete === true) return allow("completed");
      if (guards.hasFailed === true) return allow("blocked", { blockingReason: "acceptance_failed" });
      if (guards.openHuman === true) return allow("waiting_approval", { blockingReason: "needs_review" });
      if (guards.hasInconclusive === true) return allow("verifying", { blockingReason: "awaiting_evidence" });
      return allow("blocked", { blockingReason: "awaiting_evidence" });

    case "runtime_failed":
      if (from !== "running" && from !== "verifying") return deny("not_active");
      return allow("failed", { blockingReason: "execution_failed" });

    case "runtime_cancelled":
      if (from !== "running" && from !== "verifying" && from !== "waiting_approval") return deny("not_active");
      return allow("cancelled");

    case "process_restart":
      if (TERMINAL_TASK_STATUSES.has(from) || from === "ready" || from === "paused" || from === "waiting_approval") {
        return allow(from, { idempotent: true });
      }
      if (from !== "running" && from !== "verifying" && from !== "blocked") return deny("unexpected_restart_status");
      if (guards.storedVerified === true || guards.reconciledVerified === true) return allow("completed");
      if (guards.legacyComplete === true && guards.sideEffectDone === true) return allow("completed");
      if (guards.sideEffectStatus === "unknown") return allow("blocked", { blockingReason: "side_effect_unknown" });
      if (guards.sideEffectDone === true) return allow("verifying", { blockingReason: "awaiting_evidence" });
      if (guards.runtimeStatus === "failed") return allow("failed", { blockingReason: "execution_failed" });
      if (guards.runtimeStatus === "cancelled") return allow("cancelled");
      return allow("blocked", { blockingReason: "interrupted" });

    case "reconcile_verified":
      if (from !== "blocked" && from !== "verifying") return deny("not_reconcilable");
      if (guards.reconciledVerified !== true) return deny("not_verified");
      return allow("completed");

    default:
      return deny("unknown_event");
  }
}

export function taskStateSemantics(task, dispatch, acceptance) {
  const taskStatus = text(task?.status, "ready");
  const runtimeStatus = text(dispatch?.runtimeStatus, "none");
  const outcome = text(acceptance?.outcome, "uncomputed");
  const basis = completionBasis(task, dispatch, acceptance);
  const blockingReason = deriveBlockingReason(task, dispatch, acceptance);
  return {
    task: { status: taskStatus, meaning: meaning(TASK_MEANINGS, taskStatus, "未定义的任务状态。") },
    runtime: { status: runtimeStatus, meaning: meaning(RUNTIME_MEANINGS, runtimeStatus, "未定义的 Runtime 状态。") },
    acceptance: { outcome, meaning: meaning(ACCEPTANCE_MEANINGS, outcome, "未定义的验收结果。") },
    completion: { basis, verified: basis === "structured_acceptance", meaning: COMPLETION_MEANINGS[basis] },
    blockingReason,
  };
}

export function stateMeaningForTest() {
  return {
    task: { ...TASK_MEANINGS },
    runtime: { ...RUNTIME_MEANINGS },
    acceptance: { ...ACCEPTANCE_MEANINGS },
    completion: { ...COMPLETION_MEANINGS },
    blockingReason: { ...BLOCKING_REASONS },
  };
}
