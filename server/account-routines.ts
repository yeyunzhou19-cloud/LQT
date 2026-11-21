/** Routines leave this laptop when the account computer is the schedule.
 * The issue is the routine itself (its text and when it runs), not a conversation and not a screenshot.
 * The default computer is the domestic one on the pay origin. A control URL is the backup host.
 * If the account computer does not accept it, this process does not run it. */

import { LINGQITU_SITE_ORIGIN } from "../shared/lingqitu-service.ts";
import { lingqituSession } from "./lingqitu-session.ts";
import type { Routine, RoutineSchedule } from "./routines.ts";

export interface AccountRoutineIssue {
  id: string;
  name: string;
  prompt: string;
  botId: string;
  enabled: boolean;
  schedule: RoutineSchedule;
  nextRunAt: number | null;
  runOn: "cloud";
}

/** True once this process should stop being the scheduler. */
export function accountComputerSchedulesRoutines(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.LINGQITU_ACCOUNT_COMPUTER_ROUTINES === "1" || Boolean(env.LINGQITU_ROUTINE_CONTROL_URL);
}

/** What the account computer needs in order to run the routine there. Local paths and thread ids stay here. */
export function routineIssue(routines: readonly Pick<Routine, "id" | "name" | "prompt" | "botId" | "enabled" | "schedule" | "nextRunAt">[]): AccountRoutineIssue[] {
  return routines.map((routine) => ({
    id: routine.id,
    name: routine.name,
    prompt: routine.prompt,
    botId: routine.botId,
    enabled: routine.enabled,
    schedule: routine.schedule,
    nextRunAt: routine.nextRunAt,
    runOn: "cloud",
  }));
}

async function accountId(origin: string, token: string, fetchImpl: typeof fetch): Promise<string> {
  const response = await fetchImpl(`${origin}/api/auth/me`, {
    headers: { authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return "";
  const body = await response.json().catch(() => null) as { user?: { id?: unknown } } | null;
  return typeof body?.user?.id === "string" ? body.user.id : "";
}

function domesticPayOrigin(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { return ""; }
  const local = url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
  const live = url.protocol === "https:" && url.hostname === "vgyryo.com" && url.port === "";
  if ((!local && !live) || url.username || url.password) return "";
  return url.origin;
}

/** Posts the issue to the account computer.
 * With a control URL and token, the backup host receives it.
 * Otherwise the domestic computer receives it on the pay origin, and the US desktop route is not called.
 * False when it is not configured or the computer does not accept it. */
export async function issueAccountRoutines(
  routines: readonly Pick<Routine, "id" | "name" | "prompt" | "botId" | "enabled" | "schedule" | "nextRunAt">[],
  deps: { env?: NodeJS.ProcessEnv; fetch?: typeof fetch; session?: () => string; origin?: string; account?: string } = {},
): Promise<boolean> {
  const env = deps.env ?? process.env;
  const url = env.LINGQITU_ROUTINE_CONTROL_URL || "";
  const token = env.LINGQITU_ROUTINE_TOKEN || "";
  const fetchImpl = deps.fetch ?? fetch;
  const session = (deps.session ?? lingqituSession)();
  const payOrigin = deps.origin ?? (env.LINGQITU_PAY_ORIGIN || LINGQITU_SITE_ORIGIN);
  if (url && token) {
    const account = deps.account || (session ? await accountId(payOrigin, session, fetchImpl).catch(() => "") : "");
    if (!account) return false;
    const response = await fetchImpl(url, {
      method: "PUT",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ accountId: account, routines: routineIssue(routines) }),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    return Boolean(response?.ok);
  }
  if (env.LINGQITU_ACCOUNT_COMPUTER_ROUTINES !== "1") return false;
  const origin = domesticPayOrigin(payOrigin);
  if (!origin || !session) return false;
  const response = await fetchImpl(`${origin}/api/cloud/computer/routines`, {
    method: "PUT",
    headers: { authorization: `Bearer ${session}`, "content-type": "application/json" },
    body: JSON.stringify({ routines: routineIssue(routines) }),
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  return Boolean(response?.ok);
}
