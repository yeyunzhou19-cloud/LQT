import {
  lingqituChatBody,
  lingqituCloudRunUrl,
  lingqituDirectChatUrl,
  lingqituSessionToken,
  lingqituTaskUrl,
  openLingqituTask,
  type LingqituChatTurn,
} from "../../shared/lingqitu-service";
import { messageFromBody, publicHostError, readChatCompletion } from "../../shared/chat-completion-text";

export function lingqituPayOrigin(): string {
  return import.meta.env.DEV ? "http://127.0.0.1:8787" : "https://vgyryo.com";
}

export function lingqituUsOrigin(): string {
  return import.meta.env.DEV ? "http://127.0.0.1:8788" : "https://us.vgyryo.com";
}

const SESSION_KEY = "lingqitu.session";
const CLIENT_KEY = "lingqitu.clientId";
const USER_KEY = "lingqitu.userId";
const ORDER_KEY = "lingqitu.orderId";
const TOKEN = /^[a-f0-9]{64}$/i;
const CLIENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const USER_ID = /^[A-Za-z0-9_-]{1,80}$/;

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
  handLingqituSessionToServer(token.toLowerCase());
}

/** The harness asks Shenzhen for each model call's pass itself, so it keeps its own copy of the session. */
export function handLingqituSessionToServer(token = readLingqituSession()): void {
  if (!TOKEN.test(token)) return;
  void fetch("/api/lingqitu/session", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  }).catch(() => undefined);
}

export function rememberLingqituUserId(accountId: string): void {
  if (USER_ID.test(accountId)) localStorage.setItem(USER_KEY, accountId);
}

export function readLingqituUserId(): string {
  try {
    const stored = localStorage.getItem(USER_KEY) ?? "";
    return USER_ID.test(stored) ? stored : "";
  } catch {
    return "";
  }
}

export function readLingqituClientId(): string {
  try {
    const stored = localStorage.getItem(CLIENT_KEY) ?? "";
    if (CLIENT_ID.test(stored)) return stored;
    const next = crypto.randomUUID();
    localStorage.setItem(CLIENT_KEY, next);
    return next;
  } catch {
    return "lingqitu";
  }
}

export function rememberLingqituOrder(orderId: string): void {
  localStorage.setItem(ORDER_KEY, orderId);
}

export function readLingqituOrder(): string {
  try {
    return localStorage.getItem(ORDER_KEY) ?? "";
  } catch {
    return "";
  }
}

async function settle(payOrigin: string, session: string, taskId: string, spoken: string): Promise<void> {
  await fetch(lingqituTaskUrl(taskId, "settle", payOrigin), {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${session}` },
    body: JSON.stringify(spoken ? { text: spoken } : { error: "网络错误，稍后重试" }),
  }).catch(() => undefined);
}

/** Shenzhen opens the quota task. The completion itself is posted only to the US host. */
export async function completeLingqituChat(
  turns: readonly LingqituChatTurn[],
): Promise<{ ok: true; text: string } | { ok: false; message: string }> {
  const session = lingqituSessionToken(readLingqituSession());
  if (!session) return { ok: false, message: "网络错误，稍后重试" };
  const pay = lingqituPayOrigin();
  let chatUrl: string;
  try { chatUrl = lingqituDirectChatUrl(lingqituUsOrigin()); } catch { return { ok: false, message: "网络错误，稍后重试" }; }
  const opened = await openLingqituTask(pay, session, turns).catch(() => null);
  if (!opened?.ok || !opened.taskId || !opened.pass) return { ok: false, message: opened?.message || "网络错误，稍后重试" };
  let spoken = "";
  let failure = "网络错误，稍后重试";
  try {
    const response = await fetch(chatUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream, application/json",
      },
      body: lingqituChatBody(opened.pass, turns, opened.taskId),
    });
    const read = await readChatCompletion(response);
    spoken = read.text;
    if (!spoken) failure = read.error || failure;
  } catch {
    spoken = "";
  }
  await settle(pay, session, opened.taskId, spoken);
  return spoken ? { ok: true, text: spoken } : { ok: false, message: failure };
}

/** A long task stays on the US run route. The client does not stream it through Shenzhen. */
export async function handOffLingqituCloud(
  turns: readonly LingqituChatTurn[],
): Promise<{ ok: true; taskId: string } | { ok: false; message: string }> {
  const session = lingqituSessionToken(readLingqituSession());
  if (!session) return { ok: false, message: "网络错误，稍后重试" };
  const pay = lingqituPayOrigin();
  let runUrl: string;
  try { runUrl = lingqituCloudRunUrl(lingqituUsOrigin()); } catch { return { ok: false, message: "网络错误，稍后重试" }; }
  const opened = await openLingqituTask(pay, session, turns).catch(() => null);
  if (!opened?.ok || !opened.taskId || !opened.pass) return { ok: false, message: opened?.message || "网络错误，稍后重试" };
  let body: unknown = null;
  try {
    const response = await fetch(runUrl, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({ pass: opened.pass, taskId: opened.taskId, messages: turns }),
    });
    try { body = await response.json(); } catch { body = null; }
    if (response.ok && body && typeof body === "object" && (body as { ok?: unknown }).ok === true) {
      return { ok: true, taskId: opened.taskId };
    }
  } catch {
    body = null;
  }
  await settle(pay, session, opened.taskId, "");
  return { ok: false, message: publicHostError(messageFromBody(body)) };
}
