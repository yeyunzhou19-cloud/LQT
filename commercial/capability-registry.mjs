/** Commercial capabilities a core agent may discover.
 * Company catalog chat, a paired desktop runtime, skills, and MCP tools.
 * An own engine or a self-hosted server is not a commercial capability.
 * Each action carries the executor dispatch runs. An action with no executor is omitted.
 * Reading a file the person named is not an executor here, so `read` is not offered. */

import { COMPANY_CATALOG } from "./company-catalog.mjs";

const OWN_ENGINE = /^(claude|codex|gemini|grok|openai|lingqitu-us|custom|self-host|selfhost)$/i;
const SELF_HOST = /self-host|selfhost|private-deploy|bring-your-own|byo/i;
const SECRET_KEY = /token|secret|password|authorization|bearer|api[-_]?key|cookie|header|env/i;
const NAME = /^[A-Za-z0-9._:-]{1,80}$/;

function cleanName(value) {
  if (typeof value !== "string") return "";
  const name = value.trim();
  if (!NAME.test(name) || OWN_ENGINE.test(name) || SELF_HOST.test(name)) return "";
  return name;
}

function cleanText(value, max) {
  if (typeof value !== "string") return "";
  let out = "";
  let lastSpace = false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) {
      if (!lastSpace) { out += " "; lastSpace = true; }
    } else {
      out += value[i];
      lastSpace = value[i] === " ";
    }
  }
  return out.trim().slice(0, max);
}

const EXECUTORS = new Set(["hosted", "effect", "file", "runtime"]);

function action(name, risk, permission, executor, availability = "available") {
  return {
    name,
    risk,
    input: { brief: "string" },
    output: { evidence: "object" },
    permission,
    executor,
    availability,
  };
}

export function companyHostedChat(hostedReady = false) {
  return {
    id: "company-hosted-chat",
    kind: "hosted-chat",
    title: "公司云托管对话",
    environment: "cloud",
    availability: "available",
    commercial: true,
    models: COMPANY_CATALOG.map((row) => row.id),
    actions: [
      action("converse", "R0", { path: "scope" }, "hosted", hostedReady ? "available" : "unavailable"),
      action("send", "R2", { path: "nod", nod: "outbound" }, "effect"),
      action("spend", "R3", { path: "nod", nod: "spend" }, "effect"),
    ],
  };
}

function desktopRuntime(paired) {
  const availability = paired ? "available" : "offline";
  return {
    id: "desktop-runtime",
    kind: "runtime-bot",
    title: "已登录桌面",
    environment: "local",
    availability,
    commercial: true,
    actions: [
      action("work", "R1", { path: "approval-mode" }, "runtime", availability),
    ],
  };
}

function localComputer(execution) {
  const open = execution?.enabled === true && execution?.confirmed === true;
  const availability = open ? "available" : "unavailable";
  return {
    id: "local-computer",
    kind: "local-computer",
    title: "操作这台电脑",
    environment: "local",
    availability,
    commercial: true,
    actions: [
      action("work", "R1", { path: "approval-mode" }, "runtime", availability),
      action("send", "R2", { path: "nod", nod: "outbound" }, "effect", availability),
      action("spend", "R3", { path: "nod", nod: "spend" }, "effect", availability),
      action("delete", "R3", { path: "nod", nod: "delete" }, "file", availability),
    ],
  };
}

/** An existing bot the desktop reports. The id is the bot's own id on the desktop;
 * the cloud keeps no secret and no engine config. Availability follows the paired
 * desktop, since the bot's turns and tools run there. */
function botCapability(bot, paired) {
  const id = cleanName(bot?.id);
  if (!id) return null;
  const enabled = bot?.enabled !== false;
  let availability = "unavailable";
  if (enabled && paired) availability = "available";
  else if (enabled) availability = "offline";
  const name = cleanText(bot?.name, 80);
  const role = cleanText(bot?.title, 80);
  const description = cleanText(bot?.description, 300);
  const skills = Array.isArray(bot?.skills) ? [...new Set(bot.skills.map(cleanName).filter(Boolean))].sort().slice(0, 24) : [];
  return {
    id: `bot:${id}`,
    kind: "bot",
    title: name || id,
    environment: "local",
    availability,
    commercial: true,
    botId: id,
    ...(role ? { role } : {}),
    ...(description ? { description } : {}),
    ...(skills.length ? { skills } : {}),
    actions: [action("work", "R1", { path: "approval-mode" }, "runtime", availability)],
  };
}

function skillCapability(skill, paired) {
  const name = cleanName(skill?.name);
  if (!name) return null;
  const enabled = skill.enabled === true;
  let availability = "unavailable";
  if (enabled && paired) availability = "available";
  else if (enabled) availability = "offline";
  return {
    id: `skill:${name}`,
    kind: "skill",
    title: name,
    environment: "local",
    availability,
    commercial: true,
    actions: [action("run", "R1", { path: "approval-mode" }, "runtime", availability)],
  };
}

