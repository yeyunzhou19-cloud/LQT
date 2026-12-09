import { accountComputerFrame } from "../../shared/account-computer";
import { lingqituPayOrigin, readLingqituSession } from "./lingqitu-chat";

const DESKTOP_KEY = "lingqitu.desktopId";
const DESKTOP_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function readAccountDesktopId(storage?: Pick<Storage, "getItem">): string {
  try {
    const box = storage ?? globalThis.localStorage;
    const value = box?.getItem(DESKTOP_KEY) ?? "";
    return /^dsk_[a-f0-9]{16}$/.test(value) ? value : "";
  } catch {
    return "";
  }
}

export function rememberAccountDesktopId(id: string, storage: Pick<Storage, "setItem"> = localStorage): void {
  storage.setItem(DESKTOP_KEY, id);
}

async function readJson(response: Response): Promise<Record<string, unknown> | null> {
  try { return await response.json() as Record<string, unknown>; } catch { return null; }
}

const FRAME_TOKEN = /^[A-Za-z0-9_-]{16,128}$/;
const DESKTOP_ID = /^dsk_[a-f0-9]{16}$/;

async function holdDesktopToken(token: string, localFetch: typeof fetch): Promise<void> {
  if (!DESKTOP_TOKEN.test(token)) return;
  await localFetch("/api/lingqitu/desktop", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  }).catch(() => undefined);
}

/** `missing` only when this computer answers that it has no pairing token. A failed read does not rotate the desktop. */
async function desktopHeld(localFetch: typeof fetch): Promise<"held" | "missing" | "unknown"> {
  try {
    const response = await localFetch("/api/lingqitu/desktop", { method: "GET", headers: { accept: "application/json" } });
    if (!response.ok) return "unknown";
    const body = await readJson(response);
    if (body?.paired === true) return "held";
    if (body?.paired === false) return "missing";
    return "unknown";
  } catch {
    return "unknown";
  }
}

/** Pair this desktop if it has none, then open the domestic computer.
 * An empty balance returns null and does not wake it. This path does not call the US desktop route.
 * `usOrigin` is accepted and ignored so an older caller can still name the backup. */
export async function openAccountComputerFrame({
  session = readLingqituSession(),
  payOrigin = lingqituPayOrigin(),
  fetchImpl = fetch,
  storage = localStorage,
  localFetch = fetch,
}: {
  session?: string;
  payOrigin?: string;
  usOrigin?: string;
  fetchImpl?: typeof fetch;
  storage?: Pick<Storage, "getItem" | "setItem">;
  localFetch?: typeof fetch;
} = {}): Promise<string | null> {
  if (!session) return null;
  const headers = { authorization: `Bearer ${session}`, accept: "application/json", "content-type": "application/json" };
  let desktopId = readAccountDesktopId(storage);
  if (!desktopId) {
    const paired = await fetchImpl(`${payOrigin}/api/cloud/desktops`, { method: "POST", headers, body: "{}" });
    const body = await readJson(paired);
    const id = body?.desktop && typeof body.desktop === "object" ? (body.desktop as { id?: unknown }).id : "";
    const pairedToken = typeof body?.token === "string" ? body.token : "";
    if (!paired.ok || typeof id !== "string") return null;
    desktopId = id;
    rememberAccountDesktopId(id, storage);
    await holdDesktopToken(pairedToken, localFetch);
  } else if (await desktopHeld(localFetch) === "missing") {
    const repaired = await fetchImpl(`${payOrigin}/api/cloud/desktops/${desktopId}/repair`, { method: "POST", headers, body: "{}" });
    const body = await readJson(repaired);
    const id = body?.desktop && typeof body.desktop === "object" ? (body.desktop as { id?: unknown }).id : "";
    const pairedToken = typeof body?.token === "string" ? body.token : "";
    if (repaired.ok && typeof id === "string" && DESKTOP_ID.test(id)) {
      desktopId = id;
      rememberAccountDesktopId(id, storage);
      await holdDesktopToken(pairedToken, localFetch);
    }
  }
  const screen = await fetchImpl(`${payOrigin}/api/cloud/computer/open`, {
    method: "POST", headers, body: JSON.stringify({ desktopId }),
  });
  const signed = await readJson(screen);
  if (screen.status === 402) return null;
  if (screen.status === 404) {
    try { storage.setItem(DESKTOP_KEY, ""); } catch { /* a storage that cannot forget the id keeps the next attempt on it */ }
    return null;
  }
  const frame = signed?.frame;
  const path = frame && typeof frame === "object" ? (frame as { path?: unknown }).path : "";
  const token = frame && typeof frame === "object" ? (frame as { token?: unknown }).token : "";
  if (!screen.ok || path !== "/computer" || typeof token !== "string" || !FRAME_TOKEN.test(token)) return null;
  return accountComputerFrame(`${payOrigin.replace(/\/$/, "")}/computer#${token}`);
}
