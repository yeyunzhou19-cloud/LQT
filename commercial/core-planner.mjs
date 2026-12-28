/** Core Agent natural-language goal understanding and planning engine.
 * Layered validation flow adapted in spirit from Vercel AI SDK `parseCompleteOutput`
 * (https://github.com/vercel/ai @ a6c12c72f1161199639cee30df28d2ded9941fe2, Apache-2.0):
 *   raw model text -> JSON parse -> forbidden-field check -> Zod strictObject -> business validation.
 * Does NOT import the AI SDK; routes model calls exclusively through LQT's `routeLk666Chat`.
 * Planning never executes tools, grants permissions, or auto-accepts goals. */

import { lqtDirectKey } from "./model-gateway/registry.mjs";
import { routeLk666Chat } from "./lk666-route.mjs";
import { lk666Key, redactLk666Secret } from "./lk666.mjs";
import { formatMemoryContext } from "./memory.mjs";
import {
  PLANNER_LIMITS,
  findForbiddenModelField,
  planningOutputSchema,
  toGoalInput,
  validateCapabilityReferences,
  validateTaskReferences,
} from "./core-planner-schema.mjs";

const SYSTEM_PROMPT = [
  "你是灵启途 Core Agent 的目标规划引擎。只输出严格合法的 JSON，不要输出任何额外说明。",
  "你必须二选一：",
  '1) 若关键信息不足且影响计划可行性，输出：{"kind":"clarification","questions":[{"key":"english_key","question":"简短中文问题"}]}',
  '2) 若信息足够，输出：{"kind":"proposal","proposal":{"title":"...","description":"...","successCriteria":"...","milestones":[{"title":"...","order":1}],"tasks":[{"title":"任务一","brief":"...","doneWhen":"...","requiredCapabilities":["desktop-runtime"],"rationale":"..."},{"title":"任务二","brief":"...","doneWhen":"...","dependsOn":[0],"rationale":"依赖任务一完成"}]}}',
  "严格规则：",
  "- 禁止输出 ownerUserId、coreAgentId、goalId、runtimeAssignmentId、dispatchId、grantId、status、verified、passed、accepted、completionBasis、evidence、sideEffectStatus。",
  "- 禁止虚构用户未提供的约束或声称任务已完成。",
  "- 仅引用提供的可用能力列表；若无需特定能力可省略 requiredCapabilities。",
  "- 简单且信息充分的目标直接生成计划，避免反复提问。",
].join("\n");

function clip(value, max) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  return [...trimmed].slice(0, max).join("");
}

export function buildPlanningPrompt({ sourceText, answers, agentContext, capabilities, memories } = {}) {
  const goalText = clip(sourceText, PLANNER_LIMITS.sourceTextMax);
  const parts = [`用户目标：${goalText}`];
  if (answers && typeof answers === "object" && !Array.isArray(answers)) {
    const entries = Object.entries(answers)
      .filter(([k, v]) => typeof k === "string" && k.trim() && typeof v === "string" && v.trim())
      .slice(0, PLANNER_LIMITS.maxQuestions);
    if (entries.length) {
      parts.push("用户补充说明：\n" + entries.map(([k, v]) => `- ${k.trim()}：${clip(v, PLANNER_LIMITS.textMax)}`).join("\n"));
    }
  }
  if (agentContext && typeof agentContext === "object") {
    const name = clip(agentContext.name, 80);
    const role = clip(agentContext.role, 200);
    if (name || role) parts.push(`当前主助理：${[name, role].filter(Boolean).join(" — ")}`);
  }
  if (Array.isArray(capabilities) && capabilities.length) {
    const lines = capabilities
      .map((c) => {
        if (typeof c === "string") return c.trim();
        if (!c || typeof c.id !== "string" || !c.id.trim()) return "";
        const id = c.id.trim();
        const status = c.availability === "available" ? "在线" : c.availability === "offline" ? "离线" : c.availability === "unavailable" ? "禁用/不可用" : "";
        const role = typeof c.role === "string" && c.role.trim() ? `角色=${clip(c.role, 40)}` : "";
        const skills = Array.isArray(c.skills) && c.skills.length ? `技能=${c.skills.slice(0, 10).join("/")}` : "";
        const meta = [status, role, skills].filter(Boolean).join(" ");
        return meta ? `${id}(${meta})` : id;
      })
      .filter(Boolean)
      .slice(0, 40);
    if (lines.length) parts.push(`当前账户能力摘要（仅可引用这些 ID；离线或禁用能力需向用户说明）：${lines.join(", ")}`);
  }
  const memoryBlock = formatMemoryContext(memories, { query: goalText, limit: 12, maxChars: 1600 });
  if (memoryBlock) parts.push(memoryBlock);
  return [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: parts.join("\n\n") },
  ];
}

function extractJsonObject(rawText) {
  const text = typeof rawText === "string" ? rawText.trim() : "";
  if (!text) return "";
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : text;
}

