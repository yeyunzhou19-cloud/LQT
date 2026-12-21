/** Pure, deterministic, explainable Bot capability matcher for LQT Core Agent.
 * Dynamic candidate eligibility filtering adapted in spirit from OpenAI Agents SDK
 * `getEnabledHandoffs()` / `handoff({ isEnabled })`
 * (https://github.com/openai/openai-agents-js @ e6ecda0cff9cfa2191c1710a637fe093cd0c7d46, MIT).
 * Does NOT import the Agents SDK, never executes tools, and never grants authorization. */

function normalizeRequirements(task) {
  const raw = Array.isArray(task?.requiredCapabilities) ? task.requiredCapabilities : [];
  const requiredBots = [];
  const requiredSkills = [];
  const otherRequirements = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const cap = item.trim();
    if (!cap) continue;
    if (cap.startsWith("bot:")) requiredBots.push(cap.slice(4));
    else if (cap.startsWith("skill:")) requiredSkills.push(cap.slice(6));
    else otherRequirements.push(cap);
  }
  return {
    requiredBots: [...new Set(requiredBots)],
    requiredSkills: [...new Set(requiredSkills)],
    otherRequirements: [...new Set(otherRequirements)],
  };
}

function softTokens(text) {
  if (typeof text !== "string") return [];
  const normalized = text.toLowerCase();
  const latin = normalized.match(/[a-z0-9]{2,}/g) ?? [];
  const cjk = normalized.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  // Include 2-char CJK bigrams for deterministic phrase overlap without embeddings.
  const bigrams = [];
  for (const run of cjk) {
    if (run.length <= 2) bigrams.push(run);
    else {
      for (let i = 0; i <= run.length - 2; i += 1) bigrams.push(run.slice(i, i + 2));
    }
  }
  return [...new Set([...latin, ...bigrams])];
}

function softRelevance(task, bot) {
  const taskText = `${task?.title ?? ""} ${task?.brief ?? ""}`;
  // Deliberately score only against role/description (never bot display name alone).
  const profileText = `${bot?.role ?? ""} ${bot?.description ?? ""}`;
  if (!taskText.trim() || !profileText.trim()) return 0;
  const taskSet = new Set(softTokens(taskText));
  const profileTokens = softTokens(profileText);
  let hits = 0;
  for (const tok of profileTokens) {
    if (taskSet.has(tok)) hits += 1;
  }
  return hits;
}

function hasLiveGrant(grants, taskId, capabilityId, now) {
  if (!Array.isArray(grants) || !taskId) return false;
  const scope = `tasks/${taskId}.txt`;
  return grants.some((grant) => {
    if (!grant || grant.resourceScope !== scope || grant.capability !== capabilityId) return false;
    if (grant.revokedAt) return false;
    if (grant.expiresAt && !(Date.parse(grant.expiresAt) > now)) return false;
    return true;
  });
}

function isEnabledBot(cap) {
  if (!cap || cap.kind !== "bot" || cap.commercial !== true) return false;
  return cap.availability !== "unavailable";
}

/** Match a task against the current account's sanitized capability registry.
 * Pure function: identical inputs always produce identical output order and reasons. */
