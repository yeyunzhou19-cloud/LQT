import {
  lingqituChatBody,
  lingqituDirectChatUrl,
  lingqituSessionToken,
  lingqituTaskUrl,
  openLingqituTask,
  type LingqituChatTurn,
} from "../../shared/lingqitu-service";
import { readChatCompletion } from "../../shared/chat-completion-text";
import { randomUuid } from "./random-uuid";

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
const EMAIL_KEY = "lingqitu.email";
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

/** The address last signed in with, so a returning person lands on sign-in with it filled. */
export function readLingqituEmail(): string {
  try {
    return localStorage.getItem(EMAIL_KEY) ?? "";
  } catch {
    return "";
  }
}

export function rememberLingqituEmail(email: string): void {
  try {
    localStorage.setItem(EMAIL_KEY, email.trim().toLowerCase());
  } catch {
  }
}

/** Ends the session on Shenzhen and on this computer's server; the remembered address stays. */
export async function signOutOfLingqitu(): Promise<void> {
  const session = readLingqituSession();
  if (session) {
    await fetch(`${lingqituPayOrigin()}/api/auth/logout`, { method: "POST", headers: { authorization: `Bearer ${session}` } }).catch(() => undefined);
  }
  await fetch("/api/lingqitu/session", { method: "DELETE" }).catch(() => undefined);
  for (const key of [SESSION_KEY, USER_KEY, ORDER_KEY]) {
    try { localStorage.removeItem(key); } catch {}
  }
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
    const next = randomUuid();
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

async function settle(payOrigin: string, session: string, taskId: string, answered: boolean): Promise<void> {
  await fetch(lingqituTaskUrl(taskId, "settle", payOrigin), {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${session}` },
    body: JSON.stringify(answered ? {} : { error: "网络错误，稍后重试" }),
  }).catch(() => undefined);
}

/** Shenzhen opens and settles the quota task without a word of the chat; the chat is posted only to the US host. */
export async function completeLingqituChat(
  turns: readonly LingqituChatTurn[],
): Promise<{ ok: true; text: string } | { ok: false; message: string }> {
  const session = lingqituSessionToken(readLingqituSession());
  if (!session) return { ok: false, message: "网络错误，稍后重试" };
  const pay = lingqituPayOrigin();
  let chatUrl: string;
  try { chatUrl = lingqituDirectChatUrl(lingqituUsOrigin()); } catch { return { ok: false, message: "网络错误，稍后重试" }; }
  const opened = await openLingqituTask(pay, session).catch(() => null);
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
  await settle(pay, session, opened.taskId, Boolean(spoken));
  return spoken ? { ok: true, text: spoken } : { ok: false, message: failure };
}
