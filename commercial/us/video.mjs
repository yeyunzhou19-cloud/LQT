import { lk666Key } from "../lk666.mjs";

/** lk666 does one thing here: make a video, as a job that is submitted and then fetched.
 * The shape below is what this runtime sends and reads. It is not a published description of that service,
 * and a different shape is reported as a failed submit rather than guessed.
 *
 * Submit: POST the configured URL, JSON `{ job }`, bearer when a key is set.
 * Answer: `{ id, status }` where status is `pending`, `done` or `failed`. `done` carries `result`, a string.
 * Fetch: GET the same URL with `/{id}` appended, and the same answer without having to repeat `id`. */

const MAX_JOB_CHARS = 4000;

/** The POST target. `LINGQITU_LK666_URL` is that URL. `LINGQITU_LK666_SUBMIT_PATH`, when set, replaces its path
 * and must start with `/v1/` plus a resource. A bare origin or `/v1` is refused: the provider answers 404 for POST /v1.
 * This does not invent a resource path. */
export function videoSubmitUrl(env) {
  if (!env.LINGQITU_LK666_URL) return { url: "", problem: null };
  let url;
  try { url = new URL(env.LINGQITU_LK666_URL); } catch { return { url: "", problem: "LINGQITU_LK666_URL" }; }
  const override = typeof env.LINGQITU_LK666_SUBMIT_PATH === "string" ? env.LINGQITU_LK666_SUBMIT_PATH.trim() : "";
  if (override) {
    if (!override.startsWith("/v1/") || override === "/v1/" || override.includes("..")) return { url: "", problem: "LINGQITU_LK666_SUBMIT_PATH" };
    url.pathname = override;
    url.search = "";
    url.hash = "";
  }
  const pathname = url.pathname.replace(/\/$/, "");
  if (!pathname.startsWith("/v1/") || pathname === "/v1") return { url: "", problem: "LINGQITU_LK666_URL" };
  return { url: url.toString(), problem: null };
}

export function videoJob(body) {
  const job = typeof body?.job === "string" ? body.job.trim() : "";
  return job && job.length <= MAX_JOB_CHARS ? job : "";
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
  if (row.status === "failed") return { status: "failed" };
  if (row.status === "done" && typeof row.result === "string") return { status: "done", result: row.result };
  if (row.status === "pending" || row.status === undefined) return { status: "pending" };
  return null;
}

export async function submitVideo(job, env, fetchImpl = fetch) {
  const target = videoSubmitUrl(env);
  if (!target.url) return null;
  const response = await fetchImpl(target.url, {
    method: "POST",
    headers: headers(env),
    body: JSON.stringify({ job }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) return null;
  const row = await response.json().catch(() => null);
  const status = statusOf(row);
  if (!status || typeof row.id !== "string" || !row.id || row.id.length > 200) return null;
  return { upstream: row.id, ...status };
}

export async function fetchVideo(upstream, env, fetchImpl = fetch) {
  const target = videoSubmitUrl(env);
  if (!target.url || !upstream) return null;
  const url = new URL(target.url);
  url.pathname = `${url.pathname.replace(/\/$/, "")}/${encodeURIComponent(upstream)}`;
  const response = await fetchImpl(url, { headers: headers(env), signal: AbortSignal.timeout(30_000) });
  if (!response.ok) return null;
  return statusOf(await response.json().catch(() => null));
}
