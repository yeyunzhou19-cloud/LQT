/** Domestic video jobs. A submit returns immediately; a later fetch reads that same job.
 * The only network is `LINGQITU_MEDIA_URL`, and only when it is a public lk666 model
 * origin or loopback whose path names a `/v1/` resource. Any other host, including
 * the US gateway and OpenAI, is refused. A failed call returns null. No second host is tried.
 * The 2026-11-16 public catalog listed video models and did not publish unit prices.
 * This module does not set a price. `createMockMedia` does not open a socket.
 * The catalog did not describe a cancel call, so this client does not send one. */

import { LK666_CHAT_ORIGINS, lk666Key, redactLk666Secret } from "./lk666.mjs";

export const VIDEO_UNAVAILABLE = "视频暂不可用";
const MAX_JOB_CHARS = 4000;
const MAX_RESULT_CHARS = 4000;
const BLOCKED_HOSTS = new Set(["us.vgyryo.com", "api.openai.com", "openai.com"]);

export function videoJobText(value) {
  if (typeof value !== "string") return { job: "", problem: "job" };
  const job = value.trim();
  if (!job) return { job: "", problem: "job" };
  if (job.length > MAX_JOB_CHARS) return { job: "", problem: "length" };
  return { job, problem: null };
}

function blockedHost(url) {
  const host = url.hostname.toLowerCase();
  return BLOCKED_HOSTS.has(host) || host.endsWith(".openai.com");
}

/** The single POST target, or a problem. A forbidden host does not become another URL. */
export function domesticVideoUrl(env) {
  const raw = env?.LINGQITU_MEDIA_URL;
  if (raw === undefined || raw === "") return { url: "", problem: "unconfigured" };
  if (typeof raw !== "string") return { url: "", problem: "LINGQITU_MEDIA_URL" };
  let url;
  try { url = new URL(raw); } catch { return { url: "", problem: "LINGQITU_MEDIA_URL" }; }
  if (url.username || url.password || url.hash || blockedHost(url)) return { url: "", problem: "forbidden" };
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  const domestic = url.protocol === "https:" && LK666_CHAT_ORIGINS.includes(url.origin);
  if (loopback) {
    if (url.protocol !== "http:" && url.protocol !== "https:") return { url: "", problem: "forbidden" };
  } else if (!domestic) return { url: "", problem: "forbidden" };
  const pathname = url.pathname.replace(/\/$/, "");
  if (!pathname.startsWith("/v1/") || pathname === "/v1" || pathname.includes("..")) return { url: "", problem: "LINGQITU_MEDIA_URL" };
  url.search = "";
  url.hash = "";
  return { url: url.toString(), problem: null };
}

function headers(env) {
  const key = lk666Key(env);
  return {
    "content-type": "application/json",
    ...(key ? { authorization: `Bearer ${key}` } : {}),
  };
}

function statusOf(row) {
  if (!row || typeof row !== "object") return null;
  if (row.status === "failed" || row.status === "cancelled") return { status: row.status };
  if (row.status === "done" && typeof row.result === "string" && row.result.trim()) {
    return { status: "done", result: row.result.slice(0, MAX_RESULT_CHARS) };
  }
  if (row.status === "pending" || row.status === undefined) return { status: "pending" };
  return null;
}

async function once(url, init, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(url, { ...init, redirect: "error", signal: AbortSignal.timeout(30_000) });
  } catch {
    return null;
  }
  if (!response || response.ok !== true) return null;
  try {
    return typeof response.json === "function" ? await response.json() : null;
  } catch {
    return null;
  }
}

/** One media origin. `configured` is false when the URL is missing or refused, and then nothing is called. */
export function createDomesticMedia(env = process.env, fetchImpl = fetch) {
  const target = domesticVideoUrl(env);
  const secret = lk666Key(env);
  const finish = (value) => redactLk666Secret(value, secret);
  return {
    configured: Boolean(target.url),
    async submit(job) {
      if (!target.url) return null;
      const row = await once(target.url, { method: "POST", headers: headers(env), body: JSON.stringify({ job }) }, fetchImpl);
      const status = statusOf(row);
      if (!status || typeof row.id !== "string" || !row.id || row.id.length > 200) return null;
      return finish({ id: row.id, ...status });
    },
    async fetch(id) {
      if (!target.url || typeof id !== "string" || !id) return null;
      const url = new URL(target.url);
      url.pathname = `${url.pathname.replace(/\/$/, "")}/${encodeURIComponent(id)}`;
      const status = statusOf(await once(url, { method: "GET", headers: headers(env) }, fetchImpl));
      return status ? finish(status) : null;
    },
  };
}

/** In-process stand-in. Jobs stay pending until the test marks them. The prompt is not kept. */
export function createMockMedia() {
  const jobs = new Map();
  return {
    configured: true,
    jobs,
    async submit(job) {
      if (typeof job !== "string" || !job.trim()) return null;
      const id = crypto.randomUUID();
      jobs.set(id, { id, status: "pending", result: "" });
      return { id, status: "pending" };
    },
    async fetch(id) {
      const row = jobs.get(id);
      if (!row) return null;
      if (row.status === "done") return { status: "done", result: row.result };
      if (row.status === "failed" || row.status === "cancelled") return { status: row.status };
      return { status: "pending" };
    },
    async cancel(id) {
      const row = jobs.get(id);
      if (!row || row.status !== "pending") return false;
      row.status = "cancelled";
      return true;
    },
    complete(id, result) {
      const row = jobs.get(id);
      if (!row || row.status !== "pending") return false;
      row.status = "done";
      row.result = result;
      return true;
    },
    fail(id) {
      const row = jobs.get(id);
      if (!row || row.status !== "pending") return false;
      row.status = "failed";
      return true;
    },
  };
}
