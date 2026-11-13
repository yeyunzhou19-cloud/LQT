import { accountComputerFrame } from "../../shared/account-computer";
import { lingqituComputerDesktopUrl } from "../../shared/lingqitu-service";
import { lingqituPayOrigin, lingqituUsOrigin, readLingqituSession } from "./lingqitu-chat";

const DESKTOP_KEY = "lingqitu.desktopId";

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

/** Pair this desktop if it has none, then open the US picture with a Shenzhen screen pass.
 * An empty balance returns null and does not ask the US host to boot. */
export async function openAccountComputerFrame({
  session = readLingqituSession(),
  payOrigin = lingqituPayOrigin(),
  usOrigin = lingqituUsOrigin(),
  fetchImpl = fetch,
  storage = localStorage,
}: {
  session?: string;
  payOrigin?: string;
  usOrigin?: string;
  fetchImpl?: typeof fetch;
  storage?: Pick<Storage, "getItem" | "setItem">;
} = {}): Promise<string | null> {
  if (!session) return null;
  const headers = { authorization: `Bearer ${session}`, accept: "application/json", "content-type": "application/json" };
  let desktopId = readAccountDesktopId(storage);
  if (!desktopId) {
    const paired = await fetchImpl(`${payOrigin}/api/cloud/desktops`, { method: "POST", headers, body: "{}" });
    const body = await readJson(paired);
    const id = body?.desktop && typeof body.desktop === "object" ? (body.desktop as { id?: unknown }).id : "";
    if (!paired.ok || typeof id !== "string") return null;
    desktopId = id;
    rememberAccountDesktopId(id, storage);
  }
  const screen = await fetchImpl(`${payOrigin}/api/cloud/computer/screen`, {
    method: "POST", headers, body: JSON.stringify({ desktopId }),
  });
  const signed = await readJson(screen);
  if (screen.status === 402) return null;
  if (screen.status === 404) {
    try { storage.setItem(DESKTOP_KEY, ""); } catch { /* a storage that cannot forget the id keeps the next attempt on it */ }
    return null;
  }
  if (!screen.ok || typeof signed?.pass !== "string") return null;
  const opened = await fetchImpl(lingqituComputerDesktopUrl(usOrigin), {
    headers: { authorization: `Bearer ${signed.pass}`, accept: "application/json" },
  });
  const frame = await readJson(opened);
  if (!opened.ok || typeof frame?.url !== "string") return null;
  return accountComputerFrame(frame.url);
}
