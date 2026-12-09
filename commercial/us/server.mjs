/** US runtime. The OpenAI key and the model name live only in this process.
 * Every model call needs a Shenzhen pass, and one pass buys one call. The Shenzhen session token is never accepted here.
 * POST /v1/responses stays in this process as a non-default backup. It still calls
 * https://api.openai.com/v1/responses. Commercial clients do not send model calls here.
 * POST /v1/chat/completions takes the same pass from desktop builds that speak Chat Completions
 * and is translated onto that same OpenAI call. POST /api/chat remains as a backup of plain web chat: it is
 * answered by the company lk666 router and does not call OpenAI. The default hosted chat is the Shenzhen
 * process, which keeps the conversation. This process does not store conversation bodies. A caller of /api/chat
 * may not name a model. Only the signed usage report goes back to Shenzhen; an undelivered report is kept and retried.
 *
 * Required settings:
 * - OPENAI_API_KEY, OPENAI_MODEL.
 * - LINGQITU_PASS_VERIFY_KEY: Shenzhen's Ed25519 public key that passes must verify against.
 * - LINGQITU_USAGE_SIGNING_KEY: this runtime's Ed25519 private key (`node commercial/keys.mjs`) that signs usage reports.
 * - LINGQITU_PAY_ORIGIN: the Shenzhen origin that receives usage reports; https, or http on loopback.
 *
 * State is exactly one of:
 * - LINGQITU_US_STATE: path of the state file. This is the backend production runs.
 * - LINGQITU_US_DATABASE_URL: a postgresql URL. The password stays in this environment, never in argv,
 *   and it is not copied into an error. Loopback is plaintext unless sslmode is set. Any other host
 *   defaults to verify-full (TLS, certificate and host name checked). sslmode=disable is plaintext on purpose.
 *   Switch with `node commercial/state-migrate.mjs us import`, then unset the file path.
 *
 * Optional settings:
 * - LINGQITU_US_TOOLS: comma-separated built-in tools for a turn's calls, from web_search, file_search and
 *   image_generation. Unset means web_search and image_generation, plus file_search when vector stores are set;
 *   empty means none.
 * - LINGQITU_US_VECTOR_STORES: comma-separated vector store ids that file_search reads.
 * - LINGQITU_LK666_KEY (or LK666_API_KEY): the company key for POST /api/chat and for video jobs. Chat reads it
 *   only from the environment. LINGQITU_LK666_URL, when it is a public model-API origin or loopback, is where that
 *   chat starts; chat does not call any other host. POST /api/video submits one video and GET /api/video/:id fetches it.
 *   Speech is not a tool of the Responses API this model is called with, so this runtime does not synthesize or
 *   transcribe speech. */

import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { privateKey, publicKey, readPass, signAwake, signUsage } from "../pass.mjs";
import { computerConfigured, openComputer } from "../aliyun-computer.mjs";
import { createAccountComputerPower, dueAccounts, idleWindow, stopCharging, wakeAccount } from "../computer-power.mjs";
import { handleComputerDesktop } from "./computer.mjs";
import {
  accountRecordSnapshot, emptyAccountRecords, handleAccountDelete, loadAccountRecords,
  nextAwakeN, rememberAccountComputer,
} from "./account.mjs";
import { missingSettings, readState, writeState } from "../state.mjs";
import { openSnapshot, stateSettings } from "../store.mjs";
import { computerUseAction, computerUseRequest } from "./computer-use.mjs";
import { accountRoutineSnapshot, handleAccountRoutines, readAccountRoutines } from "./routines.mjs";
import { LK666_CHAT_UNAVAILABLE } from "../lk666-chat.mjs";
import { routeLk666Chat } from "../lk666-route.mjs";
import { fetchVideo, submitVideo, videoJob } from "./video.mjs";
import {
  chatAsResponsesBody, chatStreamTranslator, GENERIC_ERROR, hostedResponsesBody, hostedToolSettings, publicResponse,
  relayResponsesEvent, replyText, responseAsChat, responsesTokens, sseLines, textOnlyTools,
} from "./responses.mjs";

