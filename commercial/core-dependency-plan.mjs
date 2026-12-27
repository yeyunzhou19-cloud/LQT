/** Pure, deterministic multi-Bot task dependency & wave execution planner for LQT Core Agent.
 * Computes topological waves, ready-to-dispatch tasks, blocked dependencies, and cycle detection
 * without auto-dispatching, mutating state, or bypassing authorization/evidence checks. */

export function buildExecutionPlan(tasks = [], { unknownSideEffectTaskIds = new Set(), active = true } = {}) {
  const rows = (Array.isArray(tasks) ? tasks : []).filter((t) => t && typeof t.id === "string" && t.id);
  const byId = new Map(rows.map((t) => [t.id, t]));
  const unknownSet = unknownSideEffectTaskIds instanceof Set
    ? unknownSideEffectTaskIds
    : new Set(Array.isArray(unknownSideEffectTaskIds) ? unknownSideEffectTaskIds : []);

  const completedTaskIds = [];
  const runningTaskIds = [];
  const readyTaskIds = [];
  const blockedTasks = [];
  const unknownSideEffectIds = [];

  for (const task of rows) {
    if (unknownSet.has(task.id) || task.sideEffectStatus === "unknown") {
      unknownSideEffectIds.push(task.id);
      continue;
    }
    if (task.status === "completed") {
      completedTaskIds.push(task.id);
      continue;
    }
    if (task.status === "running" || task.status === "verifying") {
      runningTaskIds.push(task.id);
      continue;
    }
    if (task.status === "cancelled" || task.status === "archived") {
      continue;
    }
    const deps = Array.isArray(task.dependsOnTaskIds) ? task.dependsOnTaskIds : [];
    const blockingTaskIds = deps.filter((depId) => {
      const dep = byId.get(depId);
      return !dep || dep.status !== "completed";
    }).sort();
    if (blockingTaskIds.length > 0) {
      blockedTasks.push({
        taskId: task.id,
        title: task.title || task.id,
        blockingTaskIds,
        blockingTitles: blockingTaskIds.map((id) => byId.get(id)?.title || id),
      });
    } else if (active && task.status === "ready") {
      readyTaskIds.push(task.id);
    }
  }

  // Kahn's topological wave computation across all non-terminal tasks (plus completed as satisfied deps).
  const inDegree = new Map();
  const dependents = new Map();
  for (const task of rows) {
    inDegree.set(task.id, 0);
    dependents.set(task.id, []);
  }
  for (const task of rows) {
    const deps = Array.isArray(task.dependsOnTaskIds) ? [...new Set(task.dependsOnTaskIds)] : [];
    let count = 0;
    for (const depId of deps) {
      if (!byId.has(depId) || depId === task.id) continue;
      count += 1;
      dependents.get(depId).push(task.id);
    }
    inDegree.set(task.id, count);
  }

  const waves = [];
  let frontier = rows
    .filter((t) => inDegree.get(t.id) === 0)
    .map((t) => t.id)
    .sort();
  const visited = new Set();

  while (frontier.length > 0) {
    waves.push(frontier.map((id) => {
      const t = byId.get(id);
      return {
        taskId: id,
        title: t?.title || id,
        status: t?.status || "ready",
        requiredCapabilities: Array.isArray(t?.requiredCapabilities) ? [...t.requiredCapabilities] : [],
      };
    }));
    const next = new Set();
    for (const id of frontier) {
      visited.add(id);
      for (const childId of dependents.get(id) ?? []) {
        const rem = inDegree.get(childId) - 1;
        inDegree.set(childId, rem);
        if (rem === 0) next.add(childId);
      }
    }
    frontier = [...next].sort();
  }

  const cycleTaskIds = rows
    .filter((t) => !visited.has(t.id))
    .map((t) => t.id)
    .sort();

  return {
    waves,
    readyTaskIds: readyTaskIds.sort(),
    blockedTasks: blockedTasks.sort((a, b) => a.taskId.localeCompare(b.taskId)),
    completedTaskIds: completedTaskIds.sort(),
    runningTaskIds: runningTaskIds.sort(),
    unknownSideEffectTaskIds: unknownSideEffectIds.sort(),
    cycleTaskIds,
  };
}
