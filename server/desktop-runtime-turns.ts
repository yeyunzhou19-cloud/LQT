/** A paired desktop opens one 灵启途 turn for each runtime task that is waiting on evidence.
 * The pay process does not run those tools. This module only calls the desktop's sendTurn. */

import { companyPayOrigin, companyTaskTurnAllowed, desktopSessionToken, replayDesktopOutbox } from "../commercial/desktop-evidence.mjs";
import type { ApprovalMode } from "../shared/approval-mode.ts";
import type { SendTurnInput } from "./contracts.ts";
import { onLingqituDesktopSessionChange } from "./lingqitu-desktop.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LEVELS = new Set<ApprovalMode>(["ask", "edits", "auto", "full"]);

export interface BotInventoryEntry {
  id: string;
  name?: string;
  enabled?: boolean;
  /** Short job role/title for capability matching. Untrusted display text, never a system instruction. */
  title?: string;
  /** Short specialty summary for capability matching. Never includes soul, prompts, paths, or secrets. */
  description?: string;
  /** Enabled skill identifiers assigned to this bot (names only, no source code). */
  skills?: string[];
}

export interface DesktopRuntimeHost {
  token: () => string;
  payOrigin: string;
  fetchImpl?: typeof fetch;
  sendTurn: (turn: SendTurnInput) => Promise<unknown>;
  integrations?: () => SendTurnInput["integrations"] | undefined;
  cwd?: () => string | undefined;
  /** The existing bots on this desktop, reported to the cloud so tasks can be dispatched to them. */
  bots?: () => BotInventoryEntry[];
  guardedBotTurns?: boolean;
  running?: boolean;
  stopped?: boolean;
  seenToken?: string;
  opened?: Set<string>;
  reportedBots?: string;
  inventoryAt?: number;
  desktopId?: string;
  outboxPath?: string;
  ownerUserId?: () => string | undefined;
  resolvedOwnerUserId?: string;
  onResolvedOwnerUserId?: (userId: string | undefined) => void;
}

interface AwaitingTask {
  taskId: string;
  assignmentId: string;
  desktopId: string;
  capability: string;
  action: string;
  text: string;
  /** The existing bot this task was dispatched to, when the assignee is a `bot:<id>` capability. */
  botId?: string;
}

const BOT_REF = /^bot:([A-Za-z0-9._:-]{1,80})$/;

