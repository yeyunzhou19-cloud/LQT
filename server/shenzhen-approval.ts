import { LINGQITU_SITE_ORIGIN } from "../shared/lingqitu-service.ts";
import { lingqituSession } from "./lingqitu-session.ts";
import type { NodCategory } from "./nod-scope.ts";

/** Writes who, when, and which category after the person has confirmed. The body is the category and confirm: true. Shenzhen already knows who from the session. */
export function recordShenzhenNod(
  category: NodCategory,
  deps: { fetch?: typeof fetch; session?: () => string; origin?: string } = {},
): void {
  const token = (deps.session ?? lingqituSession)();
  if (!token) return;
  const origin = deps.origin ?? LINGQITU_SITE_ORIGIN;
  void (deps.fetch ?? fetch)(`${origin}/api/approvals`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ category, confirm: true }),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  }).catch(() => undefined);
}
