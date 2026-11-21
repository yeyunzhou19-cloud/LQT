import { LOCAL_SCREENSHOT_NOTICE, UNPAID_LOCAL } from "../../shared/local-execution";
import { lingqituPayOrigin, readLingqituSession } from "./lingqitu-chat";
import { rememberLocalComputerNod, requestLocalComputerNod } from "./local-computer-nod";

const SESSION = /^[a-f0-9]{64}$/i;
const NETWORK = "网络错误，稍后重试";

export interface LocalExecutionPermit {
  ok: boolean;
  paid: boolean;
  enabled: boolean;
  notice: string;
  message?: string;
}

function payOriginOf(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { return ""; }
  const local = url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost") && url.port === "8787";
  const live = url.protocol === "https:" && url.hostname === "vgyryo.com" && url.port === "";
  if ((!local && !live) || url.username || url.password || url.pathname !== "/") return "";
  return url.origin;
}

function sessionOf(value: string): string {
  return SESSION.test(value) ? value.toLowerCase() : "";
}

async function askAccount(fetchImpl: typeof fetch, origin: string, session: string, confirm: boolean): Promise<Record<string, unknown> | null> {
  try {
    const response = await fetchImpl(`${origin}/api/cloud/local-computer`, {
      method: confirm ? "POST" : "GET",
      headers: { accept: "application/json", authorization: `Bearer ${session}`, ...(confirm ? { "content-type": "application/json" } : {}) },
      body: confirm ? JSON.stringify({ confirm: true }) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(8_000),
    });
    const body = await response.json() as Record<string, unknown>;
    return body && typeof body === "object" ? body : null;
  } catch {
    return null;
  }
}

function permitOf(body: Record<string, unknown> | null, fallback: string): LocalExecutionPermit {
  const notice = typeof body?.notice === "string" && body.notice ? body.notice : LOCAL_SCREENSHOT_NOTICE;
  const paid = body?.paid === true;
  const enabled = body?.enabled === true && paid;
  const message = typeof body?.message === "string" && body.message ? body.message : fallback;
  return { ok: enabled, paid, enabled, notice, ...(enabled ? {} : { message }) };
}

/** No 灵启途 session leaves the desktop nod as it was. A session stays off until the account is paid and confirms. */
export async function allowLocalExecutionTurnOn(deps: {
  session?: string;
  payOrigin?: string;
  fetchImpl?: typeof fetch;
  ask?: () => Promise<boolean>;
  remember?: () => void;
} = {}): Promise<LocalExecutionPermit> {
  const notice = LOCAL_SCREENSHOT_NOTICE;
  const ask = deps.ask ?? requestLocalComputerNod;
  const remember = deps.remember ?? rememberLocalComputerNod;
  const session = sessionOf(deps.session ?? readLingqituSession());
  if (!session) {
    if (!(await ask())) return { ok: false, paid: false, enabled: false, notice };
    remember();
    return { ok: true, paid: false, enabled: true, notice };
  }
  const origin = payOriginOf(deps.payOrigin ?? lingqituPayOrigin());
  const fetchImpl = deps.fetchImpl ?? fetch;
  if (!origin) return { ok: false, paid: false, enabled: false, notice, message: NETWORK };
  const preview = await askAccount(fetchImpl, origin, session, false);
  if (!preview || preview.paid !== true) {
    return permitOf(preview, preview ? UNPAID_LOCAL : NETWORK);
  }
  if (!(await ask())) return { ok: false, paid: true, enabled: false, notice: typeof preview.notice === "string" ? preview.notice : notice };
  const done = await askAccount(fetchImpl, origin, session, true);
  if (!done || done.enabled !== true) return permitOf(done, UNPAID_LOCAL);
  remember();
  return { ok: true, paid: true, enabled: true, notice: typeof done.notice === "string" ? done.notice : notice };
}
