import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";

import {
  LINGQITU_LOCAL_PAY_ORIGIN,
  LINGQITU_LOCAL_US_ORIGIN,
  LINGQITU_PRODUCT_NAME,
  LINGQITU_SITE_ORIGIN,
  LINGQITU_US_ORIGIN,
  lingqituTaskUrl,
} from "../../shared/lingqitu-service.ts";
import type { DriverCreateInput, ModelCatalog, ProviderDriver, ProviderInstance } from "../contracts.ts";
import { lingqituSession } from "../lingqitu-session.ts";
import { createOpenAIChatRuntime } from "./openai-chat.ts";

const LINGQITU_HOSTED_MODEL = "lingqitu-us";
const MODELS: ModelCatalog = { default: LINGQITU_HOSTED_MODEL, options: [{ id: LINGQITU_HOSTED_MODEL, label: LINGQITU_PRODUCT_NAME }] };
const SIGNED_OUT = "请先在灵启途登录。";
const NETWORK = "网络错误，稍后重试";

/** Endpoints are a choice, never a URL: the session token goes only to Shenzhen and passes only to the US host.
 * Shenzhen is never sent what the person wrote; it bills calls and the conversation stays in the US. */
const configSchema = z.object({ endpoints: z.enum(["live", "local"]).default("live") });
type LingqituConfig = z.output<typeof configSchema>;

const ORIGINS = {
  live: { pay: LINGQITU_SITE_ORIGIN, us: LINGQITU_US_ORIGIN },
  local: { pay: LINGQITU_LOCAL_PAY_ORIGIN, us: LINGQITU_LOCAL_US_ORIGIN },
} as const;

interface TurnTask {
  taskId?: string;
  ended?: boolean;
}

interface Answer {
  ok?: unknown;
  message?: unknown;
  pass?: unknown;
  task?: { id?: unknown };
}

async function post(url: string, session: string, body: object, fetchImpl: typeof fetch): Promise<{ status: number; body: Answer }> {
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

function refusal(answer: Answer): Error {
  return new Error(typeof answer.message === "string" && answer.message ? answer.message : NETWORK);
}

/** Shenzhen hands out one pass per model call: the first opens the task, the rest are numbered on it. */
export function createLingqituPasses(payOrigin: string, session: () => string, fetchImpl: typeof fetch = fetch) {
  const passOf = (answer: Answer): string => {
    if (answer.ok !== true || typeof answer.pass !== "string" || !answer.pass) throw refusal(answer);
    return answer.pass;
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
        return passOf((await post(lingqituTaskUrl(task.taskId, undefined, payOrigin) + "/pass", token, {}, fetchImpl)).body);
      }
      const helper = !task || task.ended === true;
      const opened = await post(`${payOrigin}/api/cloud/tasks`, token, { ...(helper ? { kind: "helper" } : {}), messages: [] }, fetchImpl);
      const pass = passOf(opened.body);
      const taskId = typeof opened.body.task?.id === "string" ? opened.body.task.id : "";
      if (!taskId) throw new Error(NETWORK);
      if (!helper) task.taskId = taskId;
      return pass;
    },
    async settle(task: TurnTask): Promise<void> {
      task.ended = true;
      const token = session();
      if (!task.taskId || !token) return;
      await post(lingqituTaskUrl(task.taskId, "settle", payOrigin), token, {}, fetchImpl).catch(() => undefined);
    },
  };
}

export interface LingqituRuntimeDeps {
  origins: { pay: string; us: string };
  session: () => string;
  fetch?: typeof fetch;
}

/** Every model call of a turn spends a pass from that turn's Shenzhen task; a helper call outside a turn opens its own. */
export async function createLingqituRuntime(input: DriverCreateInput<unknown>, deps: LingqituRuntimeDeps): Promise<ProviderInstance> {
  const passes = createLingqituPasses(deps.origins.pay, deps.session, deps.fetch);
  const current = new AsyncLocalStorage<TurnTask>();
  const byThread = new Map<string, TurnTask>();
  const runtime = await createOpenAIChatRuntime({
    input, driverKind: "lingqitu", apiUrl: `${deps.origins.us}/v1`, apiKey: "",
    credential: () => passes.next(current.getStore()),
    models: () => MODELS, computerUse: true, imageInput: () => true,
    requestBody: (_model, messages, stream) => ({ messages, stream }),
    httpErrorLabel: LINGQITU_PRODUCT_NAME,
    missingKeyError: SIGNED_OUT,
    unavailableReason: SIGNED_OUT,
    serverUnavailable: async () => (deps.session() ? null : SIGNED_OUT),
    timeoutMs: 180_000, billing: "metered", includeUsageInCompleted: true,
    nativeLog: {
      source: "lingqitu.chat.completions",
      outgoing: (_turn, messages) => ({ messageCount: messages.length }),
      incoming: ({ text, usage }) => ({ textLength: text.length, usage }),
    },
  });
  const { adapter } = runtime;
  adapter.onEvent((event) => {
    if (event.type !== "turn.completed") return;
    const task = byThread.get(event.threadId);
    if (!task) return;
    byThread.delete(event.threadId);
    void passes.settle(task);
  });
  const sendTurn = adapter.sendTurn.bind(adapter);
  const generateText = runtime.generateText?.bind(runtime);
  return {
    ...runtime,
    adapter: {
      ...adapter,
      async sendTurn(turn) {
        const task: TurnTask = {};
        const previous = byThread.get(turn.threadId);
        byThread.set(turn.threadId, task);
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
  create: (input) => createLingqituRuntime(input, { origins: ORIGINS[configSchema.parse(input.config ?? {}).endpoints], session: lingqituSession }),
};
