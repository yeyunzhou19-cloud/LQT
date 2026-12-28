/** Web and mobile-browser client for the Shenzhen pay process.
 * Chat, the archive, and the cloud-computer frame use that origin only.
 * A user-computer relay, the US gateway, and OpenAI are not addresses here. */

import { companyCatalogChoice, companyCatalogId } from "./catalog.js";
import { chatUrl, conversationIdOf, payOriginOf, publicNote, sessionToken } from "./pay.js";

export { companyCatalogChoice, mountCompanyCatalog } from "./catalog.js";

const DESKTOP_KEY = "lingqitu.desktopId";
const DESKTOP_ID = /^dsk_[a-f0-9]{16}$/;
const FRAME_TOKEN = /^[A-Za-z0-9_-]{16,128}$/;

/** 640px and under is the phone browser. Wider is the web client. Both call the same origin. */
export function clientSurface(width) {
  return typeof width === "number" && Number.isFinite(width) && width > 0 && width <= 640 ? "mobile" : "web";
}

export function domesticComputerUrl(payOrigin, token) {
  const origin = payOriginOf(payOrigin);
  if (!origin || typeof token !== "string" || !FRAME_TOKEN.test(token)) return "";
  const href = `${origin}/computer#${token}`;
  let url;
  try { url = new URL(href); } catch { return ""; }
  if (url.origin !== origin || url.pathname !== "/computer" || url.hash !== `#${token}`) return "";
  return href;
}

