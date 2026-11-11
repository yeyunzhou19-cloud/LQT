import { forgetLingqituSession, lingqituSession, saveLingqituSession } from "../lingqitu-session.ts";
import { PASS, type RouteHandler } from "./table.ts";

const PATH = "/api/lingqitu/session";

export const lingqituSessionRoutes: RouteHandler = async ({ req, res, path, method, auth, json, readBody }) => {
  if (path !== PATH) return PASS;
  const owner = auth.scopes.includes("admin") && (auth.kind === "session" || (!auth.companionDevice && auth.trust !== "service"));
  if (!owner) return json(res, 403, { error: "only this computer's owner may hold the 灵启途 sign-in" });
  res.setHeader("cache-control", "no-store");
  if (method === "GET") return json(res, 200, { signedIn: Boolean(lingqituSession()) });
  if (method === "DELETE") {
    forgetLingqituSession();
    return json(res, 200, { signedIn: false });
  }
  if (method !== "PUT") return json(res, 405, { error: "method not allowed" });
  const body = await readBody(req, 1024);
  const token = body && typeof body === "object" && !Array.isArray(body) ? (body as { token?: unknown }).token : undefined;
  if (typeof token !== "string" || !saveLingqituSession(token)) return json(res, 400, { error: "token must be a 灵启途 session" });
  return json(res, 200, { signedIn: true });
};