export { HOSTED_MODEL } from "./responses.mjs";

const REPORT_RETRY_MS = 30 * 1000;
const VIDEO_POLL_MS = 5 * 1000;
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const OPENAI_RESPONSES = "https://api.openai.com/v1/responses";
/** Upstream refusals the harness reacts to (context too long, too many requests); the rest become a plain 502. */
const RELAYED_ERRORS = new Set([400, 413, 422, 429]);

const ROLES = new Set(["system", "user", "assistant"]);

function messagesOf(body) {
  if (!Array.isArray(body.messages)) return [];
  return body.messages.flatMap((row) => {
    if (!row || typeof row.content !== "string" || !ROLES.has(row.role)) return [];
    return [{ role: row.role, content: row.content }];
  });
}

function refusal(status) {
  return { status, body: { error: { message: GENERIC_ERROR } } };
}

const spent = new Map();
const outbox = [];
const videos = new Map();
const videoSettling = new Set();
const accountRoutines = new Map();
const accountRecords = emptyAccountRecords();

function applyUsState(saved) {
  spent.clear();
  for (const [tid, exp] of saved?.spent ?? []) spent.set(tid, exp);
  outbox.splice(0, outbox.length, ...(saved?.outbox ?? []));
  videos.clear();
  videoSettling.clear();
  for (const job of saved?.videos ?? []) if (job && typeof job.id === "string") videos.set(job.id, job);
  accountRoutines.clear();
  for (const [id, row] of readAccountRoutines(saved)) accountRoutines.set(id, row);
  loadAccountRecords(accountRecords, saved);
}

function usSnapshot() {
  return {
    spent: [...spent],
    outbox,
    videos: [...videos.values()],
    accountRoutines: accountRoutineSnapshot(accountRoutines),
    ...accountRecordSnapshot(accountRecords),
  };
}

export function loadUsState(file) {
  applyUsState(readState(file));
}

export function saveUsState(file) {
  writeState(file, usSnapshot());
}

export function pendingReports() {
  return outbox.length;
}

function spend(pass, now) {
  for (const [key, exp] of spent) if (exp <= now) spent.delete(key);
  const key = `${pass.tid}:${pass.n}`;
  if (spent.has(key)) return false;
  spent.set(key, pass.exp);
  return true;
}

