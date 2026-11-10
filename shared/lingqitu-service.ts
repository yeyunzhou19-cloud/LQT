/** 灵启途 public hosts.
 * The model stream is a direct call to the US host. Shenzhen authenticates, opens
 * the quota task, and settles it. Shenzhen does not hold the upstream model key.
 * Alipay's browser return is an https URL. lingqitu://pay/success is only the
 * in-app follow-up and is not sent to Alipay. */

import { publicHostError } from "./chat-completion-text.ts";

export const LINGQITU_PRODUCT_NAME = "灵启途";
export const LINGQITU_SITE_ORIGIN = "https://vgyryo.com";
export const LINGQITU_US_ORIGIN = "https://us.vgyryo.com";
export const LINGQITU_REPOSITORY = "https://github.com/yeyunzhou19-cloud/LQT";
/** https://vgyryo.com/app/ answers. Alipay must not be given the custom scheme. */
export const LINGQITU_ALIPAY_RETURN_URL = `${LINGQITU_SITE_ORIGIN}/app/`;
export const LINGQITU_PAY_SUCCESS_LINK = "lingqitu://pay/success";

export const LINGQITU_WEB_APP_URL = `${LINGQITU_SITE_ORIGIN}/app/`;
export const LINGQITU_CLIENT_URL = `${LINGQITU_SITE_ORIGIN}/#client`;
export const LINGQITU_PACKAGES_URL = `${LINGQITU_SITE_ORIGIN}/api/packages`;
export const LINGQITU_LOGIN_URL = `${LINGQITU_SITE_ORIGIN}/api/auth/login`;
export const LINGQITU_LOGOUT_URL = `${LINGQITU_SITE_ORIGIN}/api/auth/logout`;
export const LINGQITU_BOARD_URL = `${LINGQITU_SITE_ORIGIN}/api/board`;
export const LINGQITU_CLOUD_TASKS_URL = `${LINGQITU_SITE_ORIGIN}/api/cloud/tasks`;
export const LINGQITU_CHAT_URL = `${LINGQITU_US_ORIGIN}/api/chat`;
export const LINGQITU_CLOUD_RUN_URL = `${LINGQITU_US_ORIGIN}/api/cloud/run`;

/** The published web app uses these loopback origins when it is opened on this machine. */
export const LINGQITU_LOCAL_PAY_ORIGIN = "http://127.0.0.1:8787";
export const LINGQITU_LOCAL_US_ORIGIN = "http://127.0.0.1:8788";

export interface LingqituPackage {
  id: string;
  title: string;
  amount: string;
  currency: string;
}

export interface LingqituEndpoints {
  pay: string;
  us: string;
}

/** Shenzhen account/pay origin and the US AI gateway, split the way the live web app splits them. */
export function lingqituEndpoints(hostname: string): LingqituEndpoints {
  if (hostname === "localhost" || hostname === "127.0.0.1") {
    return { pay: LINGQITU_LOCAL_PAY_ORIGIN, us: LINGQITU_LOCAL_US_ORIGIN };
  }
  return { pay: LINGQITU_SITE_ORIGIN, us: LINGQITU_US_ORIGIN };
}

export function lingqituTaskUrl(taskId: string, action?: "approve" | "deny" | "settle", origin = LINGQITU_SITE_ORIGIN): string {
  const base = `${origin}/api/${action === "approve" || action === "deny" ? "tasks" : "cloud/tasks"}/${encodeURIComponent(taskId)}`;
  return action ? `${base}/${action}` : base;
}

/** Completion URL. Shenzhen's origin is refused: the model stream does not hop through it. */
export function lingqituDirectChatUrl(usOrigin: string): string {
  let url: URL;
  try { url = new URL(usOrigin); } catch { throw new Error("模型请求只能发往美区"); }
  const localUs = url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost") && url.port === "8788";
  const liveUs = url.protocol === "https:" && url.hostname === "us.vgyryo.com" && url.port === "";
  if ((!localUs && !liveUs) || url.username || url.password || url.pathname !== "/") throw new Error("模型请求只能发往美区");
  return `${url.origin}/api/chat`;
}

export function lingqituCloudRunUrl(usOrigin: string): string {
  return lingqituDirectChatUrl(usOrigin).replace(/\/api\/chat$/, "/api/cloud/run");
}

export interface LingqituQuota {
  turns?: number;
  total?: number;
}

function whole(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/** Quota fields the task or board response actually carries. Absent fields stay absent. */
export function readLingqituQuota(body: unknown): LingqituQuota {
  if (!body || typeof body !== "object") return {};
  const record = body as Record<string, unknown>;
  const nested = record.quota && typeof record.quota === "object" && !Array.isArray(record.quota)
    ? record.quota as Record<string, unknown>
    : record;
  const turns = whole(nested.turns);
  const total = whole(nested.total);
  return { ...(turns === undefined ? {} : { turns }), ...(total === undefined ? {} : { total }) };
}

/** Catalog amounts are yuan with two decimals. Purchased turns equal that yuan amount. */
export function packageTurns(amount: string): number | null {
  if (!/^\d+\.\d{2}$/.test(amount)) return null;
  const value = Number(amount);
  if (!Number.isInteger(value) || value <= 0) return null;
  return value;
}

const SESSION = /^[a-f0-9]{64}$/i;

export function lingqituSessionToken(value: string): string {
  return SESSION.test(value) ? value.toLowerCase() : "";
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** The public package catalog. No credentials. */
export async function fetchLingqituPackages(fetchImpl: typeof fetch = fetch): Promise<LingqituPackage[]> {
  const response = await fetchImpl(LINGQITU_PACKAGES_URL, { headers: { accept: "application/json" } });
  const body: unknown = await readJson(response);
  if (!body || typeof body !== "object" || !("packages" in body) || !Array.isArray(body.packages)) return [];
  return body.packages.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const item = row as Record<string, unknown>;
    if (typeof item.id !== "string" || typeof item.title !== "string" || typeof item.amount !== "string" || typeof item.currency !== "string") return [];
    return [{ id: item.id, title: item.title, amount: item.amount, currency: item.currency }];
  });
}

