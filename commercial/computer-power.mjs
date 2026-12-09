/** Idle sleep and wake for one account computer.
 * Sleep goes through sleepComputer, which stops with StoppedMode=StopCharging.
 * Wake goes through openComputer. Both refuse to call Aliyun unless `allowed` is true and the
 * six Aliyun settings are present. Unset settings make no request. */

import { computerConfigured, openComputer, sleepComputer } from "./aliyun-computer.mjs";

export const ROUTINE_DUE_SOON_MS = 30 * 60 * 1000;

export function idleWindow(env = process.env) {
  const n = Number(env.LINGQITU_CLOUD_COMPUTER_IDLE_MS);
  return Number.isFinite(n) && n >= 1000 ? n : 10 * 60 * 1000;
}

export function dueAccounts(routines, now, soon = ROUTINE_DUE_SOON_MS) {
  const ids = [];
  for (const [accountId, row] of routines ?? []) {
    const list = row?.routines ?? [];
    if (list.some((routine) => routine.enabled !== false && typeof routine.nextRunAt === "number" && routine.nextRunAt - now <= soon)) {
      ids.push(accountId);
    }
  }
  return ids;
}

export async function stopCharging(accountId, opts = {}) {
  if (opts.allowed !== true || !computerConfigured(opts.env)) return { remote: false };
  await sleepComputer(accountId, opts);
  return { remote: true };
}

export async function wakeAccount(accountId, opts = {}) {
  if (opts.allowed !== true || !computerConfigured(opts.env)) return { remote: false, opened: null };
  const opened = await openComputer(accountId, { ...opts, allowed: true });
  return { remote: true, opened };
}

export function createAccountComputerPower(deps) {
  const since = new Map();
  const timers = new Map();
  const schedule = deps.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const clear = deps.clear ?? ((timer) => clearTimeout(timer));
  const now = deps.now ?? (() => Date.now());
  const idleMs = deps.idleMs;

  function arm(accountId, delay = idleMs) {
    const existing = timers.get(accountId);
    if (existing != null) clear(existing);
    timers.set(accountId, schedule(() => { void fire(accountId); }, delay));
  }

  async function fire(accountId) {
    timers.delete(accountId);
    if (!since.has(accountId)) return "asleep";
    if (deps.isBusy?.(accountId)) {
      arm(accountId, Math.max(1, Math.floor(idleMs / 10)));
      return "busy";
    }
    try {
      if (deps.sleep) await deps.sleep(accountId);
      if (deps.onSleep) await deps.onSleep(accountId);
    } catch (error) {
      arm(accountId, idleMs);
      deps.onFailure?.(error);
      return "retry";
    }
    since.delete(accountId);
    return "slept";
  }

  return {
    awake(accountId) { return since.has(accountId); },
    /** Starts the awake clock once, then keeps pushing the idle deadline back. `bill` is false when a restart only re-arms. */
    async noteAwake(accountId, { bill = true } = {}) {
      const started = !since.has(accountId);
      if (started) since.set(accountId, now());
      arm(accountId);
      if (started && bill && deps.onWake) await deps.onWake(accountId);
      return started;
    },
    async wakeForWork(accountId) {
      if (since.has(accountId)) return false;
      const woke = await deps.wake?.(accountId);
      if (!woke?.remote) return false;
      await this.noteAwake(accountId);
      return true;
    },
    fire,
    forget(accountId) {
      since.delete(accountId);
      const existing = timers.get(accountId);
      if (existing != null) clear(existing);
      timers.delete(accountId);
    },
    close() {
      for (const timer of timers.values()) clear(timer);
      timers.clear();
      since.clear();
    },
  };
}
