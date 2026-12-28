import { isDeepStrictEqual } from "node:util";
import { parseToolScope } from "../../shared/tool-scope.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

import { COMPANY_CATALOG, companyCatalogId } from "../../commercial/company-catalog.mjs";
import { bindDesktopRuntimeTask, boundDesktopTask, flushDesktopTurn, noteRuntimeEvent, noteRuntimeFiles, observedToolFiles } from "../../commercial/desktop-evidence.mjs";
import {
  LINGQITU_LOCAL_PAY_ORIGIN,
  LINGQITU_LOCAL_US_ORIGIN,
  LINGQITU_PRODUCT_NAME,
  LINGQITU_QUOTA_SPENT,
  LINGQITU_UNPAID,
  LINGQITU_SITE_ORIGIN,
  LINGQITU_US_ORIGIN,
  lingqituTaskUrl,
} from "../../shared/lingqitu-service.ts";
import type { DriverCreateInput, McpServerSpec, ModelCatalog, ProviderDriver, ProviderInstance, SendTurnInput } from "../contracts.ts";
import { customMcpServers, loadConfig } from "../config.ts";
import { type BotInventoryEntry, installDesktopRuntimeTurns, reportDesktopTurn } from "../desktop-runtime-turns.ts";
import { lingqituDesktopSession } from "../lingqitu-desktop.ts";
import type { BotRecord } from "../store.ts";
import { approvalModeFor, levelWithin } from "../../shared/approval-mode.ts";
import { lingqituSession } from "../lingqitu-session.ts";
import { createOpenAIChatRuntime } from "./openai-chat.ts";

const LINGQITU_HOSTED_MODEL = "lingqitu-us";
const MODELS: ModelCatalog = { default: LINGQITU_HOSTED_MODEL, options: [{ id: LINGQITU_HOSTED_MODEL, label: LINGQITU_PRODUCT_NAME }] };
const SIGNED_OUT = "请先在灵启途登录。";
const NETWORK = "网络错误，稍后重试";

const UNAVAILABLE = "云端对话暂不可用";

/** Endpoints are a choice, never a URL. The session token and the pass go only to Shenzhen.
 * Shenzhen proxies the turn to the domestic model API and does not keep the words.
 * This process does not read or send the company key. */
const configSchema = z.object({ endpoints: z.enum(["live", "local"]).default("live") });
type LingqituConfig = z.output<typeof configSchema>;

/** `us` stays as a non-default backup address. Model calls use `pay` only. */
const ORIGINS = {
  live: { pay: LINGQITU_SITE_ORIGIN, us: LINGQITU_US_ORIGIN },
  local: { pay: LINGQITU_LOCAL_PAY_ORIGIN, us: LINGQITU_LOCAL_US_ORIGIN },
} as const;

interface TurnTask {
  botTurn?: { taskId: string; assignmentId: string };
  taskId?: string;
  ended?: boolean;
  reached?: boolean;
}

interface Answer {
  ok?: unknown;
  message?: unknown;
  pass?: unknown;
  paid?: unknown;
  task?: { id?: unknown };
  turns?: unknown;
}

interface Reply {
  status: number;
  body: Answer;
}

