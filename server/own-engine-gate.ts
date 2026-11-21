import { UNPAID_ENGINE } from "../shared/payment-gate.ts";
import { lingqituSession } from "./lingqitu-session.ts";

const LIVE_PAY = "https://vgyryo.com";
const LOCAL_PAY = "http://127.0.0.1:8787";

/** Shenzhen account origin for the gate. Only the published live host and the local sidecar are accepted. */
export function payOriginForGate(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.LINGQITU_PAY_ORIGIN;
  if (value === LOCAL_PAY || value === "http://localhost:8787") return LOCAL_PAY;
  return LIVE_PAY;
}

const OWN_ENGINE_PATHS = new Set([
  "/api/instances/openai-compat",
  "/api/instances/claude-endpoint",
  "/api/instances/codex-endpoint",
  "/api/instances/claude-accounts",
  "/api/instances/chatgpt-accounts",
]);

/** Custom provider, own-account, install, and sign-in writes. Reads stay open. */
export function isOwnEngineConnect(method: string, path: string): boolean {
  if (method === "GET" || method === "HEAD") return false;
  if (OWN_ENGINE_PATHS.has(path)) return true;
  return /^\/api\/instances\/[\w.-]+\/(?:(?:claude|codex)-endpoint|auth\/start|auth\/complete|install)$/.test(path);
}

export interface OwnEngineRefusal {
  status: number;
  body: { error: string };
}

/**
 * A signed-in Shenzhen account that the account service does not mark paid cannot save an own engine.
 * No session is this computer without the commercial sign-in; that path is unchanged.
 * The account service must say `allowed: true`. Anything else, including it being unreachable, refuses.
 */
export async function unpaidOwnEngineRefusal(deps: {
  session?: string;
  origin?: string;
  fetchImpl?: typeof fetch;
} = {}): Promise<OwnEngineRefusal | null> {
  const session = deps.session ?? lingqituSession();
  if (!session) return null;
  const origin = deps.origin ?? payOriginForGate();
  try {
    const response = await (deps.fetchImpl ?? fetch)(`${origin}/api/cloud/engines`, {
      headers: { accept: "application/json", authorization: `Bearer ${session}` },
      signal: AbortSignal.timeout(8_000),
    });
    const body = await response.json() as { allowed?: unknown };
    if (body && typeof body === "object" && body.allowed === true) return null;
  } catch {
    // Fail closed: a missing or refused answer is not a paid account.
  }
  return { status: 402, body: { error: UNPAID_ENGINE } };
}
