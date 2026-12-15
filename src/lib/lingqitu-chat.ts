import {
  lingqituHostedChatUrl,
  lingqituSessionToken,
  type LingqituChatTurn,
} from "../../shared/lingqitu-service";
import { readHostedChatStream } from "./hosted-chat-stream";
import { messageFromBody } from "../../shared/chat-completion-text";
import { clearOwnEngine } from "./own-engine";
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
  const halt = globalThis.window?.ogb?.localControl?.halt;
  if (halt) await halt().catch(() => undefined);
  const session = readLingqituSession();
  if (session) {
    await fetch(`${lingqituPayOrigin()}/api/auth/logout`, { method: "POST", headers: { authorization: `Bearer ${session}` } }).catch(() => undefined);
  }
  await fetch("/api/lingqitu/session", { method: "DELETE" }).catch(() => undefined);
  await fetch("/api/lingqitu/desktop", { method: "DELETE" }).catch(() => undefined);
  for (const key of [SESSION_KEY, USER_KEY, ORDER_KEY]) {
    try { localStorage.removeItem(key); } catch {}
  }
  try { clearOwnEngine(localStorage); } catch { /* the page store may already be gone */ }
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

const CONVERSATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function conversationIdOf(value: unknown): string {
  return typeof value === "string" && CONVERSATION.test(value) ? value.toLowerCase() : "";
}

function hostedOrigin(): string {
  return new URL(lingqituHostedChatUrl(lingqituPayOrigin())).origin;
}

/** The newest domestic thread for this account, so another device can continue it. */
export async function loadLingqituArchive(): Promise<{ id: string; messages: LingqituChatTurn[] } | null> {
  const session = lingqituSessionToken(readLingqituSession());
  if (!session) return null;
  let origin = "";
  try { origin = hostedOrigin(); } catch { return null; }
  const headers = { accept: "application/json", authorization: `Bearer ${session}` };
  const listResponse = await fetch(`${origin}/api/conversations`, { headers }).catch(() => null);
  const list = listResponse ? await listResponse.json().catch(() => null) : null;
  const rows = list && typeof list === "object" && Array.isArray((list as { conversations?: unknown }).conversations)
    ? (list as { conversations: { id?: unknown }[] }).conversations
    : [];
  const id = conversationIdOf(rows[0]?.id);
  if (!id) return null;
  const one = await fetch(`${origin}/api/conversations/${id}`, { headers }).catch(() => null);
  const body = one ? await one.json().catch(() => null) : null;
  const conversation = body && typeof body === "object" ? (body as { conversation?: { messages?: unknown } }).conversation : null;
  const messages = Array.isArray(conversation?.messages)
    ? conversation.messages.flatMap((turn) => {
      if (!turn || typeof turn !== "object") return [];
      const row = turn as { role?: unknown; content?: unknown };
      if ((row.role !== "user" && row.role !== "assistant") || typeof row.content !== "string" || !row.content.trim()) return [];
      const role: "user" | "assistant" = row.role === "assistant" ? "assistant" : "user";
      return [{ role, content: row.content }];
    })
    : [];
  return messages.length ? { id, messages } : null;
}

/** The turn is posted to the domestic host with the session. The US gateway is not called. */
export async function completeLingqituChat(
  turns: readonly LingqituChatTurn[],
  conversationId = "",
  options: { onDelta?: (text: string) => void; signal?: AbortSignal } = {},
): Promise<{ ok: true; text: string; conversationId: string } | { ok: false; message: string }> {
  const session = lingqituSessionToken(readLingqituSession());
  if (!session) return { ok: false, message: "网络错误，稍后重试" };
  const message = [...turns].reverse().find((turn) => turn.role === "user" && turn.content.trim())?.content.trim() ?? "";
  if (!message) return { ok: false, message: "先写一句再发送。" };
  let chatUrl = "";
  try { chatUrl = lingqituHostedChatUrl(lingqituPayOrigin()); } catch { return { ok: false, message: "网络错误，稍后重试" }; }
  const kept = conversationIdOf(conversationId);
  let body: unknown = null;
  try {
    const response = await fetch(chatUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: options.onDelta ? "text/event-stream, application/json" : "application/json",
        authorization: `Bearer ${session}`,
      },
      body: JSON.stringify(kept ? { message, conversationId: kept } : { message }),
      signal: options.signal,
    });
    if (options.onDelta && /^text\/event-stream(?:\s*;|\s*$)/i.test(response.headers.get("content-type") ?? "")) {
      if (!response.body) throw new Error("missing chat stream");
      body = await readHostedChatStream(response.body, options.onDelta, options.signal);
    } else body = await response.json();
  } catch {
    return { ok: false, message: "网络错误，稍后重试" };
  }
  const record = body && typeof body === "object" ? body as { choices?: { message?: { content?: unknown } }[]; conversationId?: unknown } : null;
  const text = typeof record?.choices?.[0]?.message?.content === "string" ? record.choices[0].message.content.trim() : "";
  if (text) return { ok: true, text, conversationId: conversationIdOf(record?.conversationId) };
  return { ok: false, message: messageFromBody(body) || "网络错误，稍后重试" };
}
