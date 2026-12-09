/** The laptop hands its schedule to the account computer and does not run it here.
 * A failed handoff still does not start the local timer: that timer stops when the lid closes. */

import { accountComputerSchedulesRoutines, issueAccountRoutines } from "./account-routines.ts";
import { issuedAsRoutine, pullIssuedRoutines } from "./account-routine-runtime.ts";
import type { Routine } from "./routines.ts";

type Issuer = { issue(routines: readonly Routine[]): Promise<boolean> };
type Host = { adopt(apply: (held: { routines: Routine[] }) => Routine[]): void };

let watching = false;

export function accountRoutinesLeaveThisProcess(configured: Issuer | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  return env.LINGQITU_ROUTINE_RUNTIME !== "1" && (Boolean(configured) || accountComputerSchedulesRoutines(env));
}

export function issueHeldRoutines(configured: Issuer | undefined, routines: readonly Routine[], env: NodeJS.ProcessEnv = process.env): void {
  if (env.LINGQITU_ROUTINE_RUNTIME === "1") return;
  const issue = configured?.issue ?? (accountComputerSchedulesRoutines(env) ? (rows: readonly Routine[]) => issueAccountRoutines(rows) : undefined);
  if (issue) void issue(routines).catch(() => false);
}

/** The account-computer process replaces its schedule from the control plane. One watch per process. */
export function watchIssuedOn(host: Host, env: NodeJS.ProcessEnv = process.env): void {
  if (env.LINGQITU_ROUTINE_RUNTIME !== "1" || watching) return;
  watching = true;
  const pull = () => {
    void pullIssuedRoutines(env).then((rows) => {
      if (!rows) return;
      host.adopt(({ routines: held }) => {
        const now = Date.now();
        const prior = new Map(held.map((routine) => [routine.id, routine]));
        const next = rows.map((row) => issuedAsRoutine(row, prior.get(row.id), now));
        held.splice(0, held.length, ...next);
        return next;
      });
    }).catch(() => undefined);
  };
  setInterval(pull, 30_000).unref();
  pull();
}