async function post(url: string, session: string, body: object, fetchImpl: typeof fetch): Promise<Reply> {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${session}` },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  let answer: Answer = {};
  try { answer = (await response.json()) as Answer; } catch {}
  return { status: response.status, body: answer && typeof answer === "object" ? answer : {} };
}

function refusal({ status, body }: Reply): Error {
  if (status === 401) return new Error(SIGNED_OUT);
  if (body.paid === false) return new Error(LINGQITU_UNPAID);
  if (typeof body.turns === "number") return new Error(LINGQITU_QUOTA_SPENT);
  return new Error(typeof body.message === "string" && body.message ? body.message : NETWORK);
}

/** Shenzhen hands out one pass per model call: the first opens the task, the rest are numbered on it. */
export function createLingqituPasses(payOrigin: string, session: () => string, fetchImpl: typeof fetch = fetch) {
  const passOf = (reply: Reply): string => {
    if (reply.body.ok !== true || typeof reply.body.pass !== "string" || !reply.body.pass) throw refusal(reply);
    return reply.body.pass;
  };
  const signedIn = (): string => {
    const token = session();
    if (!token) throw new Error(SIGNED_OUT);
    return token;
  };
  return {
    async next(task: TurnTask | undefined): Promise<string> {
      const token = signedIn();
      if (task?.taskId && !task.ended) {
        return passOf(await post(lingqituTaskUrl(task.taskId, undefined, payOrigin) + "/pass", token, {}, fetchImpl));
      }
      const helper = !task || task.ended === true;
      const opened = await post(`${payOrigin}/api/cloud/tasks`, token, { ...(helper ? { kind: "helper" } : {}), ...(task?.botTurn && !helper ? { botTurn: task.botTurn } : {}), messages: [] }, fetchImpl);
      const pass = passOf(opened);
      const taskId = typeof opened.body.task?.id === "string" ? opened.body.task.id : "";
      if (!taskId) throw new Error(NETWORK);
      if (!helper) task.taskId = taskId;
      return pass;
    },
    async settle(task: TurnTask): Promise<void> {
      task.ended = true;
      const token = session();
      if (!task.taskId || !token) return;
      const body = task.reached === true ? { reached: true } : {};
      await post(lingqituTaskUrl(task.taskId, "settle", payOrigin), token, body, fetchImpl).catch(() => undefined);
    },
  };
}

export interface LingqituRuntimeDeps {
  origins: { pay: string; us: string };
  session: () => string;
  fetch?: typeof fetch;
  /** Paired desktop token. Empty, or omitted, does not write execution evidence. */
  desktopToken?: () => string;
  outboxPath?: string;
  ownerUserId?: () => string | undefined;
}

function headerValue(headers: NonNullable<Parameters<typeof fetch>[1]>["headers"], name: string): string {
  if (!headers) return "";
  if (Array.isArray(headers)) {
    const row = headers.find(([key]) => key.toLowerCase() === name);
    return typeof row?.[1] === "string" ? row[1] : "";
  }
  if (typeof headers === "object" && headers !== null && "get" in headers && typeof headers.get === "function") {
    return headers.get(name) ?? "";
  }
  const record = headers as Record<string, string | undefined>;
  return record[name] ?? record[name.toLowerCase()] ?? "";
}

/** Every model call of a turn spends a pass from that turn's Shenzhen task; a helper call outside a turn opens its own.
 * The pass authorizes one proxy call. Shenzhen holds the company key. */
export async function createLingqituRuntime(input: DriverCreateInput<unknown>, deps: LingqituRuntimeDeps): Promise<ProviderInstance> {
  const passes = createLingqituPasses(deps.origins.pay, deps.session, deps.fetch);
  const current = new AsyncLocalStorage<TurnTask>();
  const byThread = new Map<string, TurnTask>();
  const network = deps.fetch ?? fetch;
  let paid = false;
  const catalog = (): ModelCatalog => paid
    ? { default: LINGQITU_HOSTED_MODEL, options: [{ id: LINGQITU_HOSTED_MODEL, label: LINGQITU_PRODUCT_NAME }, ...COMPANY_CATALOG] }
    : MODELS;
  const apiUrl = `${deps.origins.pay}/v1`;
  const domesticFetch: typeof fetch = async (url, init) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    if (!href.endsWith("/chat/completions")) {
      return new Response(JSON.stringify({ error: { message: UNAVAILABLE } }), {
        status: 502,
        headers: { "content-type": "application/json" },
      });
    }
    const pass = headerValue(init?.headers, "authorization").replace(/^Bearer /, "");
    const response = await network(`${deps.origins.pay}/api/cloud/harness`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${deps.session()}`,
        "x-lingqitu-pass": pass,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: typeof init?.body === "string" ? init.body : "",
      redirect: "error",
      signal: init?.signal ?? undefined,
    });
    const task = current.getStore();
    if (response.ok && task) task.reached = true;
    return response;
  };
  const runtime = await createOpenAIChatRuntime({
    input, driverKind: "lingqitu", apiUrl, apiKey: "",
    credential: () => passes.next(current.getStore()),
    fetchImpl: domesticFetch,
    models: catalog, computerUse: true, imageInput: () => true,
    requestBody: (model, messages, stream) => ({
      ...(companyCatalogId(model) ? { model: companyCatalogId(model) } : {}),
      messages,
      stream,
    }),
    httpErrorLabel: LINGQITU_PRODUCT_NAME,
    missingKeyError: SIGNED_OUT,
    unavailableReason: SIGNED_OUT,
    serverUnavailable: async () => {
      if (!deps.session()) return SIGNED_OUT;
      try {
        const response = await network(`${deps.origins.pay}/api/board`, {
          headers: { accept: "application/json", authorization: `Bearer ${deps.session()}` },
          redirect: "error",
          signal: AbortSignal.timeout(15_000),
        });
        if (response.ok) {
          const body = await response.json() as { paid?: unknown; total?: unknown };
          paid = body.paid === true || (typeof body.total === "number" && body.total > 0);
        }
      } catch {
        return null;
      }
      return null;
    },
    onObservedFiles: (threadId, name, args) => {
      const files = observedToolFiles(name, args);
      if (files.length) noteRuntimeFiles(threadId, files);
    },
    timeoutMs: 180_000, billing: "metered", includeUsageInCompleted: true,
    nativeLog: {
      source: "lingqitu.domestic",
      outgoing: (_turn, messages) => ({ messageCount: messages.length }),
      incoming: ({ text, usage }) => ({ textLength: text.length, usage }),
    },
  });
  const { adapter } = runtime;
  adapter.onEvent((event) => {
    if (event.threadId) noteRuntimeEvent(event.threadId, event);
    if (event.type !== "turn.completed") return;
    const task = byThread.get(event.threadId);
    if (task) {
      byThread.delete(event.threadId);
      void passes.settle(task);
    }
    if (!deps.desktopToken) return;
    const outboxOwner = deps.ownerUserId?.()?.trim();
    const transport = {
      token: deps.desktopToken(),
      payOrigin: deps.origins.pay,
      fetchImpl: network,
      ...(deps.outboxPath ? { outboxPath: deps.outboxPath } : {}),
      ...(outboxOwner ? { ownerUserId: outboxOwner } : {}),
    };
    if ("ok" in event && event.ok === false) {
      const bound = boundDesktopTask(event.threadId);
      if (bound) void reportDesktopTurn(transport, bound.taskId, "failed", bound.assignmentId);
      return;
    }
    void flushDesktopTurn(event.threadId, transport);
  });
  const sendTurn = adapter.sendTurn.bind(adapter);
  const generateText = runtime.generateText?.bind(runtime);
  return {
    ...runtime,
    get models() { return catalog(); },
    adapter: {
      ...adapter,
      async sendTurn(turn) {
        const task: TurnTask = {};
        if (turn.companyTask?.assignmentId) {
          task.botTurn = { taskId: turn.companyTask.taskId, assignmentId: turn.companyTask.assignmentId };
        }
        const previous = byThread.get(turn.threadId);
        byThread.set(turn.threadId, task);
        if (turn.companyTask) {
          const workspaceRoot = turn.cwd ?? turn.toolResultFolder;
          bindDesktopRuntimeTask(turn.threadId, {
            ...turn.companyTask,
            ...(turn.botId ? { botId: turn.botId } : {}),
            ...(workspaceRoot ? { workspaceRoot } : {}),
          });
        }
        try {
          return await current.run(task, () => sendTurn(turn));
        } catch (error) {
          if (previous) byThread.set(turn.threadId, previous); else byThread.delete(turn.threadId);
          throw error;
        }
      },
    },
    ...(generateText ? { generateText: (...args: Parameters<typeof generateText>) => current.exit(() => generateText(...args)) } : {}),
  };
}