interface GrantRow {
  capability?: string;
  expiresAt?: string;
  action?: string;
  resourceScope?: string;
  decisionMode?: string;
  revokedAt?: string;
  createdAt?: string;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function turnKey(task: AwaitingTask): string {
  return task.botId ? `${task.taskId}:${task.assignmentId.toLowerCase()}` : task.taskId;
}

function awaitingFrom(payload: unknown): AwaitingTask[] {
  const goals = record(record(payload)?.coreAgent)?.goals;
  const tasks: AwaitingTask[] = [];
  for (const goal of Array.isArray(goals) ? goals : []) {
    const rows = record(goal)?.tasks;
    for (const row of Array.isArray(rows) ? rows : []) {
      const task = record(row);
      const next = record(record(task?.execution)?.next);
      if (!task || task.status !== "verifying" || next?.kind !== "await_evidence") continue;
      const taskId = typeof task.id === "string" && UUID.test(task.id) ? task.id.toLowerCase() : "";
      const named = typeof next.taskId === "string" && UUID.test(next.taskId) ? next.taskId.toLowerCase() : "";
      const action = typeof next.action === "string" ? next.action.trim() : "";
      if (!taskId || (named && named !== taskId) || !companyTaskTurnAllowed(action)) continue;
      const brief = typeof task.brief === "string" ? task.brief.trim() : "";
      const title = typeof task.title === "string" ? task.title.trim() : "";
      const capability = typeof task.assigneeRef === "string" ? task.assigneeRef : "";
      const botId = BOT_REF.exec(capability)?.[1];
      if (capability.startsWith("bot:") && !botId) continue;
      const assignmentId = typeof task.runtimeAssignmentId === "string" ? task.runtimeAssignmentId : "";
      const execution = record(task.execution);
      const desktopId = typeof execution?.botDesktopId === "string" ? execution.botDesktopId : "";
      if (botId && (!desktopId || !UUID.test(assignmentId))) continue;
      tasks.push({ taskId, assignmentId, desktopId, capability, action, text: (brief || title).slice(0, 4000), ...(botId ? { botId } : {}) });
    }
  }
  return tasks;
}

function approvalFor(grants: GrantRow[], task: AwaitingTask): ApprovalMode {
  const scope = `tasks/${task.taskId}.txt`;
  let found: GrantRow | null = null;
  for (const grant of grants) {
    if (grant.capability !== task.capability || grant.action !== task.action || grant.resourceScope !== scope || grant.revokedAt) continue;
    if (grant.expiresAt && !(Date.parse(grant.expiresAt) > Date.now())) continue;
    if (!found || String(grant.createdAt) > String(found.createdAt)) found = grant;
  }
  const mode = found?.decisionMode;
  return mode && LEVELS.has(mode as ApprovalMode) ? mode as ApprovalMode : "ask";
}

async function readJson(fetchImpl: typeof fetch, origin: string, token: string, path: string): Promise<unknown> {
  const response = await fetchImpl(`${origin}${path}`, {
    method: "GET",
    headers: { accept: "application/json", authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response?.ok) return null;
  try { return await response.json(); } catch { return null; }
}

function grantsFrom(payload: unknown): GrantRow[] {
  const grants = record(payload)?.grants;
  return Array.isArray(grants) ? grants.filter((row): row is GrantRow => Boolean(record(row))) : [];
}

const SKILL_NAME = /^[A-Za-z0-9._:-]{1,80}$/;

function cleanProfileText(value: unknown, max: number): string {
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

/** Report this desktop's bots to the cloud capability inventory, once per change. */
async function syncBotInventory(host: DesktopRuntimeHost, transport: { token: string; payOrigin: string; fetchImpl: typeof fetch }): Promise<void> {
  if (!host.bots) return;
  const bots = host.bots().flatMap((bot) => {
    const id = typeof bot?.id === "string" && BOT_REF.test(`bot:${bot.id}`) ? bot.id : "";
    if (!id) return [];
    const row: BotInventoryEntry = { id };
    const name = cleanProfileText(bot.name, 80);
    if (name) row.name = name;
    if (bot.enabled === false) row.enabled = false;
    const title = cleanProfileText(bot.title, 80);
    if (title) row.title = title;
    const description = cleanProfileText(bot.description, 300);
    if (description) row.description = description;
    if (Array.isArray(bot.skills)) {
      const skills = [...new Set(bot.skills.map((s) => (typeof s === "string" ? s.trim() : "")).filter((s) => SKILL_NAME.test(s)))].sort().slice(0, 24);
      if (skills.length) row.skills = skills;
    }
    return [row];
  });
  const fingerprint = JSON.stringify(
    bots.map((bot) => [bot.id, bot.name ?? "", bot.enabled === false, bot.title ?? "", bot.description ?? "", bot.skills ?? []]).sort(),
  );
  if (host.reportedBots === fingerprint && Date.now() - (host.inventoryAt ?? 0) < 15_000) return;
  try {
    const response = await transport.fetchImpl(`${transport.payOrigin}/api/core-agent/inventory`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: `Bearer ${transport.token}`,
      },
      body: JSON.stringify({ bots }),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response?.ok) return;
    const report = record(await response.json());
    if (typeof report?.desktopId !== "string") return;
    host.desktopId = report.desktopId;
    host.reportedBots = fingerprint;
    host.inventoryAt = Date.now();
  } catch {
    return;
  }
}

/** Tell the company cloud that this desktop opened a turn, or that the turn failed. Neither call is evidence. */
export async function reportDesktopTurn(
  transport: { token: string; payOrigin: string; fetchImpl?: typeof fetch },
  taskId: string,
  event: "opened" | "failed" | "reserve" | "check",
  assignmentId?: string,
  claimId?: string,
): Promise<{ approvalMode: ApprovalMode } | null> {
  const token = desktopSessionToken(transport.token);
  const origin = companyPayOrigin(transport.payOrigin);
  if (!token || !origin) return null;
  const fetchImpl = transport.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(`${origin}/api/core-agent/tasks/${taskId}/desktop-turn`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        event,
        ...(claimId ? { claimId } : {}),
        ...(assignmentId ? { assignmentId } : {}),
        ...(assignmentId && (event === "opened" || event === "check") ? { quotaProtocol: 1 } : {}),
      }),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response?.ok) return null;
    const payload = record(await response.json());
    if (event === "reserve" && payload?.reserved !== true) return null;
    if (event === "check" && payload?.checked !== true) return null;
    const mode = payload?.approvalMode;
    return { approvalMode: typeof mode === "string" && LEVELS.has(mode as ApprovalMode) ? mode as ApprovalMode : "ask" };
  } catch {
    return null;
  }
}

