// The person's Shenzhen session, held by this computer's server so a turn can open its quota task while the window is
// closed. The file is the owner's only (0600) and no route ever answers with the token: a bot's shell can reach loopback.
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { lingqituSessionToken } from "../shared/lingqitu-service.ts";
import { DATA_DIR } from "./config.ts";

const listeners = new Set<() => void>();
let cached: string | undefined;

const sessionFile = () => join(DATA_DIR, "lingqitu", "session");

export function lingqituSession(): string {
  if (cached === undefined) {
    try { cached = lingqituSessionToken(readFileSync(sessionFile(), "utf8").trim()); } catch { cached = ""; }
  }
  return cached;
}

function changed(next: string): void {
  if (next === cached) return;
  cached = next;
  for (const listener of listeners) listener();
}

/** False for anything that is not a 64-hex session token. */
export function saveLingqituSession(token: string): boolean {
  const session = lingqituSessionToken(token);
  if (!session) return false;
  const file = sessionFile();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, session, { mode: 0o600 });
  chmodSync(file, 0o600);
  changed(session);
  return true;
}

export function forgetLingqituSession(): void {
  rmSync(sessionFile(), { force: true });
  changed("");
}

export function onLingqituSessionChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resetLingqituSessionCache(): void {
  cached = undefined;
}