function configuredDesktopIntegrations(): SendTurnInput["integrations"] | undefined {
  try {
    const custom = customMcpServers(loadConfig());
    return Object.keys(custom).length ? { custom } : undefined;
  } catch {
    return undefined;
  }
}

let desktopBots: () => readonly BotRecord[] = () => [];
let desktopBotTools: (bot: BotRecord) => Record<string, McpServerSpec> = () => ({});

export function setLingqituDesktopBots(
  read: () => readonly BotRecord[],
  tools: (bot: BotRecord) => Record<string, McpServerSpec>,
): void {
  desktopBots = read;
  desktopBotTools = tools;
}

function botsForInstance(instanceId: string): BotRecord[] {
  return desktopBots().filter((bot) => !bot.hidden && bot.modelSelection.instanceId === instanceId);
}

function botTurn(input: SendTurnInput, instanceId: string): SendTurnInput {
  const bot = botsForInstance(instanceId).find((row) => row.id === input.botId);
  if (!bot) throw new Error("The assigned Bot is no longer available on this desktop.");
  const requested = input.approvalMode ?? "ask";
  const ceiling = approvalModeFor(bot);
  const approvalMode = levelWithin(requested, ceiling) ? requested : ceiling === "custom" ? "ask" : ceiling;
  const parsed = parseToolScope(bot.toolScope);
  if (!parsed.ok) throw new Error("Invalid Bot tool scope.");
  const custom = desktopBotTools(bot);
  const snapshot = structuredClone({ scope: parsed.scope, custom, ceiling, model: bot.modelSelection.model });
  return {
    ...input,
    toolScope: parsed.scope,
    async checkDesktopTools() {
      await input.checkDesktopTools?.();
      const current = botsForInstance(instanceId).find(row => row.id === input.botId);
      if (!current) throw new Error("Bot no longer available.");
      const live = parseToolScope(current.toolScope);
      if (!live.ok || !isDeepStrictEqual(snapshot, { scope: live.scope, custom: desktopBotTools(current),
        ceiling: approvalModeFor(current), model: current.modelSelection.model })) {
        throw new Error("Bot tool settings changed. Reopen the task.");
      }
    },
    approvalMode,
    model: bot.modelSelection.model,
    system: [bot.name, bot.title, bot.description, bot.soul].filter(Boolean).join("\n"),
    integrations: Object.keys(custom).length ? { custom } : undefined,
  };
}

