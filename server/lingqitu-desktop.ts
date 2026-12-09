// The paired desktop's company-cloud token, held by this computer's server.
// The file is the owner's only (0600). No route answers with the token: a bot's shell can reach loopback.
// A web session is not a desktop token and is not stored here.
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { desktopSessionToken, resetDesktopEvidence } from "../commercial/desktop-evidence.mjs";
import { DATA_DIR } from "./config.ts";

const listeners = new Set<() => void>();
let cached: string | undefined;

const desktopFile = () => join(DATA_DIR, "lingqitu", "desktop-session");

export function lingqituDesktopSession(): string {
  if (cached === undefined) {
    try { cached = desktopSessionToken(readFileSync(desktopFile(), "utf8").trim()); } catch { cached = ""; }
  }
  return cached ?? "";
}

function changed(next: string): void {
  if (next === cached) return;
  cached = next;
  resetDesktopEvidence();
  for (const listener of listeners) listener();
}

export function onLingqituDesktopSessionChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** False for anything that is not a paired desktop token. A web session is refused. */
export function saveLingqituDesktopSession(token: string): boolean {
  const session = desktopSessionToken(token);
  if (!session) return false;
  const file = desktopFile();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, session, { mode: 0o600 });
  chmodSync(file, 0o600);
  changed(session);
  return true;
}

export function forgetLingqituDesktopSession(): void {
  rmSync(desktopFile(), { force: true });
  changed("");
}

export function resetLingqituDesktopCache(): void {
  cached = undefined;
}
