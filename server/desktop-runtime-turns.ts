/** A paired desktop opens one 灵启途 turn for each runtime task that is waiting on evidence.
 * The pay process does not run those tools. This module only calls the desktop's sendTurn. */

import { companyPayOrigin, companyTaskTurnAllowed, desktopSessionToken } from "../commercial/desktop-evidence.mjs";
import type { ApprovalMode } from "../shared/approval-mode.ts";
import type { SendTurnInput } from "./contracts.ts";
import { onLingqituDesktopSessionChange } from "./lingqitu-desktop.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LEVELS = new Set<ApprovalMode>(["ask", "edits", "auto", "full"]);

export interface DesktopRuntimeHost {
  token: () => string;
  payOrigin: string;
  fetchImpl?: typeof fetch;
  sendTurn: (turn: SendTurnInput) => Promise<unknown>;
  integrations?: () => SendTurnInput["integrations"] | undefined;
  running?: boolean;
  stopped?: boolean;
  seenToken?: string;
  opened?: Set<string>;
}

interface AwaitingTask {
  taskId: string;
  action: string;
  text: string;
  botId?: string;
}

interface GrantRow {
  action?: string;
  resourceScope?: string;
  decisionMode?: string;
  revokedAt?: string;
  createdAt?: string;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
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
      const botId = typeof next.botId === "string" && next.botId.trim() ? next.botId.trim() : undefined;
      tasks.push({ taskId, action, text: (brief || title).slice(0, 4000), ...(botId ? { botId } : {}) });
    }
  }
  return tasks;
}

function approvalFor(grants: GrantRow[], taskId: string, action: string): ApprovalMode {
  const scope = `tasks/${taskId}.txt`;
  let found: GrantRow | null = null;
  for (const grant of grants) {
    if (grant.action !== action || grant.resourceScope !== scope || grant.revokedAt) continue;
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

/** Tell the company cloud that this desktop opened a turn, or that the turn failed. Neither call is evidence. */
export async function reportDesktopTurn(
  transport: { token: string; payOrigin: string; fetchImpl?: typeof fetch },
  taskId: string,
  event: "opened" | "failed",
): Promise<void> {
  const token = desktopSessionToken(transport.token);
  const origin = companyPayOrigin(transport.payOrigin);
  if (!token || !origin) return;
  const fetchImpl = transport.fetchImpl ?? fetch;
  try {
    await fetchImpl(`${origin}/api/core-agent/tasks/${taskId}/desktop-turn`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ event }),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return;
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
    }
    const tasks = awaitingFrom(await readJson(fetchImpl, origin, token, "/api/core-agent"));
    if (host.stopped) return 0;
    const waiting = new Set(tasks.map((task) => task.taskId));
    for (const id of host.opened) if (!waiting.has(id)) host.opened.delete(id);
    const grants = grantsFrom(await readJson(fetchImpl, origin, token, "/api/core-agent/grants"));
    let opened = 0;
    for (const task of tasks) {
      if (host.stopped || !task.text || host.opened.has(task.taskId)) continue;
      const still = awaitingFrom(await readJson(fetchImpl, origin, token, "/api/core-agent"));
      if (host.stopped || !still.some((row) => row.taskId === task.taskId)) continue;
      host.opened.add(task.taskId);
      opened += 1;
      const integrations = host.integrations?.();
      const transport = { token, payOrigin: origin, fetchImpl };
      try {
        await host.sendTurn({
          threadId: `company-task-${task.taskId}`,
          text: task.text,
          companyTask: { taskId: task.taskId, action: task.action },
          ...(task.botId ? { botId: task.botId } : {}),
          approvalMode: approvalFor(grants, task.taskId, task.action),
          ...(integrations ? { integrations } : {}),
        });
        await reportDesktopTurn(transport, task.taskId, "opened");
      } catch {
        host.opened.delete(task.taskId);
        await reportDesktopTurn(transport, task.taskId, "failed");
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