/** The desktop driver: the same runtime as a chat turn, plus a watch for dispatched company tasks. */
export async function startPairedDesktopRuntime(
  input: DriverCreateInput<unknown>,
  deps: LingqituRuntimeDeps & {
    integrations?: () => SendTurnInput["integrations"] | undefined;
    cwd?: () => string | undefined;
    observeTurn?: (turn: SendTurnInput) => void;
    bots?: () => BotInventoryEntry[];
    prepareBotTurn?: (input: SendTurnInput) => SendTurnInput;
    intervalMs?: number;
  },
): Promise<{ instance: ProviderInstance; started: Promise<void>; stop: () => void }> {
  let sharedOwnerUserId: string | undefined;
  const resolveOwnerUserId = () => deps.ownerUserId?.()?.trim() || sharedOwnerUserId;
  const runtime = await createLingqituRuntime(input, { ...deps, ownerUserId: resolveOwnerUserId });
  const installed = installDesktopRuntimeTurns({
    token: () => deps.desktopToken?.() ?? "",
    payOrigin: deps.origins.pay,
    fetchImpl: deps.fetch,
    integrations: deps.integrations,
    cwd: deps.cwd,
    bots: deps.bots,
    outboxPath: deps.outboxPath,
    ownerUserId: resolveOwnerUserId,
    onResolvedOwnerUserId: (uid) => { sharedOwnerUserId = uid; },
    guardedBotTurns: true,
    sendTurn: (turn) => {
      const prepared = turn.botId && deps.prepareBotTurn ? deps.prepareBotTurn(turn) : turn;
      deps.observeTurn?.(prepared);
      return runtime.adapter.sendTurn(prepared);
    },
  }, deps.intervalMs);
  const dispose = runtime.dispose.bind(runtime);
  runtime.dispose = async () => {
    installed.stop();
    await dispose();
  };
  return { instance: runtime, started: installed.started, stop: installed.stop };
}

export const LingqituDriver: ProviderDriver<LingqituConfig> = {
  driverKind: "lingqitu",
  metadata: { displayName: LINGQITU_PRODUCT_NAME, supportsMultipleInstances: false, access: "api" },
  models: MODELS,
  install: {
    docsUrl: `${LINGQITU_SITE_ORIGIN}/`,
    settings: "connections",
    signInCommand: "Sign in to 灵启途 in the app.",
  },
  decodeConfig: (raw) => configSchema.parse(raw ?? {}),
  defaultConfig: () => configSchema.parse({}),
  create: (input) => {
    const endpoints = configSchema.parse(input.config ?? {}).endpoints;
    const outboxPath = process.env.LQT_DESKTOP_OUTBOX_PATH?.trim() || join(homedir(), ".lqt", "desktop-outbox.json");
    return startPairedDesktopRuntime(input, {
      origins: ORIGINS[endpoints],
      session: lingqituSession,
      desktopToken: lingqituDesktopSession,
      outboxPath,
      ownerUserId: () => process.env.LQT_DESKTOP_OWNER_USER_ID?.trim() || undefined,
      integrations: configuredDesktopIntegrations,
      bots: () => botsForInstance(input.instanceId).map((bot) => {
        const entry: BotInventoryEntry = { id: bot.id, name: bot.name };
        if (typeof bot.title === "string" && bot.title.trim()) entry.title = bot.title.trim().slice(0, 80);
        if (typeof bot.description === "string" && bot.description.trim()) entry.description = bot.description.trim().slice(0, 300);
        if (Array.isArray(bot.assignedSkills) && bot.assignedSkills.length) {
          entry.skills = bot.assignedSkills.filter((s): s is string => typeof s === "string" && s.trim().length > 0).slice(0, 24);
        }
        return entry;
      }),
      prepareBotTurn: (turn) => botTurn(turn, input.instanceId),
    }).then((opened) => opened.instance);
  },
};
