const prefixes = new Map([["openai", "gpt-"], ["anthropic", "claude-"], ["deepseek", "deepseek-"]]);
const cursors = new Map();

function validModel(provider, id) {
  return prefixes.has(provider) && typeof id === "string" && id.startsWith(prefixes.get(provider))
    && /^[a-z0-9][a-z0-9.-]{4,127}$/.test(id);
}

function validKey(key) {
  return typeof key === "string" && /^[!-~]{8,512}$/.test(key);
}

// Only the server registry may name a credential. Its prefix must match the destination.
function registered(env, { model, purpose = "chat", botId }, rotate) {
  let spec;
  try { spec = JSON.parse(env.LQT_MODEL_REGISTRY); } catch { return {}; }
  if (spec?.version !== 1 || !Array.isArray(spec.models) || spec.models.length > 64) return {};
  for (const map of [spec.bots, spec.routes]) {
    if (map !== undefined && (!map || typeof map !== "object" || Array.isArray(map))) return {};
  }
  const id = model || (botId && Object.hasOwn(spec.bots ?? {}, botId) ? spec.bots[botId]
    : purpose && Object.hasOwn(spec.routes ?? {}, purpose) ? spec.routes[purpose] : spec.defaultModel);
  const rows = spec.models.filter(row => row?.id === id);
  if (rows.length !== 1) return {};
  const row = rows[0];
  if (!row || !validModel(row.provider, id) || row.enabled !== true || row.approved !== true) return {};
  if (row.allowedPlans !== undefined || row.allowedRegions !== undefined) return {};
  if (row.capabilities !== undefined && (!row.capabilities || typeof row.capabilities !== "object" || Array.isArray(row.capabilities)
      || Object.entries(row.capabilities).some(([name, value]) => !["images", "streaming", "tools"].includes(name) || typeof value !== "boolean"))) return {};
  const prefix = "LQT_" + row.provider.toUpperCase() + "_API_KEY";
  const refs = row.keys ?? [prefix];
  if (!Array.isArray(refs) || !refs.length || refs.length > 16 || new Set(refs).size !== refs.length
      || refs.some(ref => typeof ref !== "string" || !new RegExp("^" + prefix + "(_[A-Z0-9]+)?$").test(ref) || !validKey(env[ref]))) return {};
  const index = (cursors.get(id) ?? 0) % refs.length;
  if (rotate) cursors.set(id, (index + 1) % refs.length);
  return { provider: row.provider, model: id, key: env[refs[index]], keyRef: refs[index], capabilities: row.capabilities, rates: row.rates };
}

export function directConfig(env, route = {}, rotate = false) {
  if (env?.LQT_MODEL_REGISTRY !== undefined) return registered(env, route, rotate);
  const provider = env?.LQT_DIRECT_PROVIDER;
  if (provider === "openai" || provider === "anthropic") {
    const model = env.LQT_DIRECT_MODEL;
    if (env.LQT_DIRECT_APPROVED !== provider || !validModel(provider, model)) return {};
    const keyRef = provider === "openai" ? "LQT_OPENAI_API_KEY" : "LQT_ANTHROPIC_API_KEY";
    return { provider, model, keyRef, key: env[keyRef] };
  }
  if (provider !== undefined && provider !== "deepseek") return {};
  if (provider === undefined && [env?.LQT_DIRECT_MODEL, env?.LQT_DIRECT_APPROVED,
    env?.LQT_OPENAI_API_KEY, env?.LQT_ANTHROPIC_API_KEY].some(value => value !== undefined)) return {};
  const key = env?.LQT_DEEPSEEK_API_KEY;
  if (provider === undefined && (key === undefined || key === "")) return env?.LQT_GATEWAY_ONLY === undefined ? null : {};
  const model = route.model === "deepseek-v4-pro" ? route.model : "deepseek-flash";
  return { provider: "deepseek", model, keyRef: "LQT_DEEPSEEK_API_KEY", key };
}

export function lqtDirectKey(env, route) {
  const config = directConfig(env, route);
  if (config === null) return null;
  return validKey(config.key) ? config.key : "";
}

// Public IDs are opt-in. Never serialize registry rows, credentials or private Bot routes.
export function selectableModels(env) {
  if (env?.LQT_MODEL_REGISTRY === undefined) return lqtDirectKey(env) === null ? undefined : [];
  let spec;
  try { spec = JSON.parse(env.LQT_MODEL_REGISTRY); } catch { return []; }
  if (!Array.isArray(spec?.models) || spec.models.length > 64) return [];
  return spec.models.flatMap(row => row?.selectable === true && validModel(row.provider, row.id)
    && lqtDirectKey(env, { model: row.id }) ? [{ id: row.id, label: row.id }] : []);
}
