import { pathToFileURL } from "node:url";
import { lqtDirectKey, selectableModels } from "./registry.mjs";

// Offline checks return only counts and fixed diagnostic codes, never environment values.
export function checkGateway(env) {
  const issues = new Set();
  if (env.LQT_GATEWAY_ONLY !== "1") issues.add("legacy_lock_required");
  if (!lqtDirectKey(env)) issues.add("chat_unavailable");
  for (const name of ["LQT_MODEL_CONCURRENCY", "LQT_USER_CONCURRENCY", "LQT_MODEL_DAILY", "LQT_MODEL_RETENTION_DAYS"]) {
    if (env[name] !== undefined && !/^[1-9]\d{0,8}$/.test(env[name])) issues.add("invalid_limit");
  }
  if (env.LQT_MODEL_REGISTRY !== undefined) {
    let spec;
    try { spec = JSON.parse(env.LQT_MODEL_REGISTRY); } catch { issues.add("invalid_json"); }
    if (!Array.isArray(spec?.models) || spec.models.length > 64 || spec.version !== 1) issues.add("invalid_registry");
    else {
      for (const row of spec.models) {
        if (row?.enabled === false) continue;
        if (!row?.id || !lqtDirectKey(env, { model: row.id })) issues.add("invalid_model");
      }
      for (const [key, map] of [["routes", spec.routes], ["bots", spec.bots]]) {
        if (map === undefined) continue;
        if (!map || typeof map !== "object" || Array.isArray(map)) { issues.add("invalid_routes"); continue; }
        for (const [name, id] of Object.entries(map)) {
          if (!name || (key === "routes" && !["chat", "desktop", "screen", "hosted", "planner"].includes(name))
              || !id || !lqtDirectKey(env, { model: id })) issues.add("invalid_route");
        }
      }
      if (!spec.defaultModel || !lqtDirectKey(env, { model: spec.defaultModel })) issues.add("invalid_default");
    }
  } else if (!["openai", "anthropic"].includes(env.LQT_DIRECT_PROVIDER)) {
    issues.add("use_approved_registry");
  }
  return { ok: issues.size === 0, issues: [...issues], selectable: selectableModels(env)?.length ?? 0 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = checkGateway(process.env);
  console.log(JSON.stringify(result));
  if (!result.ok) process.exitCode = 1;
}
