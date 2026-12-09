import { readFileSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "../config.ts";
import { json, readBody } from "../harness/http.ts";
import { lingqituSession, onLingqituSessionChange, resetLingqituSessionCache } from "../lingqitu-session.ts";
import type { RequestAuth } from "../request-auth.ts";
import { lingqituSessionRoutes } from "./lingqitu-session.ts";
import { dispatchRoutes } from "./table.ts";

const TOKEN = "b".repeat(64);
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

async function serve(auth: RequestAuth) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!await dispatchRoutes([lingqituSessionRoutes], { req, res, url, path: url.pathname, method: req.method ?? "GET", auth, json, readBody })) json(res, 404, {});
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/lingqitu/session`;
  return (method: string, body?: unknown) => fetch(url, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

describe("灵启途 session route", () => {
  it("keeps the owner's session in a private file and never answers with it", async () => {
    const call = await serve({ kind: "loopback", scopes: ["admin", "client"] });
    let changes = 0;
    const stop = onLingqituSessionChange(() => { changes += 1; });
    try {
      expect(await (await call("GET")).json()).toEqual({ signedIn: false });
      expect((await call("PUT", { token: "short" })).status).toBe(400);
      const saved = await call("PUT", { token: TOKEN });
      expect(await saved.json()).toEqual({ signedIn: true });
      const file = join(DATA_DIR, "lingqitu", "session");
      expect(readFileSync(file, "utf8")).toBe(TOKEN);
      if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
      resetLingqituSessionCache();
      expect(lingqituSession()).toBe(TOKEN);
      expect(await (await call("GET")).text()).not.toContain(TOKEN);
      expect(await (await call("DELETE")).json()).toEqual({ signedIn: false });
      expect(lingqituSession()).toBe("");
      expect(changes).toBe(2);
    } finally { stop(); }
  });

  it.each<[string, RequestAuth]>([
    ["a phone", { kind: "loopback", scopes: ["admin", "client"], companionDevice: "phone-1" }],
    ["a shared server's shell", { kind: "loopback", scopes: ["client"], trust: "service" }],
    ["a signed-in browser without admin", { kind: "session", via: "cookie", scopes: ["client"], session: {} } as unknown as RequestAuth],
  ])("refuses %s", async (_who, auth) => {
    const call = await serve(auth);
    expect((await call("PUT", { token: TOKEN })).status).toBe(403);
    expect((await call("GET")).status).toBe(403);
  });
});