function stayedOn(origin, response) {
  if (!response || !response.url) return true;
  try {
    return new URL(response.url).origin === new URL(origin).origin;
  } catch {
    return false;
  }
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function fetchJson(fetchImpl, url, init, origin) {
  let response;
  try {
    response = await fetchImpl(url, init);
  } catch {
    return null;
  }
  if (!stayedOn(origin, response)) return null;
  return { status: response.status, ok: response.ok, body: await readJson(response) };
}

function readDesktopId(storage) {
  try {
    const value = storage?.getItem(DESKTOP_KEY) ?? "";
    return DESKTOP_ID.test(value) ? value : "";
  } catch {
    return "";
  }
}

function rememberDesktopId(storage, id) {
  try { storage?.setItem(DESKTOP_KEY, id); } catch { /* a store that rejects writes leaves the id in memory for this call */ }
}

function forgetDesktopId(storage) {
  try { storage?.removeItem(DESKTOP_KEY); } catch { /* a store that rejects writes keeps the id; the next open gets 404 again */ }
}

function turnsOf(messages) {
  if (!Array.isArray(messages)) return [];
  const turns = [];
  for (const turn of messages) {
    if (!turn || (turn.role !== "user" && turn.role !== "assistant") || typeof turn.content !== "string" || !turn.content.trim()) continue;
    turns.push({ role: turn.role, content: turn.content });
  }
  return turns;
}

/** The newest domestic thread for this session. */
export async function loadDomesticThread({ fetchImpl, payOrigin, token }) {
  const origin = payOriginOf(payOrigin);
  const session = sessionToken(token);
  if (!origin || !session || typeof fetchImpl !== "function") return null;
  const headers = { accept: "application/json", authorization: `Bearer ${session}` };
  const list = await fetchJson(fetchImpl, `${origin}/api/conversations`, { method: "GET", headers }, origin);
  const rows = list?.body && Array.isArray(list.body.conversations) ? list.body.conversations : [];
  const id = conversationIdOf(rows[0] && rows[0].id);
  if (!id) return null;
  const one = await fetchJson(fetchImpl, `${origin}/api/conversations/${id}`, { method: "GET", headers }, origin);
  const messages = turnsOf(one?.body?.conversation?.messages);
  return messages.length ? { id, messages } : null;
}

const VIDEO_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function videoIdOf(value) {
  return typeof value === "string" && VIDEO_ID.test(value) ? value.toLowerCase() : "";
}

function videoStatus(value) {
  return value === "done" || value === "failed" || value === "cancelled" ? value : "pending";
}

async function postVideo(fetchImpl, origin, session, path, job) {
  return fetchJson(fetchImpl, `${origin}${path}`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Bearer ${session}`,
    },
    body: JSON.stringify(job === undefined ? {} : { job }),
  }, origin);
}

function videoResult(sent) {
  const payload = sent?.body;
  const id = videoIdOf(payload?.id);
  if (!sent || payload?.ok !== true || !id) return { ok: false, message: publicNote(payload?.message), status: sent?.status ?? 0 };
  return {
    ok: true,
    id,
    status: videoStatus(payload.status),
    ...(typeof payload.result === "string" && payload.result.trim() ? { result: payload.result } : {}),
    ...(typeof payload.message === "string" ? { message: publicNote(payload.message) } : {}),
  };
}

/** Submit one video on the domestic origin. The US gateway is not an address here. */
export async function submitDomesticVideo({ fetchImpl, payOrigin, token, job }) {
  const origin = payOriginOf(payOrigin);
  const session = sessionToken(token);
  const text = typeof job === "string" ? job.trim() : "";
  if (!origin || !session || !text || typeof fetchImpl !== "function") return { ok: false, message: "网络错误，稍后重试" };
  return videoResult(await postVideo(fetchImpl, origin, session, "/api/cloud/videos", text));
}

/** Read a video job that was submitted earlier. */
export async function readDomesticVideo({ fetchImpl, payOrigin, token, id }) {
  const origin = payOriginOf(payOrigin);
  const session = sessionToken(token);
  const videoId = videoIdOf(id);
  if (!origin || !session || !videoId || typeof fetchImpl !== "function") return { ok: false, message: "网络错误，稍后重试" };
  const sent = await fetchJson(fetchImpl, `${origin}/api/cloud/videos/${videoId}`, {
    method: "GET",
    headers: { accept: "application/json", authorization: `Bearer ${session}` },
  }, origin);
  return videoResult(sent);
}

/** Cancel a video job. The domestic server refunds the hold. */
export async function cancelDomesticVideo({ fetchImpl, payOrigin, token, id }) {
  const origin = payOriginOf(payOrigin);
  const session = sessionToken(token);
  const videoId = videoIdOf(id);
  if (!origin || !session || !videoId || typeof fetchImpl !== "function") return { ok: false, message: "网络错误，稍后重试" };
  return videoResult(await postVideo(fetchImpl, origin, session, `/api/cloud/videos/${videoId}/cancel`));
}

/** Auto-route omits `model`. A company catalog id is the only model this body carries. */
export function domesticChatBody(message, conversationId, model, models) {
  const text = typeof message === "string" ? message.trim() : "";
  const kept = conversationIdOf(conversationId);
  const picked = companyCatalogId(model, models);
  const body = { message: text };
  if (kept) body.conversationId = kept;
  if (picked) body.model = picked;
  return body;
}

async function readHostedStream(response, onDelta, signal) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "", shown = "", bytes = 0;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    while (!signal?.aborted) {
      const { value, done } = await reader.read();
      if (done || signal?.aborted) return null;
      bytes += value.byteLength;
      if (bytes > 2_000_000) return null;
      pending += decoder.decode(value, { stream: true });
      let end;
      while ((end = pending.indexOf("\n\n")) !== -1) {
        const frame = pending.slice(0, end);
        pending = pending.slice(end + 2);
        const [event, data] = frame.split("\n");
        if (!data?.startsWith("data: ")) return null;
        const row = JSON.parse(data.slice(6));
        if (event === "event: result") {
          if (shown && row?.body?.ok && shown !== row.body.choices?.[0]?.message?.content) return null;
          return row;
        }
        if (event !== "event: delta" || typeof row?.text !== "string") return null;
        shown += row.text;
        if (shown.length > 8000) return null;
        onDelta(row.text);
      }
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
  return null;
}

/** One hosted turn. The body is the sentence and, when continuing, the thread id.
 * A catalog pick also sends that id. The reply's model is that catalog's display name. */
export async function continueDomesticThread({ fetchImpl, payOrigin, token, message, conversationId, model, models, requestId, signal, onDelta }) {
  const origin = payOriginOf(payOrigin);
  const session = sessionToken(token);
  const text = typeof message === "string" ? message.trim() : "";
  const url = chatUrl(payOrigin);
  if (!origin || !session || !text || !url || typeof fetchImpl !== "function") return { ok: false, message: "网络错误，稍后重试" };
  const picked = companyCatalogChoice(model, models);
  if (model && !picked) return { ok: false, message: "所选模型不可用，请重新选择。" };
  const stream = typeof onDelta === "function";
  const body = domesticChatBody(text, conversationId, model, models);
  if (requestId) body.requestId = requestId;
  let sent;
  try {
    const response = await fetchImpl(url, {
      method: "POST", redirect: "error", signal,
      headers: {
        accept: stream ? "text/event-stream" : "application/json",
        "content-type": "application/json",
        authorization: `Bearer ${session}`,
      },
      body: JSON.stringify(body),
    });
    if (!signal?.aborted && stayedOn(origin, response)) {
      sent = stream && /^text\/event-stream(?:;|$)/i.test(response.headers?.get?.("content-type") ?? "")
        ? await readHostedStream(response, onDelta, signal)
        : { body: await readJson(response) };
    }
  } catch { sent = null; }
  if (signal?.aborted) return { ok: false, message: "已停止接收回复。" };
  const payload = sent?.body;
  const spoken = payload?.choices?.[0]?.message?.content;
  const reply = typeof spoken === "string" && spoken.trim() ? spoken : "";
  if (!sent || payload?.ok !== true || !reply) return { ok: false, message: publicNote(payload?.message) };
  const shown = picked && payload.model === picked.label ? picked.label : "";
  return { ok: true, text: reply, conversationId: conversationIdOf(payload.conversationId), ...(shown ? { model: shown } : {}) };
}

async function openOnce(fetchImpl, origin, session, storage) {
  const headers = {
    authorization: `Bearer ${session}`,
    accept: "application/json",
    "content-type": "application/json",
  };
  let desktopId = readDesktopId(storage);
  if (!desktopId) {
    const paired = await fetchJson(fetchImpl, `${origin}/api/cloud/desktops`, { method: "POST", headers, body: "{}" }, origin);
    const id = paired?.body?.desktop?.id;
    if (!paired?.ok || typeof id !== "string" || !DESKTOP_ID.test(id)) return { ok: false, message: "网络错误，稍后重试" };
    desktopId = id;
    rememberDesktopId(storage, id);
  }
  const screen = await fetchJson(fetchImpl, `${origin}/api/cloud/computer/open`, {
    method: "POST",
    headers,
    body: JSON.stringify({ desktopId }),
  }, origin);
  if (!screen) return { ok: false, message: "网络错误，稍后重试" };
  if (screen.status === 402) return { ok: false, message: publicNote(screen.body?.message) };
  if (screen.status === 404) {
    forgetDesktopId(storage);
    return { missing: true };
  }
  const frame = screen.body?.frame;
  const url = screen.ok && frame?.path === "/computer" ? domesticComputerUrl(origin, frame.token) : "";
  if (!url) return { ok: false, message: "网络错误，稍后重试" };
  return { ok: true, frame: url };
}

/** Pair this browser if it has no desktop, then open the domestic computer frame.
 * An empty balance does not return a frame. The US desktop route is not called. */
export async function openDomesticComputer({ fetchImpl, payOrigin, token, storage }) {
  const origin = payOriginOf(payOrigin);
  const session = sessionToken(token);
  if (!origin || !session || typeof fetchImpl !== "function") return { ok: false, message: "网络错误，稍后重试" };
  const first = await openOnce(fetchImpl, origin, session, storage);
  if (!first.missing) return first;
  const second = await openOnce(fetchImpl, origin, session, storage);
  return second.missing ? { ok: false, message: "网络错误，稍后重试" } : second;
}