export interface LingqituLoginResult {
  ok: boolean;
  token?: string;
  message?: string;
}

/** Email login against the Shenzhen account service. The token is the 64-hex session the web app stores. */
export async function loginLingqitu(email: string, password: string, fetchImpl: typeof fetch = fetch): Promise<LingqituLoginResult> {
  const response = await fetchImpl(LINGQITU_LOGIN_URL, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const body: unknown = await readJson(response);
  if (!body || typeof body !== "object") return { ok: false, message: "网络错误，稍后重试" };
  const record = body as { ok?: unknown; token?: unknown; message?: unknown };
  const token = typeof record.token === "string" ? lingqituSessionToken(record.token) : "";
  if (record.ok === true && token) return { ok: true, token };
  return { ok: false, message: typeof record.message === "string" ? record.message : "网络错误，稍后重试" };
}

/** Live POST /api/orders does not publish a request body. POST /api/pay and POST /api/alipay
 * are not served. POST /api/alipay/notify is Alipay's server callback and answers "failure";
 * the desktop does not call it and does not treat that word as a paid order. */
export function startLingqituCheckout(packageId: string): { ok: false; incomplete: true; packageId: string } {
  return { ok: false, incomplete: true, packageId };
}

export interface LingqituChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface LingqituOpenedTask {
  ok: boolean;
  taskId?: string;
  message?: string;
  quota?: LingqituQuota;
}

/** Shenzhen opens a task before the US gateway will answer. A refused task is the quota gate. */
export async function openLingqituTask(
  payOrigin: string,
  token: string,
  messages: readonly LingqituChatTurn[],
  fetchImpl: typeof fetch = fetch,
): Promise<LingqituOpenedTask> {
  const session = lingqituSessionToken(token);
  if (!session) return { ok: false, message: "网络错误，稍后重试" };
  const response = await fetchImpl(`${payOrigin}/api/cloud/tasks`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Bearer ${session}`,
    },
    body: JSON.stringify({ messages }),
  });
  const body: unknown = await readJson(response);
  if (!body || typeof body !== "object") return { ok: false, message: "网络错误，稍后重试" };
  const record = body as { ok?: unknown; message?: unknown; task?: { id?: unknown } };
  const taskId = typeof record.task?.id === "string" ? record.task.id : "";
  const quota = readLingqituQuota(body);
  const withQuota = Object.keys(quota).length ? { quota } : {};
  if (record.ok === true && taskId) return { ok: true, taskId, ...withQuota };
  return { ok: false, message: publicHostError(typeof record.message === "string" ? record.message : ""), ...withQuota };
}

export interface LingqituBoardTask {
  id: string;
  title: string;
  body: string;
  status: string;
}

export async function fetchLingqituBoard(
  payOrigin: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ tasks: LingqituBoardTask[]; quota: LingqituQuota } | null> {
  const session = lingqituSessionToken(token);
  if (!session) return null;
  const response = await fetchImpl(`${payOrigin}/api/board`, {
    headers: { accept: "application/json", authorization: `Bearer ${session}` },
  });
  const body = await readJson(response);
  if (!body || typeof body !== "object" || (body as { ok?: unknown }).ok !== true) return null;
  const tasks = Array.isArray((body as { tasks?: unknown }).tasks)
    ? (body as { tasks: unknown[] }).tasks.flatMap((row) => {
      if (!row || typeof row !== "object") return [];
      const task = row as Record<string, unknown>;
      if (typeof task.id !== "string" || typeof task.status !== "string") return [];
      return [{
        id: task.id,
        title: typeof task.title === "string" ? task.title : "",
        body: typeof task.body === "string" ? task.body : "",
        status: task.status,
      }];
    })
    : [];
  return { tasks, quota: readLingqituQuota(body) };
}

export async function reviewLingqituTask(
  payOrigin: string,
  token: string,
  taskId: string,
  decision: "approve" | "deny",
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const session = lingqituSessionToken(token);
  if (!session) return false;
  const response = await fetchImpl(lingqituTaskUrl(taskId, decision, payOrigin), {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${session}` },
    body: "{}",
  });
  const body = await readJson(response);
  return Boolean(body && typeof body === "object" && (body as { ok?: unknown }).ok === true);
}

/** The body the published web app posts to POST /api/chat. */
export function lingqituChatBody(token: string, messages: readonly LingqituChatTurn[], taskId: string): string {
  return JSON.stringify({ messages, token: lingqituSessionToken(token), taskId });
}

export { takeChatCompletionDelta as takeLingqituDelta } from "./chat-completion-text.ts";
