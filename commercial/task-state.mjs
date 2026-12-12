/** Explicit state semantics for one Core Agent task.
 * Task status is the lifecycle row the user acts on. Runtime status is the assignment's execution state.
 * Acceptance outcome is calculated from aligned evidence. Completion basis says why a lifecycle row closed.
 * A legacy no-criteria execution can close a task without becoming structured acceptance. */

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

export function taskStateSemantics(task, dispatch, acceptance) {
  const taskStatus = text(task?.status, "ready");
  const runtimeStatus = text(dispatch?.runtimeStatus, "none");
  const outcome = text(acceptance?.outcome, "uncomputed");
  const basis = completionBasis(task, dispatch, acceptance);
  return {
    task: { status: taskStatus, meaning: meaning(TASK_MEANINGS, taskStatus, "未定义的任务状态。") },
    runtime: { status: runtimeStatus, meaning: meaning(RUNTIME_MEANINGS, runtimeStatus, "未定义的 Runtime 状态。") },
    acceptance: { outcome, meaning: meaning(ACCEPTANCE_MEANINGS, outcome, "未定义的验收结果。") },
    completion: { basis, verified: basis === "structured_acceptance", meaning: COMPLETION_MEANINGS[basis] },
  };
}

export function stateMeaningForTest() {
  return {
    task: { ...TASK_MEANINGS },
    runtime: { ...RUNTIME_MEANINGS },
    acceptance: { ...ACCEPTANCE_MEANINGS },
    completion: { ...COMPLETION_MEANINGS },
  };
}
