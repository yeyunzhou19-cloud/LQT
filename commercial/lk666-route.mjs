/** Company lk666 chat router.
 *
 * Auto-route (the caller does not name a model) posts catalog id `op-5-5`
 * with Anthropic POST /v1/messages, then the same-protocol backups
 * `sn-5-5`, `fb-5-2`, and `hk-5-5`. The 2026-11-16 public catalog lists
 * those four ids on Anthropic `/v1/messages` and does not rank the three
 * backups, so this router keeps that order.
 *
 * An answered failure (non-OK response, including 402, or an empty reply)
 * tries the next backup on the same origin, so a failed `op-5-5` call is
 * followed by `sn-5-5`. A tool call counts as an answer when the request
 * included tools. A network error or a refused origin tries the next
 * origin with the same model: the host did not answer, and the preferred
 * model is kept. Origins are `lk666PublicChatOrigins()`
 * (`https://api.lk888.ai`, then `https://api.lk666.ai`), unless
 * `LINGQITU_LK666_URL` is loopback, which replaces the list. No other
 * host is called.
 *
 * The company key is `LINGQITU_LK666_KEY`, then `LK666_API_KEY`. A key on
 * the input is ignored. Auto-route results omit the model name. A named
 * model is the manual hook: that model and its protocol are used, the
 * selected name is returned only then, and failover stays on that protocol.
 */

import {
  LK666_CHAT_UNAVAILABLE, LK666_DEFAULT_CHAT_MODEL, lk666ImpliedProtocol, lk666PublicChatOrigins, sendLk666Chat,
} from "./lk666-chat.mjs";
import { lqtDirectKey, sendLqtDirect } from "./lk666-chat.mjs";
import { lk666Key, redactLk666Secret } from "./lk666.mjs";

const BACKUPS = ["sn-5-5", "fb-5-2", "hk-5-5"];
const HOST_FAILURE = new Set(["network", "LINGQITU_LK666_URL"]);
const RETRYABLE = new Set(["network", "upstream", "reply", "LINGQITU_LK666_URL"]);

function failed(result) {
  return {
    ok: false,
    problem: typeof result?.problem === "string" && result.problem ? result.problem : "upstream",
    ...(Number.isInteger(result?.status) ? { status: result.status } : {}),
    message: LK666_CHAT_UNAVAILABLE,
  };
}

function originAllowed(origin) {
  if (lk666PublicChatOrigins().includes(origin)) return true;
  let url;
  try { url = new URL(origin); } catch { return false; }
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  return loopback && (url.protocol === "http:" || url.protocol === "https:") && url.origin === origin && !url.username && !url.password;
}

function originsOf(env) {
  const list = lk666PublicChatOrigins().filter(originAllowed);
  const raw = env?.LINGQITU_LK666_URL;
  if (typeof raw !== "string" || raw === "") return list;
  let url;
  try { url = new URL(raw); } catch { return list; }
  if (url.username || url.password || url.search || url.hash) return list;
  const loopback = (url.hostname === "127.0.0.1" || url.hostname === "localhost") && (url.protocol === "http:" || url.protocol === "https:");
  if (loopback) return originAllowed(url.origin) ? [url.origin] : list;
  if (url.protocol === "https:" && list.includes(url.origin)) return [url.origin, ...list.filter((item) => item !== url.origin)];
  return list;
}

function namedModel(input) {
  if (!input || input.model === undefined || input.model === null || input.model === "") return "";
  return typeof input.model === "string" ? input.model.trim() : null;
}

function planOf(input) {
  const named = namedModel(input);
  if (named === "") return { manual: false, models: [LK666_DEFAULT_CHAT_MODEL, ...BACKUPS], protocol: "" };
  if (named === null) return { manual: true, models: [], problem: "model" };
  const requested = typeof input.protocol === "string" ? input.protocol : "";
  const protocol = requested || lk666ImpliedProtocol(named);
  if (protocol !== "anthropic") return { manual: true, models: [named], protocol, selected: named };
  const at = BACKUPS.indexOf(named);
  const failover = at === -1 ? BACKUPS : BACKUPS.slice(at + 1);
  return { manual: true, models: [named, ...failover.filter((id) => id !== named)], protocol: "anthropic", selected: named };
}

function callInput(input, model, protocol) {
  const next = { model };
  if (Array.isArray(input?.messages)) next.messages = input.messages;
  if (input && input.maxTokens !== undefined) next.maxTokens = input.maxTokens;
  if (typeof input?.input === "string") next.input = input.input;
  if (Array.isArray(input?.tools)) next.tools = input.tools;
  if (input?.stream === true) next.stream = true;
  if (input?.toolChoice !== undefined) next.toolChoice = input.toolChoice;
  else if (input?.tool_choice !== undefined) next.toolChoice = input.tool_choice;
  if (protocol) next.protocol = protocol;
  return next;
}

function answered(input, result) {
  if (result?.ok !== true) return false;
  if (typeof result.text === "string" && result.text.trim()) return true;
  return Array.isArray(input?.tools) && input.tools.length > 0 && Array.isArray(result.toolCalls) && result.toolCalls.length > 0;
}

function envFor(env, origin) {
  return { ...(env && typeof env === "object" ? env : {}), LINGQITU_LK666_URL: origin };
}

function finish(result, env) {
  return redactLk666Secret(result, lk666Key(env));
}

/** One routed chat. `fetchImpl` is the network; tests pass a stand-in. */
export async function routeLk666Chat(input, env = process.env, fetchImpl = fetch, signal, onDelta) {
  if (lqtDirectKey(env) !== null) {
    const model = namedModel(input);
    if (model === null) return failed({ problem: "model" });
    const result = await sendLqtDirect({ ...input, model }, env, fetchImpl, signal, onDelta);
    if (!result.ok) return failed(result);
    return finish(result, env);
  }
  const plan = planOf(input);
  if (!plan.models.length) return finish(failed({ problem: plan.problem || "protocol" }), env);
  const origins = originsOf(env);
  let last = failed({ problem: "upstream" });
  let emitted = false;
  const delta = typeof onDelta === "function" ? (text) => { emitted = true; onDelta(text); } : undefined;
  let originIndex = 0;
  let modelIndex = 0;
  while (originIndex < origins.length && modelIndex < plan.models.length) {
    if (signal?.aborted) return finish(last, env);
    let result;
    try {
      result = await sendLk666Chat(callInput(input, plan.models[modelIndex], plan.protocol), envFor(env, origins[originIndex]), fetchImpl, signal, delta);
    } catch {
      result = failed({ problem: "network" });
    }
    if (answered(input, result)) {
      const done = { ok: true, text: result.text, protocol: result.protocol };
      if (Array.isArray(result.toolCalls) && result.toolCalls.length) done.toolCalls = result.toolCalls;
      if (plan.manual && typeof plan.selected === "string") done.model = plan.selected;
      return finish(done, env);
    }
    last = failed(result);
    if (emitted || signal?.aborted || !RETRYABLE.has(result?.problem)) return finish(last, env);
    if (HOST_FAILURE.has(result?.problem)) originIndex += 1;
    else {
      modelIndex += 1;
      if (modelIndex >= plan.models.length) {
        modelIndex = 0;
        originIndex += 1;
      }
    }
  }
  return finish(last, env);
}
