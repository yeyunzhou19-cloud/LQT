/** The schedule that runs on the account computer. It fires what the control plane issued and nothing this laptop queued. */

import { nextOccurrence } from "./routine-schedules.ts";
import type { Routine } from "./routines.ts";
import type { AccountRoutineIssue } from "./account-routines.ts";

export interface AccountRoutineClock {
  routines: AccountRoutineIssue[];
  /** `${id}:${nextRunAt}` values already handed to startTurn. */
  fired: Set<string>;
}

/** A routine the control plane issued, ready for the scheduler on the account computer. */
export function issuedAsRoutine(row: AccountRoutineIssue, prior: Pick<Routine, "durationMinutes" | "createdAt" | "target"> | undefined, now: number): Routine {
  return {
    id: row.id,
    name: row.name,
    prompt: row.prompt,
    target: prior?.target ?? "bot",
    botId: row.botId,
    runOn: "cloud",
    enabled: row.enabled,
    schedule: row.schedule,
    durationMinutes: prior?.durationMinutes ?? 30,
    nextRunAt: row.nextRunAt,
    createdAt: prior?.createdAt ?? now,
    updatedAt: now,
  };
}

/** Reads the schedule this computer should run. Null when this process is not that computer or the control plane does not answer. */
export async function pullIssuedRoutines(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): Promise<AccountRoutineIssue[] | null> {
  if (env.LINGQITU_ROUTINE_RUNTIME !== "1") return null;
  const base = env.LINGQITU_ROUTINE_CONTROL_URL || "";
  const token = env.LINGQITU_ROUTINE_TOKEN || "";
  const account = env.LINGQITU_ROUTINE_ACCOUNT || "";
  if (!base || !token || !account) return null;
  const url = new URL(base);
  url.searchParams.set("account", account);
  const response = await fetchImpl(url, {
    headers: { authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (!response?.ok) return null;
  const body = await response.json().catch(() => null) as { routines?: AccountRoutineIssue[] } | null;
  return Array.isArray(body?.routines) ? body.routines : null;
}

export function createAccountRoutineClock(routines: AccountRoutineIssue[] = []): AccountRoutineClock {
  return { routines, fired: new Set() };
}

/** Replaces the schedule. A routine whose next time moved can run again. */
export function replaceAccountRoutines(clock: AccountRoutineClock, routines: AccountRoutineIssue[]): void {
  clock.routines = routines;
  const live = new Set(routines.map((routine) => `${routine.id}:${routine.nextRunAt}`));
  for (const key of clock.fired) if (!live.has(key)) clock.fired.delete(key);
}

/** Due routines, in order, that this clock has not already started for this next time. */
export function dueAccountRoutines(clock: AccountRoutineClock, now: number): AccountRoutineIssue[] {
  return clock.routines.filter((routine) => routine.enabled && routine.nextRunAt !== null && routine.nextRunAt <= now && !clock.fired.has(`${routine.id}:${routine.nextRunAt}`));
}

/** Marks the run started and moves a repeating schedule forward. A one-shot routine is disabled. */
export function advanceAccountRoutine(clock: AccountRoutineClock, routine: AccountRoutineIssue, now: number): void {
  clock.fired.add(`${routine.id}:${routine.nextRunAt}`);
  if (routine.schedule.type === "once") {
    routine.enabled = false;
    routine.nextRunAt = null;
    return;
  }
  const next = nextOccurrence(routine.schedule, now + 1);
  if (next === null) {
    routine.enabled = false;
    routine.nextRunAt = null;
    return;
  }
  routine.nextRunAt = next;
}
