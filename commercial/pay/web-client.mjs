/** The web and mobile-browser client served by the Shenzhen pay process.
 * The files are the allowlisted pages under site/public/app. A cross-origin
 * request receives CORS headers only when its origin is http on 127.0.0.1
 * or localhost. */

import { readFileSync } from "node:fs";

const FILES = {
  "/app/": ["index.html", "text/html; charset=utf-8"],
  "/app/index.html": ["index.html", "text/html; charset=utf-8"],
  "/app/pay.js": ["pay.js", "text/javascript; charset=utf-8"],
  "/app/own-engine.js": ["own-engine.js", "text/javascript; charset=utf-8"],
  "/app/client.js": ["client.js", "text/javascript; charset=utf-8"],
  "/app/catalog.js": ["catalog.js", "text/javascript; charset=utf-8"],
  "/app/goals.js": ["goals.js", "text/javascript; charset=utf-8"],
  "/app/dispatch.js": ["dispatch.js", "text/javascript; charset=utf-8"],
  "/app/memory.js": ["memory.js", "text/javascript; charset=utf-8"],
  "/app/activity.js": ["activity.js", "text/javascript; charset=utf-8"],
};

function load(name) {
  try {
    return readFileSync(new URL(`../../site/public/app/${name}`, import.meta.url));
  } catch {
    return null;
  }
}

const cache = new Map();
for (const name of new Set(Object.values(FILES).map((row) => row[0]))) {
  const body = load(name);
  if (body) cache.set(name, body);
}

export function readWebClient(path) {
  const row = FILES[path];
  if (!row) return null;
  const body = cache.get(row[0]);
  if (!body) return null;
  return { type: row[1], body };
}

/** CORS for a local page. A live origin, including vgyryo.com, is same-origin and gets nothing here. */
export function loopbackCorsHeaders(origin) {
  if (typeof origin !== "string" || !origin || origin.length > 200) return null;
  let url;
  try { url = new URL(origin); } catch { return null; }
  const loopback = url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
  if (!loopback || url.username || url.password) return null;
  return {
    "access-control-allow-origin": url.origin,
    "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
    "access-control-allow-headers": "authorization, content-type, accept",
    "access-control-max-age": "600",
    vary: "origin",
  };
}
