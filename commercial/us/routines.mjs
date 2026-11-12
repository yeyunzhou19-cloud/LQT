/** The account computer's schedule, held on the US host so a closed laptop is not the clock.
 * A record is the routine and when it runs. It is not a conversation and not a screenshot.
 * LINGQITU_ROUTINE_TOKEN is the bearer. Unset, these routes answer 503 and store nothing. */

const MAX_ROUTINES = 200;
const MAX_PROMPT = 20_000;

function tokenOf(authorization) {
  const match = /^Bearer\s+(\S+)$/.exec(authorization ?? "");
  return match ? match[1] : "";
}

function routineRow(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const id = typeof value.id === "string" ? value.id : "";
  const name = typeof value.name === "string" ? value.name.slice(0, 200) : "";
  const prompt = typeof value.prompt === "string" ? value.prompt.slice(0, MAX_PROMPT) : "";
  const botId = typeof value.botId === "string" ? value.botId : "";
  if (!id || !name || !prompt || !botId) return null;
  if (!value.schedule || typeof value.schedule !== "object") return null;
  return {
    id,
    name,
    prompt,
    botId,
    enabled: value.enabled !== false,
    schedule: value.schedule,
    nextRunAt: typeof value.nextRunAt === "number" ? value.nextRunAt : null,
    runOn: "cloud",
  };
}

export function readAccountRoutines(saved) {
  const rows = new Map();
  for (const row of saved?.accountRoutines ?? []) {
    if (row && typeof row.accountId === "string" && Array.isArray(row.routines)) rows.set(row.accountId, row);
  }
  return rows;
}

export function accountRoutineSnapshot(rows) {
  return [...rows.values()];
}

/** Replace one account's schedule, or read it. Anything other than the routine fields is dropped. */
export function handleAccountRoutines(method, url, body, authorization, rows, env = process.env) {
  const expected = env.LINGQITU_ROUTINE_TOKEN || "";
  if (!expected) return { status: 503, body: { ok: false } };
  if (tokenOf(authorization) !== expected) return { status: 401, body: { ok: false } };
  const accountId = method === "GET" ? url.searchParams.get("account") ?? "" : String(body?.accountId ?? "");
  if (!accountId || accountId.length > 80) return { status: 400, body: { ok: false } };
  if (method === "GET") {
    const row = rows.get(accountId);
    return { status: 200, body: { ok: true, routines: row?.routines ?? [] } };
  }
  if (method !== "PUT") return { status: 404, body: { ok: false } };
  const list = Array.isArray(body?.routines) ? body.routines : null;
  if (!list || list.length > MAX_ROUTINES) return { status: 400, body: { ok: false } };
  const routines = [];
  for (const item of list) {
    const row = routineRow(item);
    if (!row) return { status: 400, body: { ok: false } };
    routines.push(row);
  }
  rows.set(accountId, { accountId, routines, at: Date.now() });
  return { status: 200, body: { ok: true, count: routines.length } };
}
