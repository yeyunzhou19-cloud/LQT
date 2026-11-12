/** lk666 does one thing here: make a video, as a job that is submitted and then fetched.
 * The shape below is what this runtime sends and reads. It is not a published description of that service,
 * and a different shape is reported as a failed submit rather than guessed.
 *
 * Submit: POST the configured URL, JSON `{ job }`, bearer when a key is set.
 * Answer: `{ id, status }` where status is `pending`, `done` or `failed`. `done` carries `result`, a string.
 * Fetch: GET the same URL with `/{id}` appended, and the same answer without having to repeat `id`. */

const MAX_JOB_CHARS = 4000;

export function videoJob(body) {
  const job = typeof body?.job === "string" ? body.job.trim() : "";
  return job && job.length <= MAX_JOB_CHARS ? job : "";
}

function headers(env) {
  return {
    "content-type": "application/json",
    ...(env.LINGQITU_LK666_KEY ? { authorization: `Bearer ${env.LINGQITU_LK666_KEY}` } : {}),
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
  if (!env.LINGQITU_LK666_URL) return null;
  const response = await fetchImpl(env.LINGQITU_LK666_URL, {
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
  if (!env.LINGQITU_LK666_URL || !upstream) return null;
  const url = new URL(env.LINGQITU_LK666_URL);
  url.pathname = `${url.pathname.replace(/\/$/, "")}/${encodeURIComponent(upstream)}`;
  const response = await fetchImpl(url, { headers: headers(env), signal: AbortSignal.timeout(30_000) });
  if (!response.ok) return null;
  return statusOf(await response.json().catch(() => null));
}