function mcpCapability(server, paired) {
  const name = cleanName(server?.name);
  if (!name) return null;
  if (typeof server.runsOn === "string" && SELF_HOST.test(server.runsOn)) return null;
  const environment = server.runsOn === "cloud" ? "cloud" : "local";
  const enabled = server.enabled === true;
  let availability = "unavailable";
  if (enabled && (environment === "cloud" || paired)) availability = "available";
  else if (enabled) availability = "offline";
  const tools = Array.isArray(server.tools) ? server.tools : [];
  const actions = [];
  for (const tool of tools) {
    const toolName = cleanName(tool?.name);
    if (!toolName || toolName === "read" || actions.some((row) => row.name === toolName)) continue;
    actions.push(action(toolName, "R1", { path: "approval-mode" }, "runtime", availability));
  }
  const runnable = actions.length > 0;
  return {
    id: `mcp:${name}`,
    kind: "mcp",
    title: name,
    environment,
    availability: runnable ? availability : "unavailable",
    commercial: true,
    actions: runnable ? actions : [],
  };
}

/** The risk dispatch and approval use for one declared action. Unknown actions are not executable. */
export function contractRisk(declared) {
  if (!declared || !EXECUTORS.has(declared.executor)) return { risk: "R1", nod: null, executable: false };
  if (declared.permission?.path === "nod") {
    const nod = declared.permission.nod;
    if (nod !== "spend" && nod !== "outbound" && nod !== "delete") return { risk: "R3", nod: null, executable: false };
    return { risk: nod === "outbound" ? "R2" : "R3", nod, executable: true };
  }
  return { risk: declared.executor === "hosted" ? "R0" : "R1", nod: null, executable: true };
}

/** Drops secrets, own engines, and self-hosted entries. Names only. */
export function sanitizeInventory(body) {
  const source = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const skills = [];
  const mcp = [];
  const bots = [];
  for (const row of Array.isArray(source.bots) ? source.bots : []) {
    const id = cleanName(row?.id);
    if (!id || bots.some((item) => item.id === id)) continue;
    const kept = { id };
    const name = cleanText(row?.name, 80);
    if (name) kept.name = name;
    if (row?.enabled === false) kept.enabled = false;
    const title = cleanText(row?.title, 80);
    if (title) kept.title = title;
    const description = cleanText(row?.description, 300);
    if (description) kept.description = description;
    if (Array.isArray(row?.skills)) {
      const botSkills = [...new Set(row.skills.map(cleanName).filter(Boolean))].sort().slice(0, 24);
      if (botSkills.length) kept.skills = botSkills;
    }
    bots.push(kept);
  }
  for (const row of Array.isArray(source.skills) ? source.skills : []) {
    const name = cleanName(row?.name);
    if (!name || skills.some((item) => item.name === name)) continue;
    skills.push({ name, enabled: row?.enabled === true });
  }
  for (const row of Array.isArray(source.mcp) ? source.mcp : []) {
    const name = cleanName(row?.name);
    if (!name || mcp.some((item) => item.name === name)) continue;
    const tools = [];
    for (const tool of Array.isArray(row?.tools) ? row.tools : []) {
      const toolName = cleanName(tool?.name ?? tool);
      if (!toolName || tools.some((item) => item.name === toolName)) continue;
      tools.push({ name: toolName });
    }
    const kept = { name, enabled: row?.enabled === true, tools };
    if (row?.runsOn === "cloud" || row?.runsOn === "local") kept.runsOn = row.runsOn;
    for (const key of Object.keys(row ?? {})) {
      if (SECRET_KEY.test(key)) delete kept[key];
    }
    mcp.push(kept);
  }
  return { skills, mcp, bots };
}

export function buildRegistry({ desktopPaired = false, localExecution = null, inventory = null, hostedReady = false, botDesktops = null } = {}) {
  const clean = sanitizeInventory(inventory);
  const capabilities = [companyHostedChat(hostedReady === true), desktopRuntime(desktopPaired), localComputer(localExecution)];
  for (const bot of clean.bots) {
    const desktop = botDesktops?.get(bot.id);
    const row = botCapability(bot, botDesktops ? Boolean(desktop?.online) : desktopPaired);
    if (row) capabilities.push(desktop ? { ...row, desktopId: desktop.id } : row);
  }
  for (const skill of clean.skills) {
    const row = skillCapability(skill, desktopPaired);
    if (row) capabilities.push(row);
  }
  for (const server of clean.mcp) {
    const row = mcpCapability(server, desktopPaired);
    if (row) capabilities.push(row);
  }
  return capabilities.filter((row) => row.commercial === true && row.environment !== "self-host" && !OWN_ENGINE.test(row.id) && !SELF_HOST.test(row.kind));
}

export function findCapability(list, id) {
  if (typeof id !== "string" || !id) return null;
  return list.find((row) => row.id === id) ?? null;
}
