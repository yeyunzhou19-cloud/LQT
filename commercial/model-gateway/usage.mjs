import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";

export function supplierReference(provider, value) {
  if (!["openai", "anthropic", "deepseek"].includes(provider) ||
      typeof value !== "string" || !/^[A-Za-z0-9_.:-]{1,200}$/.test(value)) return null;
  return createHash("sha256").update(provider + ":" + value).digest("hex");
}

const context = new AsyncLocalStorage();
const active = new Map();
let total = 0;

export function withUsage(ledger, identity, call, persist) {
  return context.run({ ledger, identity, persist }, call);
}

function count(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function estimate(usage, rates) {
  if (!rates || typeof rates.source !== "string" || rates.source.includes("@") || !/^[A-Z]{3}$/.test(rates.currency ?? "") || !/^https:\/\/[^\s?#]+$/.test(rates.source ?? "")
      || !/^[a-zA-Z0-9._-]{1,64}$/.test(rates.version ?? "")) return null;
  let sum = 0n;
  for (const field of ["input", "output", "cacheRead", "cacheWrite"]) {
    const n = count(usage[field]);
    if (n === null) return null;
    if (n === 0) continue;
    const price = count(rates[field]);
    if (price === null) return null;
    sum += BigInt(n) * BigInt(price);
  }
  const micros = Number((sum + 500000n) / 1000000n);
  return Number.isSafeInteger(micros) ? { micros, currency: rates.currency, version: rates.version, source: rates.source } : null;
}

function observe(row, protocol, chunk) {
  const data = chunk?.message ?? chunk;
  if (!data || typeof data !== "object") return;
  const reason = data.stop_reason ?? data.delta?.stop_reason ?? data.choices?.[0]?.finish_reason;
  if (["stop", "length", "tool_calls", "content_filter", "end_turn", "max_tokens", "tool_use", "stop_sequence", "refusal"].includes(reason)) row.finishReason = reason;
  const usage = data.usage;
  if (!usage || typeof usage !== "object") return;
  const tokens = row.tokens ??= {};
  if (protocol === "anthropic") {
    if ("input_tokens" in usage) tokens.input = count(usage.input_tokens);
    if ("output_tokens" in usage) tokens.output = count(usage.output_tokens);
    if ("cache_read_input_tokens" in usage || tokens.cacheRead === undefined) tokens.cacheRead = count(usage.cache_read_input_tokens ?? 0);
    if ("cache_creation_input_tokens" in usage || tokens.cacheWrite === undefined) tokens.cacheWrite = count(usage.cache_creation_input_tokens ?? 0);
  } else {
    const input = count(usage.prompt_tokens);
    const read = count(usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens ?? 0);
    tokens.input = input !== null && read !== null && read <= input ? input - read : null;
    tokens.output = count(usage.completion_tokens);
    tokens.cacheRead = read;
    tokens.cacheWrite = 0;
  }
}

function limit(raw, fallback) {
  if (raw === undefined) return fallback;
  return /^[1-9]\d{0,8}$/.test(raw) ? Number(raw) : 0;
}

// Identity is established by Pay. A caller cannot select an account by putting fields in a model payload.
export async function metered(config, protocol, env, signal, send) {
  const scope = context.getStore();
  const inspect = (row, event) => {
    const model = (event?.message ?? event)?.model;
    if (model !== undefined && model !== config.model &&
        !(typeof model === "string" && model.startsWith(config.model + "-") && /^-\d{4}-?\d{2}-?\d{2}$/.test(model.slice(config.model.length)))) {
      throw new Error("unexpected supplier model");
    }
    if (event?.error || event?.type === "error") throw new Error("supplier error");
    if (!row) return;
    if (model) row.reportedModel = model;
    observe(row, protocol, event);
  };
  if (!scope) return send(chunk => inspect(null, chunk));
  const { ledger, identity } = scope;
  const { userId } = identity;
  const startedAt = Date.now();
  const daily = limit(env.LQT_MODEL_DAILY, Infinity);
  const retention = limit(env.LQT_MODEL_RETENTION_DAYS, Infinity) || Infinity;
  const day = Math.floor(startedAt / 86400000);
  let used = 0;
  for (const [id, item] of ledger) {
    const age = day - Math.floor(item.startedAt / 86400000);
    if (age >= retention && item.status !== "pending") ledger.delete(id);
    if (age === 0 && item.userId === userId) used++;
  }
  const running = active.get(userId) ?? 0;
  if (used >= daily || total >= limit(env.LQT_MODEL_CONCURRENCY, 32) || running >= limit(env.LQT_USER_CONCURRENCY, 2)) {
    return { ok: false, status: 429, problem: "rate_limit" };
  }
  const id = crypto.randomUUID();
  const row = {
    ...identity, id, startedAt, status: "pending", provider: config.provider, model: config.model,
    keyRef: config.keyRef, estimate: null, actualCost: null,
  };
  ledger.set(id, row);
  total++;
  active.set(userId, running + 1);
  try {
    if (scope.persist) {
      try { await scope.persist(); }
      catch {
        row.status = "storage_unavailable";
        return { ok: false, status: 503, problem: row.status };
      }
    }
    const result = await send(chunk => inspect(row, chunk), headers => {
      const header = config.provider === "anthropic" ? "request-id" : "x-request-id";
      const value = headers?.get?.(header);
      if (value && value !== config.key) row.supplierRef = supplierReference(config.provider, value);
    });
    row.status = signal?.aborted ? "cancelled" : result.ok ? "completed" : result.problem;
    if (row.tokens && result.ok && (!row.reportedModel || row.reportedModel === config.model)) {
      row.estimate = estimate(row.tokens, config.rates);
    }
    return result;
  } finally {
    if (row.status === "pending") row.status = "interrupted";
    row.finishedAt = Date.now();
    total--;
    const left = active.get(userId) - 1;
    if (left) active.set(userId, left);
    else active.delete(userId);
  }
}