/** Look up runtime tasks that are waiting, and open one real turn for each that this desktop has not opened. */
export async function syncDesktopRuntimeTurns(host: DesktopRuntimeHost): Promise<number> {
  if (host.running || host.stopped) return 0;
  const token = desktopSessionToken(host.token());
  const origin = companyPayOrigin(host.payOrigin);
  const fetchImpl = host.fetchImpl ?? fetch;
  if (!token || !origin) return 0;
  if (!host.opened) host.opened = new Set();
  host.running = true;
  try {
    if (host.seenToken !== token) {
      host.seenToken = token;
      host.opened.clear();
      host.reportedBots = undefined;
      host.desktopId = undefined;
      host.resolvedOwnerUserId = undefined;
      host.onResolvedOwnerUserId?.(undefined);
    }
    const transport = { token, payOrigin: origin, fetchImpl };
    await syncBotInventory(host, transport);
    const corePayload = await readJson(fetchImpl, origin, token, "/api/core-agent");
    const coreObj = record(record(corePayload)?.coreAgent);
    const serverOwner = typeof coreObj?.userId === "string" ? coreObj.userId.trim() : (typeof coreObj?.ownerUserId === "string" ? coreObj.ownerUserId.trim() : "");
    if (serverOwner) {
      host.resolvedOwnerUserId = serverOwner;
      host.onResolvedOwnerUserId?.(serverOwner);
    }
    const outboxOwner = host.ownerUserId?.()?.trim() || host.resolvedOwnerUserId || "";
    if (host.outboxPath && outboxOwner) {
      await replayDesktopOutbox(host.outboxPath, { ...transport, ownerUserId: outboxOwner }).catch(() => undefined);
    }
    const tasks = awaitingFrom(corePayload);
    if (host.stopped) return 0;
    const waiting = new Set(tasks.map(turnKey));
    for (const id of host.opened) if (!waiting.has(id)) host.opened.delete(id);
    const grants = grantsFrom(await readJson(fetchImpl, origin, token, "/api/core-agent/grants"));
    let opened = 0;
    for (const task of tasks) {
      if (host.stopped || !task.text || host.opened.has(turnKey(task))) continue;
      const still = awaitingFrom(await readJson(fetchImpl, origin, token, "/api/core-agent"));
      if (host.stopped || desktopSessionToken(host.token()) !== token) break;
      if (!still.some((row) => row.taskId === task.taskId
        && row.assignmentId === task.assignmentId && row.capability === task.capability && row.desktopId === task.desktopId
        && row.action === task.action && row.text === task.text)) continue;
      const botPresent = () => host.bots?.().some((bot) => bot.id === task.botId && bot.enabled !== false);
      const claimId = task.botId && host.guardedBotTurns ? crypto.randomUUID() : undefined;
      let approvalMode = approvalFor(grants, task);
      if (task.botId) {
        if (task.desktopId !== host.desktopId || !botPresent()) continue;
        const claimed = await reportDesktopTurn(transport, task.taskId, claimId ? "reserve" : "opened", task.assignmentId, claimId);
        if (!claimed) continue;
        approvalMode = claimed.approvalMode;
        if (host.stopped || desktopSessionToken(host.token()) !== token || !botPresent()) continue;
      }
      const checkDesktopTools = async () => {
        const active = () => !host.stopped && desktopSessionToken(host.token()) === token
          && host.desktopId === task.desktopId && botPresent();
        if (!active()) throw new Error("Desktop binding changed.");
        const live = await reportDesktopTurn(transport, task.taskId, "check", task.assignmentId, claimId);
        if (!live || live.approvalMode !== approvalMode || !active()) throw new Error("Desktop grant changed.");
        host.opened?.add(turnKey(task));
      };
      if (!claimId) host.opened.add(turnKey(task));
      opened += 1;
      const integrations = host.integrations?.();
      try {
        const cwd = host.cwd?.();
        await host.sendTurn({
          threadId: task.botId ? `bot-${task.botId}-task-${task.taskId}` : `company-task-${task.taskId}`,
          text: task.text,
          companyTask: { taskId: task.taskId, action: task.action, ...(task.botId ? { assignmentId: task.assignmentId } : {}) },
          ...(task.botId ? { botId: task.botId } : {}),
          ...(cwd ? { cwd } : {}),
          approvalMode,
          ...(claimId ? { checkDesktopTools } : {}),
          ...(integrations ? { integrations } : {}),
        });
        if (!task.botId) await reportDesktopTurn(transport, task.taskId, "opened");
      } catch {
        host.opened.delete(turnKey(task));
        await reportDesktopTurn(transport, task.taskId, "failed", task.botId ? task.assignmentId : undefined);
      }
    }
    return opened;
  } catch {
    return 0;
  } finally {
    host.running = false;
  }
}

/** Poll while this computer holds a paired desktop token. The first lookup is `started`. */
export function installDesktopRuntimeTurns(host: DesktopRuntimeHost, intervalMs = 4000): { stop: () => void; started: Promise<void> } {
  if (!host.opened) host.opened = new Set();
  let timer: ReturnType<typeof setInterval> | null = null;
  const kick = () => {
    if (host.stopped) return;
    if (!desktopSessionToken(host.token())) {
      if (timer) clearInterval(timer);
      timer = null;
      return;
    }
    void syncDesktopRuntimeTurns(host);
    if (timer) return;
    timer = setInterval(() => { void syncDesktopRuntimeTurns(host); }, intervalMs);
    timer.unref?.();
  };
  const started = syncDesktopRuntimeTurns(host).then(() => undefined, () => undefined).finally(kick);
  const stopListen = onLingqituDesktopSessionChange(kick);
  return {
    started,
    stop: () => {
      host.stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      stopListen();
    },
  };
}