export function matchTaskBots({
  task,
  capabilities = [],
  grants = [],
  dependencyState = null,
  now = Date.now(),
} = {}) {
  const taskId = typeof task?.id === "string" ? task.id : "";
  const req = normalizeRequirements(task);
  const missingHard = [
    ...req.requiredBots.map((id) => `bot:${id}`),
    ...req.requiredSkills.map((name) => `skill:${name}`),
  ];

  if (task?.sideEffectStatus === "unknown" || dependencyState?.unknownSideEffect === true) {
    return {
      taskId,
      status: "unknown_side_effect",
      recommendedBotId: null,
      missingCapabilities: [],
      blockingTaskIds: [],
      candidates: [],
      reasons: ["任务存在未知副作用状态，禁止重复推荐或派发。"],
    };
  }

  if (dependencyState?.blocked === true) {
    const blockingTaskIds = Array.isArray(dependencyState.blockingTaskIds)
      ? [...dependencyState.blockingTaskIds].filter((id) => typeof id === "string" && id).sort()
      : [];
    return {
      taskId,
      status: "blocked_dependency",
      recommendedBotId: null,
      missingCapabilities: [],
      blockingTaskIds,
      candidates: [],
      reasons: ["前置依赖任务尚未完成，暂不可派发。"],
    };
  }

  const botRows = (Array.isArray(capabilities) ? capabilities : []).filter((c) => c && c.kind === "bot" && c.botId);
  const candidates = [];

  for (const bot of botRows) {
    const botId = String(bot.botId);
    const botSkills = new Set(Array.isArray(bot.skills) ? bot.skills : []);
    const matchedCapabilities = [];
    const missingCapabilities = [];
    const reasons = [];

    const explicitBotMatch = req.requiredBots.includes(botId);
    if (req.requiredBots.length) {
      if (explicitBotMatch) {
        matchedCapabilities.push(`bot:${botId}`);
        reasons.push("匹配任务明确指定的 Bot");
      } else {
        for (const id of req.requiredBots) missingCapabilities.push(`bot:${id}`);
      }
    }

    for (const skill of req.requiredSkills) {
      if (botSkills.has(skill)) {
        matchedCapabilities.push(`skill:${skill}`);
        reasons.push(`已启用所需技能：${skill}`);
      } else {
        missingCapabilities.push(`skill:${skill}`);
      }
    }

    const enabled = isEnabledBot(bot);
    const online = bot.availability === "available";
    const softScore = softRelevance(task, bot);

    if (!enabled) reasons.push("机器人已禁用");
    else if (!online) reasons.push("当前桌面离线");
    else reasons.push("桌面在线");

    if (softScore > 0) reasons.push("专业角色/描述与任务内容相关");
    if (missingCapabilities.length > 0) reasons.push(`缺少必需能力：${missingCapabilities.join("、")}`);

    const authorization = hasLiveGrant(grants, taskId, bot.id, now) ? "granted" : "approval_required";
    const hardSatisfied = missingCapabilities.length === 0;
    const eligible = enabled && online && hardSatisfied;

    candidates.push({
      botId,
      capabilityId: bot.id,
      name: bot.title || botId,
      ...(bot.role ? { role: bot.role } : {}),
      ...(bot.desktopId ? { desktopId: bot.desktopId } : {}),
      availability: bot.availability || "unavailable",
      authorization,
      matchedCapabilities: matchedCapabilities.sort(),
      missingCapabilities: missingCapabilities.sort(),
      reasons,
      eligible,
      explicitBotMatch,
      softScore,
    });
  }

  candidates.sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    if (a.explicitBotMatch !== b.explicitBotMatch) return a.explicitBotMatch ? -1 : 1;
    if (a.missingCapabilities.length !== b.missingCapabilities.length) return a.missingCapabilities.length - b.missingCapabilities.length;
    if (a.matchedCapabilities.length !== b.matchedCapabilities.length) return b.matchedCapabilities.length - a.matchedCapabilities.length;
    if (a.softScore !== b.softScore) return b.softScore - a.softScore;
    return a.botId.localeCompare(b.botId);
  });

  const eligible = candidates.filter((c) => c.eligible);
  const cleanCandidates = candidates.map(({ explicitBotMatch: _e, softScore: _s, ...rest }) => rest);

  if (eligible.length === 1) {
    return {
      taskId,
      status: eligible[0].authorization === "granted" ? "matched" : "approval_required",
      recommendedBotId: eligible[0].botId,
      missingCapabilities: [],
      blockingTaskIds: [],
      candidates: cleanCandidates,
      reasons: eligible[0].reasons,
    };
  }

  if (eligible.length > 1) {
    const top = eligible[0];
    const runner = eligible[1];
    const clearWinner = (top.explicitBotMatch && !runner.explicitBotMatch)
      || (top.matchedCapabilities.length > runner.matchedCapabilities.length)
      || (top.softScore > runner.softScore);
    return {
      taskId,
      status: clearWinner
        ? (top.authorization === "granted" ? "matched" : "approval_required")
        : "needs_selection",
      recommendedBotId: clearWinner ? top.botId : null,
      missingCapabilities: [],
      blockingTaskIds: [],
      candidates: cleanCandidates,
      reasons: clearWinner ? top.reasons : ["多个在线 Bot 均满足条件，请用户选择执行者。"],
    };
  }

  // No eligible bot: distinguish offline vs missing capability.
  const offlineSatisfied = candidates.filter((c) => c.availability === "offline" && c.missingCapabilities.length === 0);
  if (offlineSatisfied.length > 0) {
    return {
      taskId,
      status: "offline",
      recommendedBotId: null,
      missingCapabilities: [],
      blockingTaskIds: [],
      candidates: cleanCandidates,
      reasons: ["匹配的 Bot 当前桌面离线，暂不可直接派发。"],
    };
  }

  return {
    taskId,
    status: "missing_capability",
    recommendedBotId: null,
    missingCapabilities: missingHard.sort(),
    blockingTaskIds: [],
    candidates: cleanCandidates,
    reasons: missingHard.length
      ? [`当前没有可执行此任务的 Bot，缺少能力：${missingHard.join("、")}。`]
      : ["当前没有在线且可用的 Bot。"],
  };
}
