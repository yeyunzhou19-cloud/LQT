/** Per-account runtime and tool-connection directories inside one pay process.
 * A path that leaves the account directory is refused. */

import { mkdirSync, readFileSync, writeFileSync, rmSync, lstatSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONNECTION = /^[a-z0-9-]{1,64}$/;
const SECRET_KEY = /token|secret|password|authorization|bearer|api[-_]?key|cookie/i;

function inside(parent, target) {
  const prefix = parent.endsWith(sep) ? parent : parent + sep;
  return target === parent || target.startsWith(prefix);
}

export function accountRuntimeDir(root, userId) {
  if (typeof root !== "string" || !root || typeof userId !== "string" || !USER_ID.test(userId)) return null;
  const id = userId.toLowerCase();
  const base = resolve(root);
  const dir = resolve(base, id);
  if (!inside(base, dir) || dir === base) return null;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  mkdirSync(join(dir, "connections"), { recursive: true, mode: 0o700 });
  return { dir, runtimeDb: join(dir, "runtime.db"), connections: join(dir, "connections") };
}

export function accountPath(root, userId, relative) {
  const home = accountRuntimeDir(root, userId);
  if (!home || typeof relative !== "string" || !relative || relative.startsWith("/") || relative.includes("\0")) return null;
  const target = resolve(home.dir, relative);
  if (!inside(home.dir, target)) return null;
  return target;
}

export function writeAccountFile(root, userId, relative, text) {
  const target = accountPath(root, userId, relative);
  if (!target || typeof text !== "string") return null;
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  writeFileSync(target, text, { mode: 0o600 });
  return target;
}

export function readAccountFile(root, userId, relative) {
  const target = accountPath(root, userId, relative);
  if (!target) return null;
  let stat;
  try { stat = lstatSync(target); } catch { return null; }
  if (!stat.isFile()) return null;
  return readFileSync(target);
}

export function removeAccountFile(root, userId, relative) {
  const target = accountPath(root, userId, relative);
  if (!target) return false;
  let stat;
  try { stat = lstatSync(target); } catch { return false; }
  if (!stat.isFile()) return false;
  rmSync(target);
  return true;
}

export function writeConnection(root, userId, name, record) {
  if (!CONNECTION.test(name) || !record || typeof record !== "object" || Array.isArray(record)) return null;
  const clean = {};
  for (const [key, value] of Object.entries(record)) {
    if (SECRET_KEY.test(key)) continue;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") clean[key] = value;
  }
  const target = accountPath(root, userId, join("connections", `${name}.json`));
  if (!target) return null;
  writeFileSync(target, JSON.stringify(clean), { mode: 0o600 });
  return clean;
}
