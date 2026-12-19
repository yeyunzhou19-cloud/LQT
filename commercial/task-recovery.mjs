/** S2-D monotonic multi-surface projection helpers.
 * Ensures desktop, cloud API, and task panels consume one server-computed view
 * and never regress to older stateVersion snapshots or infer verified completion. */

import { currentStateVersion } from "./task-ledger.mjs";
import { taskStateSemantics } from "./task-state.mjs";

/** Monotonic client/panel acceptance rule based on server-persisted stateVersion
 * (never relies on wall-clock updatedAt alone). */
export function shouldAcceptStateUpdate(localSnapshot, incomingSnapshot) {
  if (!incomingSnapshot || typeof incomingSnapshot !== "object") return false;
  if (!localSnapshot || typeof localSnapshot !== "object") return true;
  const localVersion = currentStateVersion(localSnapshot);
  const incomingVersion = currentStateVersion(incomingSnapshot);
  if (incomingVersion !== localVersion) return incomingVersion > localVersion;
  // Equal stateVersion: keep existing snapshot unless incoming is explicitly newer for same dispatch.
  return false;
}

/** Single canonical projection shared by desktop, web, and task panel.
 * Only `completion.basis === "structured_acceptance" && completion.verified === true`
 * represents verified completion. */
export function projectTaskView(task, dispatch, acceptance) {
  const semantics = taskStateSemantics(task, dispatch, acceptance);
  return {
    taskId: task?.id ?? null,
    status: semantics.task.status,
    stateVersion: currentStateVersion(task),
    dispatchId: dispatch?.id ?? null,
    runtimeStatus: semantics.runtime.status,
    acceptanceOutcome: semantics.acceptance.outcome,
    completionBasis: semantics.completion.basis,
    verified: semantics.completion.verified === true,
    blockingReason: semantics.blockingReason,
    sideEffectStatus: typeof dispatch?.sideEffectStatus === "string" ? dispatch.sideEffectStatus : null,
  };
}
