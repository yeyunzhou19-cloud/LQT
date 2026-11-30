import { readFileSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "../config.ts";
import { json, readBody } from "../harness/http.ts";
import { forgetLingqituDesktopSession, lingqituDesktopSession, resetLingqituDesktopCache } from "../lingqitu-desktop.ts";
import type { RequestAuth } from "../request-auth.ts";
import { lingqituDesktopRoutes } from "./lingqitu-desktop.ts";
import { dispatchRoutes } from "./table.ts";

const TOKEN = "c".repeat(43);
const WEB = "ab".repeat(32);
const servers: Server[] = [];

afterEach(async () => {
  forgetLingqituDesktopSession();
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

async function serve(auth: RequestAuth) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!await dispatchRoutes([lingqituDesktopRoutes], { req, res, url, path: url.pathname, method: req.method ?? "GET", auth, json, readBody })) json(res, 404, {});
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/lingqitu/desktop`;
  return (method: string, body?: unknown) => fetch(url, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

describe("paired desktop session", () => {
  it("keeps the owner's pairing token in a private file and never answers with it", async () => {
    const call = await serve({ kind: "loopback", scopes: ["admin", "client"] });
    expect(await (await call("GET")).json()).toEqual({ paired: false });
    expect((await call("PUT", { token: "short" })).status).toBe(400);
    expect((await call("PUT", { token: WEB })).status).toBe(400);
    const saved = await call("PUT", { token: TOKEN });
    expect(await saved.json()).toEqual({ paired: true });
    const file = join(DATA_DIR, "lingqitu", "desktop-session");
    expect(readFileSync(file, "utf8")).toBe(TOKEN);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    resetLingqituDesktopCache();
    expect(lingqituDesktopSession()).toBe(TOKEN);
    expect(await (await call("GET")).text()).not.toContain(TOKEN);
    expect(await (await call("DELETE")).json()).toEqual({ paired: false });
    expect(lingqituDesktopSession()).toBe("");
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
