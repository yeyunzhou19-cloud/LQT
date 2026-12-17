/** When this computer's Shenzhen session is known, every bot on it shares that account's one computer.
 * A start reads turns again first. Zero turns, a missing session, or a failed read leaves the quota closed. */

import { fetchLingqituBoard, fetchLingqituMe, LINGQITU_SITE_ORIGIN } from "../shared/lingqitu-service.ts";
import { resetAccountComputers, shareAccountComputer } from "./account-computer.ts";
import { setComputerBootCheck, setComputerQuotaCheck } from "./aliyun-computer.ts";
import { installComputerUseDecider } from "./computer-use-client.ts";
import { onLingqituSessionChange } from "./lingqitu-session.ts";

type Source = { token: string; botIds: readonly string[] };

let read: (() => Source) | null = null;
let payOrigin = process.env.LINGQITU_PAY_ORIGIN || LINGQITU_SITE_ORIGIN;
let fetchImpl: typeof fetch = fetch;
let accountId = "";
let turns = 0;

export async function cloudRoutineQuotaRefusal(noQuota: string): Promise<string | null> {
  const turns = await cloudRoutineQuota();
  if (turns === null) return "Could not verify cloud computer quota.";
  return turns > 0 ? null : noQuota;
}

/** Probe without changing the shared account mapping or starting a machine. */
export async function cloudRoutineQuota(): Promise<number | null> {
  const token = read?.().token;
  if (!token) return null;
  const board = await fetchLingqituBoard(payOrigin, token, fetchImpl).catch(() => null);
  return read?.().token === token ? board?.quota.turns ?? null : null;
}

function closeQuota(): void {
  accountId = "";
  turns = 0;
  resetAccountComputers();
  setComputerQuotaCheck(() => false);
}

function applyQuota(): void {
  const allowedAccount = accountId;
  const allowedTurns = turns;
  setComputerQuotaCheck((id) => id === allowedAccount && allowedTurns > 0);
}

export async function refreshAccountComputer(override?: {
  token?: string;
  botIds?: readonly string[];
  payOrigin?: string;
  fetch?: typeof fetch;
}): Promise<{ accountId: string; turns: number } | null> {
  const source = read?.() ?? { token: "", botIds: [] as readonly string[] };
  const token = override?.token ?? source.token;
  const botIds = override?.botIds ?? source.botIds;
  const origin = override?.payOrigin ?? payOrigin;
  const fetchUsed = override?.fetch ?? fetchImpl;
  if (!token) {
    closeQuota();
    return null;
  }
  try {
    const me = await fetchLingqituMe(origin, token, fetchUsed);
    if (!me.ok) {
      closeQuota();
      return null;
    }
    const board = await fetchLingqituBoard(origin, token, fetchUsed);
    accountId = me.accountId;
    turns = board?.quota.turns ?? 0;
    shareAccountComputer(accountId, botIds);
    applyQuota();
    return { accountId, turns };
  } catch {
    closeQuota();
    return null;
  }
}

/** The desktop server calls this once it can see the session and the bot list. */
export function installAccountComputerSync(source: () => Source, options?: { payOrigin?: string; fetch?: typeof fetch }): () => void {
  read = source;
  if (options?.payOrigin) payOrigin = options.payOrigin;
  if (options?.fetch) fetchImpl = options.fetch;
  setComputerBootCheck(() => refreshAccountComputer().then(() => undefined));
  const stop = onLingqituSessionChange(() => { void refreshAccountComputer(); });
  void refreshAccountComputer();
  installComputerUseDecider();
  return stop;
}