function originAllowed(text) {
  try {
    const url = new URL(text);
    return url.protocol === "https:" || (url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost"));
  } catch {
    return false;
  }
}

export function usKeys(env = process.env) {
  return { pass: publicKey(env.LINGQITU_PASS_VERIFY_KEY), usage: privateKey(env.LINGQITU_USAGE_SIGNING_KEY) };
}

export function usConfigProblems(env = process.env) {
  const keys = usKeys(env);
  const state = stateSettings(env, "us");
  return missingSettings({
    OPENAI_API_KEY: Boolean(env.OPENAI_API_KEY),
    OPENAI_MODEL: Boolean(env.OPENAI_MODEL),
    LINGQITU_US_STATE: state.file,
    LINGQITU_US_DATABASE_URL: state.database,
    LINGQITU_PASS_VERIFY_KEY: Boolean(keys.pass),
    LINGQITU_USAGE_SIGNING_KEY: Boolean(keys.usage),
    LINGQITU_PAY_ORIGIN: originAllowed(env.LINGQITU_PAY_ORIGIN),
    LINGQITU_US_TOOLS: !hostedToolSettings(env).problem,
    LINGQITU_LK666_URL: !env.LINGQITU_LK666_URL || originAllowed(env.LINGQITU_LK666_URL),
  });
}

/** The built-in tools a call made with this pass may use: a turn's, never a helper's. A screen pass is not a model call. */
const modelPass = (pass) => pass && (pass.kind === "turn" || pass.kind === "helper");
const toolsFor = (pass, hosted) => pass.kind === "turn" ? hosted : [];

export async function handleUs(method, path, body, { passKey, complete, report, saved = () => {}, now = Date.now() }) {
  if (method === "GET" && path === "/api/health") return { status: 200, body: { ok: true } };
  if (method !== "POST" || (path !== "/api/chat" && path !== "/api/cloud/run")) return refusal(404);
  if (body.model !== undefined) return refusal(400);
  const pass = readPass(passKey, body.pass, now);
  if (!modelPass(pass) || pass.tid !== body.taskId) return refusal(401);
  const messages = messagesOf(body);
  if (!messages.length) return refusal(400);
  if (!spend(pass, now)) return refusal(409);
  await saved();
  if (path === "/api/cloud/run") return { status: 200, body: { ok: true, taskId: pass.tid } };
  let result;
  try { result = await complete(messages, pass); } catch { result = refusal(502); }
  await report({ uid: pass.uid, tid: pass.tid, n: pass.n, ok: result.status === 200, usage: result.usage });
  return { status: result.status, body: result.body };
}

async function upstreamRefusal(response) {
  if (!RELAYED_ERRORS.has(response.status)) return refusal(502);
  const row = await response.json().catch(() => null);
  const error = row?.error;
  if (!error || typeof error.message !== "string") return refusal(response.status);
  return { status: response.status, body: { error: {
    message: error.message,
    ...(typeof error.type === "string" ? { type: error.type } : {}),
    ...(typeof error.code === "string" ? { code: error.code } : {}),
    ...(typeof error.param === "string" ? { param: error.param } : {}),
  } } };
}

/** Sends one paid call upstream and relays its answer, as Responses or, with `chat`, as Chat Completions.
 * Returns `{ status, body }`, or `{ status: 200, stream }` whose usage is reported when it ends. */
async function relayCall(pass, payload, { upstream, report, chat }) {
  const row = { uid: pass.uid, tid: pass.tid, n: pass.n };
  let response;
  try { response = await upstream(payload); } catch { response = null; }
  if (!response?.ok) {
    await report({ ...row, ok: false });
    return response ? upstreamRefusal(response) : refusal(502);
  }
  if (!payload.stream) {
    const reply = await response.json().catch(() => null);
    if (!reply || typeof reply !== "object" || Array.isArray(reply)) {
      await report({ ...row, ok: false });
      return refusal(502);
    }
    await report({ ...row, ok: reply.status !== "failed", usage: responsesTokens(reply.usage) });
    return { status: 200, body: chat ? responseAsChat(reply) : publicResponse(reply) };
  }
  let usage = responsesTokens(null);
  let finished = false;
  const translate = chat ? chatStreamTranslator() : null;
  const stream = (async function* () {
    try {
      yield* sseLines(response.body, (event, text, end) => {
        if (!event) return translate ? "" : text;
        const relayed = relayResponsesEvent(event);
        if (relayed.usage) usage = relayed.usage;
        if (relayed.finished) finished = true;
        return translate ? translate(event) : `data: ${JSON.stringify(relayed.event)}${end}`;
      });
    } finally {
      await report({ ...row, ok: finished || usage.prompt_tokens + usage.completion_tokens > 0, usage });
    }
  })();
  return { status: 200, stream };
}

function bearerPass(authorization, passKey, now) {
  return readPass(passKey, String(authorization ?? "").replace(/^Bearer /, ""), now);
}

/** One harness model call over the Responses API. */
export async function handleResponses(authorization, body, { passKey, env, hosted = [], upstream, report, saved = () => {}, now = Date.now() }) {
  const pass = bearerPass(authorization, passKey, now);
  if (!modelPass(pass)) return refusal(401);
  const payload = hostedResponsesBody(body, env, toolsFor(pass, hosted));
  if (!payload) return refusal(400);
  if (!spend(pass, now)) return refusal(409);
  await saved();
  return relayCall(pass, payload, { upstream, report, chat: false });
}

/** One screen decision. The pass pays for the model call. The action goes back to the computer that asked; this host does not click. */
export async function handleComputerUse(authorization, body, { passKey, env, upstream, report, saved = () => {}, now = Date.now() }) {
  const pass = bearerPass(authorization, passKey, now);
  if (!modelPass(pass)) return refusal(401);
  const payload = computerUseRequest(env, body);
  if (!payload) return refusal(400);
  if (!spend(pass, now)) return refusal(409);
  await saved();
  const relayed = await relayCall(pass, payload, { upstream, report, chat: false });
  if (relayed.status !== 200 || relayed.stream) {
    if (relayed.stream) return refusal(502);
    return relayed;
  }
  const action = computerUseAction(relayed.body);
  if (!action) return refusal(502);
  return { status: 200, body: { action } };
}

/** One model call from a desktop build that speaks Chat Completions, answered in that shape. */
export async function handleChatCompletions(authorization, body, { passKey, env, hosted = [], upstream, report, saved = () => {}, now = Date.now() }) {
  const pass = bearerPass(authorization, passKey, now);
  if (!modelPass(pass)) return refusal(401);
  const payload = chatAsResponsesBody(body, env, textOnlyTools(toolsFor(pass, hosted)));
  if (!payload) return refusal(400);
  if (!spend(pass, now)) return refusal(409);
  await saved();
  return relayCall(pass, payload, { upstream, report, chat: true });
}

const VIDEO_PATH = /^\/api\/video\/([a-f0-9]{32})$/;

function videoView(job) {
  return {
    status: 200,
    body: {
      ok: true,
      id: job.id,
      status: job.status,
      ...(job.status === "done" && typeof job.result === "string" ? { result: job.result } : {}),
    },
  };
}

/** Moves a job off `pending` when lk666 has finished, and reports it to Shenzhen once. */
export async function advanceVideo(job, fetchJob, report) {
  if (job.reported || videoSettling.has(job.id)) return;
  videoSettling.add(job.id);
  try {
    if (job.status === "pending") {
      const next = await fetchJob(job.upstream).catch(() => null);
      if (!next || next.status === "pending") return;
      job.status = next.status;
      if (typeof next.result === "string") job.result = next.result;
    }
    if (job.status === "pending") return;
    job.reported = true;
    try {
      await report({ uid: job.uid, tid: job.tid, n: job.n, ok: job.status === "done", usage: { prompt_tokens: 0, completion_tokens: 0 } });
    } catch (error) {
      job.reported = false;
      throw error;
    }
  } finally {
    videoSettling.delete(job.id);
  }
}

/** Submit or fetch one video job. A pass of any other kind is refused and not spent. */
export async function handleVideo(method, path, body, { passKey, env, submit, fetchJob, report, saved = () => {}, now = Date.now() }) {
  const found = path.match(VIDEO_PATH);
  if (method === "GET" && found) {
    const job = videos.get(found[1]);
    if (!job) return refusal(404);
    await advanceVideo(job, fetchJob, report);
    await saved();
    return videoView(job);
  }
  if (method !== "POST" || path !== "/api/video") return refusal(404);
  if (!env.LINGQITU_LK666_URL) return refusal(503);
  const jobText = videoJob(body);
  if (!jobText) return refusal(400);
  const pass = readPass(passKey, body.pass, now);
  if (!pass || pass.kind !== "video") return refusal(401);
  if (!spend(pass, now)) return refusal(409);
  await saved();
  let submitted = null;
  try { submitted = await submit(jobText); } catch { submitted = null; }
  if (!submitted) {
    await report({ uid: pass.uid, tid: pass.tid, n: pass.n, ok: false, usage: { prompt_tokens: 0, completion_tokens: 0 } });
    return refusal(502);
  }
  const job = {
    id: randomBytes(16).toString("hex"),
    uid: pass.uid,
    tid: pass.tid,
    n: pass.n,
    upstream: submitted.upstream,
    status: submitted.status,
    ...(submitted.result !== undefined ? { result: submitted.result } : {}),
    reported: false,
  };
  videos.set(job.id, job);
  await advanceVideo(job, fetchJob, report);
  await saved();
  return videoView(job);
}

export function openAIResponses(env, fetchImpl = fetch) {
  return (payload, signal) => fetchImpl(OPENAI_RESPONSES, {
    method: "POST",
    headers: { authorization: `Bearer ${env.OPENAI_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });
}

export function queueUsage(row, usageKey) {
  const report = signUsage(usageKey, row);
  if (report) outbox.push(report);
}

/** Delivers queued reports in order. 404 and 409 mean Shenzhen will never accept that report, so it is dropped. */
export async function flushReports(payOrigin, fetchImpl = fetch) {
  while (outbox.length) {
    let status = 0;
    try {
      const response = await fetchImpl(new URL("/api/cloud/usage", payOrigin), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ report: outbox[0] }),
        signal: AbortSignal.timeout(10_000),
      });
      status = response.status;
    } catch {
      status = 0;
    }
    if (!(status >= 200 && status < 300) && status !== 404 && status !== 409) return false;
    outbox.shift();
  }
  return true;
}

const EMPTY_USAGE = { prompt_tokens: 0, completion_tokens: 0 };

/** Plain /api/chat. The lk666 router walks domestic backups; OpenAI is not called from here. */
export async function completeWithLk666(messages, env = process.env, fetchImpl = fetch) {
  const result = await routeLk666Chat({ messages }, env, fetchImpl);
  if (!result?.ok || typeof result.text !== "string" || !result.text.trim()) {
    return { status: 502, body: { error: { message: result?.message || LK666_CHAT_UNAVAILABLE } }, usage: EMPTY_USAGE };
  }
  return { status: 200, body: { choices: [{ message: { content: result.text } }] }, usage: EMPTY_USAGE };
}

/** OpenAI Responses for a plain message list. POST /api/chat does not call this. */
export async function completeWithOpenAI(messages, env = process.env, fetchImpl = fetch, hosted = []) {
  if (!env.OPENAI_API_KEY || !env.OPENAI_MODEL) return refusal(503);
  const payload = chatAsResponsesBody({ messages }, env, textOnlyTools(hosted));
  if (!payload) return refusal(400);
  const response = await openAIResponses(env, fetchImpl)(payload);
  if (!response.ok) return { ...(await upstreamRefusal(response)), usage: responsesTokens(null) };
  const reply = await response.json();
  const usage = responsesTokens(reply?.usage);
  if (reply?.status === "failed") return { ...refusal(502), usage };
  return { status: 200, body: { choices: [{ message: { content: replyText(reply) } }], usage }, usage };
}

async function writeResult(response, result, abort) {
  if (!result.stream) {
    response.writeHead(result.status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    response.end(JSON.stringify(result.body));
    return;
  }
  response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" });
  try {
    for await (const text of result.stream) response.write(text);
  } catch {
    abort.abort();
  }
  response.end();
}

export async function startUsServer(port = Number(process.env.LINGQITU_US_PORT || 8788), env = process.env) {
  const problems = usConfigProblems(env);
  if (problems.length) throw new Error(`US runtime is missing or has unusable settings: ${problems.join(", ")}`);
  const store = await openSnapshot(env, "us");
  const keys = usKeys(env);
  const { tools: hosted } = hostedToolSettings(env);
  applyUsState(await store.read());
  const persist = () => store.write(usSnapshot());
  let flushing = null;
  const flush = () => {
    flushing ??= flushReports(env.LINGQITU_PAY_ORIGIN).finally(() => persist()).finally(() => { flushing = null; });
    return flushing;
  };
  const retry = setInterval(() => void flush(), REPORT_RETRY_MS);
  retry.unref();
  void flush();
  const report = async (row) => {
    queueUsage(row, keys.usage);
    await persist();
    await flush();
  };
  const fetchJob = (upstream) => fetchVideo(upstream, env);
  const postAwake = async (accountId, phase, n) => {
    const note = signAwake(keys.usage, { uid: accountId, n, phase });
    if (!note) return;
    try {
      await fetch(new URL("/api/cloud/awake", env.LINGQITU_PAY_ORIGIN), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ report: note }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      return;
    }
  };
  const power = createAccountComputerPower({
    idleMs: idleWindow(env),
    isBusy: (accountId) => dueAccounts(accountRoutines, Date.now()).includes(accountId),
    sleep: async (accountId) => {
      const n = accountRecords.computers.get(accountId)?.awakeN ?? 0;
      await stopCharging(accountId, { allowed: computerConfigured(env), env });
      const row = accountRecords.computers.get(accountId);
      if (row) row.state = "asleep";
      await postAwake(accountId, "stop", n);
      await persist();
    },
    onWake: async (accountId) => {
      await postAwake(accountId, "start", nextAwakeN(accountRecords, accountId));
      await persist();
    },
    wake: (accountId) => wakeAccount(accountId, { allowed: computerConfigured(env), env }),
  });
  for (const [accountId, row] of accountRecords.computers) {
    if (row.state === "awake") await power.noteAwake(accountId, { bill: false });
  }
  const work = setInterval(() => {
    for (const accountId of dueAccounts(accountRoutines, Date.now())) {
      void power.wakeForWork(accountId).then((woke) => {
        if (woke) rememberAccountComputer(accountRecords, accountId, Date.now());
      });
    }
  }, 60_000);
  work.unref();
  const poll = setInterval(() => {
    for (const job of videos.values()) if (!job.reported) void advanceVideo(job, fetchJob, report);
  }, VIDEO_POLL_MS);
  poll.unref();
  const harnessRoutes = { "/v1/responses": handleResponses, "/v1/chat/completions": handleChatCompletions };
  const server = createServer(async (request, response) => {
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        response.writeHead(413, { "content-type": "application/json; charset=utf-8" });
        response.end(JSON.stringify(refusal(413).body));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    }
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { body = {}; }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const abort = new AbortController();
    response.on("close", () => abort.abort());
    const deleting = request.method === "POST" && url.pathname === "/api/account/delete";
    const harness = request.method === "POST" ? harnessRoutes[url.pathname] : undefined;
    const video = url.pathname === "/api/video" || VIDEO_PATH.test(url.pathname);
    const desktop = url.pathname === "/v1/computer/desktop";
    const routines = url.pathname === "/api/account-routines";
    const computerUse = request.method === "POST" && url.pathname === "/v1/computer-use";
    const result = deleting
      ? await (async () => {
        const answered = await handleAccountDelete(request.headers.authorization, accountRecords, {
          passKey: keys.pass,
          env,
          allowed: computerConfigured(env),
          routines: accountRoutines,
          onDeleted: (accountId) => power.forget(accountId),
        });
        if (answered.status === 200) await persist();
        return answered;
      })()
      : routines
      ? await (async () => {
        const answered = handleAccountRoutines(request.method ?? "GET", url, body, request.headers.authorization, accountRoutines, env);
        if (answered.status === 200 && request.method === "PUT") await persist();
        return answered;
      })()
      : computerUse
      ? await handleComputerUse(request.headers.authorization, body, {
        passKey: keys.pass, env, upstream: (payload) => openAIResponses(env)(payload, abort.signal), report, saved: persist,
      })
      : desktop
      ? await handleComputerDesktop(request.method ?? "GET", request.headers.authorization, {
        passKey: keys.pass,
        openComputer: async (accountId) => {
          const opened = await openComputer(accountId, { allowed: true, env });
          rememberAccountComputer(accountRecords, accountId, Date.now());
          await power.noteAwake(accountId);
          await persist();
          return opened;
        },
      })
      : video
      ? await handleVideo(request.method ?? "GET", url.pathname, body, { passKey: keys.pass, env, submit: (job) => submitVideo(job, env), fetchJob, report, saved: persist })
      : harness
      ? await harness(request.headers.authorization, body, {
        passKey: keys.pass,
        env,
        hosted,
        upstream: (payload) => openAIResponses(env)(payload, abort.signal),
        report,
        saved: persist,
      })
      : await handleUs(request.method ?? "GET", url.pathname, body, {
        passKey: keys.pass,
        complete: (messages) => completeWithLk666(messages, env, fetch),
        report,
        saved: persist,
      });
    await writeResult(response, result, abort);
  });
  server.on("close", () => { clearInterval(retry); clearInterval(poll); clearInterval(work); power.close(); void store.close(); });
  server.listen(port, "127.0.0.1");
  return server;
}

if (process.argv[1] && process.argv[1].endsWith("server.mjs")) {
  startUsServer().catch((error) => {
    console.error(error instanceof Error ? error.message : "US runtime failed to start");
    process.exit(1);
  });
}
