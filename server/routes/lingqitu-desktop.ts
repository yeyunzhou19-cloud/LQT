import { forgetLingqituDesktopSession, lingqituDesktopSession, saveLingqituDesktopSession } from "../lingqitu-desktop.ts";
import { PASS, type RouteHandler } from "./table.ts";

const PATH = "/api/lingqitu/desktop";

export const lingqituDesktopRoutes: RouteHandler = async ({ req, res, path, method, auth, json, readBody }) => {
  if (path !== PATH) return PASS;
  const owner = auth.scopes.includes("admin") && (auth.kind === "session" || (!auth.companionDevice && auth.trust !== "service"));
  if (!owner) return json(res, 403, { error: "only this computer's owner may hold the paired desktop session" });
  res.setHeader("cache-control", "no-store");
  if (method === "GET") return json(res, 200, { paired: Boolean(lingqituDesktopSession()) });
  if (method === "DELETE") {
    forgetLingqituDesktopSession();
    return json(res, 200, { paired: false });
  }
  if (method !== "PUT") return json(res, 405, { error: "method not allowed" });
  const body = await readBody(req, 1024);
  const token = body && typeof body === "object" && !Array.isArray(body) ? (body as { token?: unknown }).token : undefined;
  if (typeof token !== "string" || !saveLingqituDesktopSession(token)) return json(res, 400, { error: "token must be a paired desktop session" });
  return json(res, 200, { paired: true });
};
