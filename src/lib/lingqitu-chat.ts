import {
  LINGQITU_LOCAL_US_ORIGIN,
  LINGQITU_US_ORIGIN,
  lingqituChatBody,
  lingqituSessionToken,
  openLingqituTask,
  takeLingqituDelta,
  type LingqituChatTurn,
} from "../../shared/lingqitu-service";

export function lingqituPayOrigin(): string {
  return import.meta.env.DEV ? "http://127.0.0.1:8787" : "https://vgyryo.com";
}

export function lingqituUsOrigin(): string {
  return import.meta.env.DEV ? LINGQITU_LOCAL_US_ORIGIN : LINGQITU_US_ORIGIN;
}

const SESSION_KEY = "lingqitu.session";
const TOKEN = /^[a-f0-9]{64}$/i;

export function readLingqituSession(): string {
  try {
    const value = localStorage.getItem(SESSION_KEY) ?? "";
    return TOKEN.test(value) ? value.toLowerCase() : "";
  } catch {
    return "";
  }
}

export function rememberLingqituSession(token: string): void {
  localStorage.setItem(SESSION_KEY, token.toLowerCase());
}

async function readChat(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return takeLingqituDelta(await response.text());
  const decoder = new TextDecoder();
  let buffer = "";
  let spoken = "";
  for (;;) {
    const step = await reader.read();
    buffer += decoder.decode(step.value ?? new Uint8Array(), { stream: !step.done });
    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop() ?? "";
    for (const part of parts) spoken += takeLingqituDelta(part);
    if (step.done) break;
  }
  if (buffer.trim()) spoken += takeLingqituDelta(buffer);
  return spoken.trim();
}

/** Shenzhen opens the task. The US gateway is called only after that task exists. */
export async function completeLingqituChat(
  turns: readonly LingqituChatTurn[],
): Promise<{ ok: true; text: string } | { ok: false; message: string }> {
  const token = readLingqituSession();
  const session = lingqituSessionToken(token);
  if (!session) return { ok: false, message: "网络错误，稍后重试" };
  const opened = await openLingqituTask(lingqituPayOrigin(), session, turns).catch(() => null);
  if (!opened?.ok || !opened.taskId) return { ok: false, message: opened?.message || "网络错误，稍后重试" };
  let spoken = "";
  try {
    const response = await fetch(`${lingqituUsOrigin()}/api/chat`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream, application/json",
        authorization: `Bearer ${session}`,
      },
      body: lingqituChatBody(session, turns, opened.taskId),
    });
    if (response.ok) spoken = await readChat(response);
  } catch {
    spoken = "";
  }
  await fetch(`${lingqituPayOrigin()}/api/cloud/tasks/${encodeURIComponent(opened.taskId)}/settle`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${session}` },
    body: JSON.stringify(spoken ? { text: spoken } : { error: "网络错误，稍后重试" }),
  }).catch(() => undefined);
  return spoken ? { ok: true, text: spoken } : { ok: false, message: "网络错误，稍后重试" };
}