/** Parse and validate raw model output text using layered checks. */
export function parsePlanningOutput(rawText) {
  const candidate = extractJsonObject(rawText);
  if (!candidate) {
    return { ok: false, reason: "empty_output", message: "模型未返回有效规划内容。" };
  }
  let parsed;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    return { ok: false, reason: "invalid_json", message: "模型输出不是合法 JSON。" };
  }
  const forbidden = findForbiddenModelField(parsed);
  if (forbidden) {
    return {
      ok: false,
      reason: "forbidden_field",
      field: forbidden.field,
      message: `模型输出包含不允许的字段：${forbidden.field}`,
    };
  }
  const checked = planningOutputSchema.safeParse(parsed);
  if (!checked.success) {
    return {
      ok: false,
      reason: "schema_invalid",
      issues: checked.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      message: "模型输出的计划结构不符合要求。",
    };
  }
  return { ok: true, data: checked.data };
}

/** Run semantic validation and adapt a validated proposal to `readGoalInput()`. */
export function validatePlanningProposal(proposal, { allowedCapabilities } = {}) {
  const refCheck = validateTaskReferences(proposal.tasks);
  if (!refCheck.ok) {
    return {
      ok: false,
      reason: refCheck.reason,
      message: refCheck.reason === "dependency_cycle" ? "计划任务存在循环依赖。" : "计划任务引用了无效的任务编号。",
    };
  }
  if (Array.isArray(allowedCapabilities)) {
    const capCheck = validateCapabilityReferences(proposal.tasks, allowedCapabilities);
    if (!capCheck.ok) {
      return {
        ok: false,
        reason: capCheck.reason,
        capability: capCheck.capability,
        message: `计划引用了当前账户不可用的能力：${capCheck.capability}`,
      };
    }
  }
  const { goalInput, planningMeta } = toGoalInput(proposal);
  return { ok: true, goalInput, planningMeta };
}

/** Generate a structured clarification or validated Core Plan draft candidate.
 * Never fabricates a hardcoded plan when company model credentials are missing. */
export async function generateCorePlan({
  sourceText,
  answers = {},
  agentContext = null,
  capabilities = [],
  memories = [],
  env = process.env,
  fetchImpl = fetch,
  signal,
  chatFn,
} = {}) {
  const cleanedSource = clip(sourceText, PLANNER_LIMITS.sourceTextMax + 1);
  if (!cleanedSource) {
    return { ok: false, status: 400, reason: "missing_source_text", message: "先写你的目标原话。" };
  }
  if ([...cleanedSource].length > PLANNER_LIMITS.sourceTextMax) {
    return { ok: false, status: 400, reason: "source_text_too_long", message: "目标描述太长了。" };
  }
  const allowedCapabilities = Array.isArray(capabilities)
    ? capabilities.map((c) => typeof c === "string" ? c.trim() : (typeof c?.id === "string" ? c.id.trim() : "")).filter(Boolean)
    : [];

  const messages = buildPlanningPrompt({ sourceText: cleanedSource, answers, agentContext, capabilities, memories });
  let rawText = "";
  if (typeof chatFn === "function") {
    const res = await chatFn({ messages, signal });
    if (res?.unavailable) {
      return { ok: false, status: 503, unavailable: true, reason: "model_unavailable", message: "规划模型服务暂不可用，请稍后重试。" };
    }
    rawText = typeof res?.text === "string" ? res.text : "";
  } else {
    const key = lqtDirectKey(env, { purpose: "planner" }) ?? lk666Key(env);
    if (!key) {
      return { ok: false, status: 503, unavailable: true, reason: "model_unavailable", message: "规划模型服务暂不可用，请稍后重试。" };
    }
    let res;
    try {
      res = await routeLk666Chat({ messages, purpose: "planner" }, env, fetchImpl, signal);
    } catch {
      return { ok: false, status: 503, unavailable: true, reason: "model_error", message: "规划模型服务暂不可用，请稍后重试。" };
    }
    const safe = redactLk666Secret(res?.ok === true && typeof res.text === "string" ? res.text.trim() : "", key);
    rawText = typeof safe === "string" ? safe : "";
  }

  const parsed = parsePlanningOutput(rawText);
  if (!parsed.ok) {
    return { ok: false, status: 502, reason: parsed.reason, message: parsed.message };
  }
  if (parsed.data.kind === "clarification") {
    return { ok: true, kind: "clarification", questions: parsed.data.questions };
  }
  const validated = validatePlanningProposal(parsed.data.proposal, {
    allowedCapabilities,
  });
  if (!validated.ok) {
    return { ok: false, status: 502, reason: validated.reason, message: validated.message };
  }
  return {
    ok: true,
    kind: "proposal",
    goalInput: validated.goalInput,
    planningMeta: validated.planningMeta,
  };
}
