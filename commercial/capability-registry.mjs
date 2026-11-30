/** Commercial capabilities a core agent may discover.
 * Company catalog chat, a paired desktop runtime, skills, and MCP tools.
 * An own engine or a self-hosted server is not a commercial capability. */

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

function action(name, risk, permission) {
  return {
    name,
    risk,
    input: { brief: "string" },
    output: { evidence: "object" },
    permission,
  };
}

export function companyHostedChat() {
  return {
    id: "company-hosted-chat",
    kind: "hosted-chat",
    title: "公司云托管对话",
    environment: "cloud",
    availability: "available",
    commercial: true,
    models: COMPANY_CATALOG.map((row) => row.id),
    actions: [
      action("converse", "R0", { path: "scope" }),
      action("send", "R2", { path: "nod", nod: "outbound" }),
      action("spend", "R3", { path: "nod", nod: "spend" }),
    ],
  };
}

function desktopRuntime(paired) {
  return {
    id: "desktop-runtime",
    kind: "runtime-bot",
    title: "已登录桌面",
    environment: "local",
    availability: paired ? "available" : "offline",
    commercial: true,
    actions: [
      action("read", "R0", { path: "scope" }),
      action("work", "R1", { path: "approval-mode" }),
    ],
  };
}

function localComputer(execution) {
  const open = execution?.enabled === true && execution?.confirmed === true;
  return {
    id: "local-computer",
    kind: "local-computer",
    title: "操作这台电脑",
    environment: "local",
    availability: open ? "available" : "unavailable",
    commercial: true,
    actions: [
      action("read", "R0", { path: "scope" }),
      action("work", "R1", { path: "approval-mode" }),
      action("send", "R2", { path: "nod", nod: "outbound" }),
      action("spend", "R3", { path: "nod", nod: "spend" }),
      action("delete", "R3", { path: "nod", nod: "delete" }),
    ],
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
    actions: [action("run", "R1", { path: "approval-mode" })],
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
  const tools = Array.isArray(server.tools) ? server.tools : [{ name: "read" }];
  const actions = [];
  for (const tool of tools) {
    const toolName = cleanName(tool?.name);
    if (!toolName || actions.some((row) => row.name === toolName)) continue;
    actions.push(action(toolName, "R1", { path: "approval-mode" }));
  }
  if (!actions.length) actions.push(action("read", "R0", { path: "scope" }));
  return {
    id: `mcp:${name}`,
    kind: "mcp",
    title: name,
    environment,
    availability,
    commercial: true,
    actions,
  };
}

/** Drops secrets, own engines, and self-hosted entries. Names only. */
export function sanitizeInventory(body) {
  const source = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const skills = [];
  const mcp = [];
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
  return { skills, mcp };
}

export function buildRegistry({ desktopPaired = false, localExecution = null, inventory = null } = {}) {
  const clean = sanitizeInventory(inventory);
  const capabilities = [companyHostedChat(), desktopRuntime(desktopPaired), localComputer(localExecution)];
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
