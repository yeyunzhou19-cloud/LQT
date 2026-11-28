/** 灵启途 public hosts.
 * Hosted chat is a direct call to the domestic origin. That process holds the company
 * key, answers the turn, and keeps the conversation. The desktop harness sends
 * conversation, screen, and operation data to that same process, with the session
 * or a pass. The process calls the domestic model API. The desktop does not hold
 * the company key. The US host remains in the tree as backup and is not the
 * default path. Hosted chat does not call it.
 * Alipay's browser return is an https URL. lingqitu://pay/success is only the
 * in-app follow-up and is not sent to Alipay. */

import { publicHostError } from "./chat-completion-text.ts";

export const LINGQITU_PRODUCT_NAME = "灵启途";
export const LINGQITU_SITE_ORIGIN = "https://vgyryo.com";
export const LINGQITU_US_ORIGIN = "https://us.vgyryo.com";
export const LINGQITU_REPOSITORY = "https://github.com/yeyunzhou19-cloud/LQT";
/** Public installers and pinned downloads. The source repository is private, so nothing a user's machine fetches may point at its releases. */
export const LINGQITU_DOWNLOADS_ORIGIN = "https://downloads.vgyryo.com";
/** Desktop installers and electron-updater's feed (latest.yml, latest-mac.yml, latest-linux.yml). */
export const LINGQITU_DESKTOP_DOWNLOADS = `${LINGQITU_DOWNLOADS_ORIGIN}/desktop/`;
/** https://vgyryo.com/app/ answers. Alipay must not be given the custom scheme. */
export const LINGQITU_ALIPAY_RETURN_URL = `${LINGQITU_SITE_ORIGIN}/app/`;
export const LINGQITU_PAY_SUCCESS_LINK = "lingqitu://pay/success";
/** A turn Shenzhen refused for an empty balance fails with exactly this line; nothing was charged. */
export const LINGQITU_QUOTA_SPENT = "额度用完了，这次没有扣额度。";
/** An account that has never been granted quota. Register and sign-in still work. */
export const LINGQITU_UNPAID = "还没有购买套餐，这次没有开始对话。";

export const LINGQITU_WEB_APP_URL = `${LINGQITU_SITE_ORIGIN}/app/`;
export const LINGQITU_CLIENT_URL = `${LINGQITU_SITE_ORIGIN}/#client`;
export const LINGQITU_PACKAGES_URL = `${LINGQITU_SITE_ORIGIN}/api/packages`;
export const LINGQITU_LOGIN_URL = `${LINGQITU_SITE_ORIGIN}/api/auth/login`;
export const LINGQITU_LOGOUT_URL = `${LINGQITU_SITE_ORIGIN}/api/auth/logout`;
export const LINGQITU_BOARD_URL = `${LINGQITU_SITE_ORIGIN}/api/board`;
export const LINGQITU_CLOUD_TASKS_URL = `${LINGQITU_SITE_ORIGIN}/api/cloud/tasks`;
export const LINGQITU_CHAT_URL = `${LINGQITU_SITE_ORIGIN}/api/chat`;
export const LINGQITU_CLOUD_RUN_URL = `${LINGQITU_US_ORIGIN}/api/cloud/run`;

/** Marker for 灵启途's own model on the US host. Not an upstream model id; those stay in server env. */
export const LINGQITU_HOSTED_INSTANCE_ID = "lingqitu-us";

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

/** Hosted chat. Only the domestic origin is accepted, so a turn is not posted to the US gateway. */
export function lingqituHostedChatUrl(payOrigin: string): string {
  let url: URL;
  try { url = new URL(payOrigin); } catch { throw new Error("对话只能发往国内"); }
  const local = url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost") && url.port === "8787";
  const live = url.protocol === "https:" && url.hostname === "vgyryo.com" && url.port === "";
  if ((!local && !live) || url.username || url.password || url.pathname !== "/") throw new Error("对话只能发往国内");
  return `${url.origin}/api/chat`;
}

/** US harness origin. Cloud run and the account computer are built from this URL. Hosted chat is not. */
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

/** Backup address for the US desktop route. The default sidebar does not call it. */
export function lingqituComputerDesktopUrl(usOrigin: string): string {
  return lingqituDirectChatUrl(usOrigin).replace(/\/api\/chat$/, "/v1/computer/desktop");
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

/** Checkout is open only when the package catalog says so. A missing flag stays closed. */
export function paymentsOpenFrom(body: unknown): boolean {
  return Boolean(body && typeof body === "object" && (body as { payments?: unknown }).payments === true);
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

const CLIENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const PACKAGE_ID = /^p(?:70|140|700|1400)$/;

/** Alipay page pay. Anything else is not opened and is not a paid order. */
export function alipayPagePayUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "https:" || url.hostname !== "openapi.alipay.com" || url.pathname !== "/gateway.do" || url.username || url.password) return null;
  return url.href;
}

export async function createLingqituAccount(
  payOrigin: string,
  clientId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; accountId: string } | { ok: false; message: string }> {
  if (!CLIENT_ID.test(clientId)) return { ok: false, message: "网络错误，稍后重试" };
  const response = await fetchImpl(`${payOrigin}/api/accounts`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ clientId }),
  });
  const body = await readJson(response);
  const account = body && typeof body === "object" ? (body as { ok?: unknown; account?: { id?: unknown } }).account : undefined;
  const accountId = typeof account?.id === "string" ? account.id : "";
  if (body && typeof body === "object" && (body as { ok?: unknown }).ok === true && accountId) return { ok: true, accountId };
  return { ok: false, message: publicHostError(body && typeof body === "object" && typeof (body as { message?: unknown }).message === "string" ? (body as { message: string }).message : "") };
}

export interface LingqituOrder {
  id: string;
  accountId: string;
  packageId: string;
  amount: string;
  currency: string;
  subject: string;
  status: string;
}

function readOrder(value: unknown): LingqituOrder | null {
  if (!value || typeof value !== "object") return null;
  const order = value as Record<string, unknown>;
  if (typeof order.id !== "string" || typeof order.status !== "string" || typeof order.packageId !== "string") return null;
  return {
    id: order.id,
    accountId: typeof order.accountId === "string" ? order.accountId : "",
    packageId: order.packageId,
    amount: typeof order.amount === "string" ? order.amount : "",
    currency: typeof order.currency === "string" ? order.currency : "",
    subject: typeof order.subject === "string" ? order.subject : "",
    status: order.status,
  };
}

const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,80}$/;

/** user.id from login, register, or GET /api/auth/me. Empty when the body has none. */
export function lingqituUserId(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const id = (body as { user?: { id?: unknown } }).user?.id;
  return typeof id === "string" && ACCOUNT_ID.test(id) ? id : "";
}

/** A bearer attaches the order to that user. accountId may be sent only when it is that same user id. */
export async function placeLingqituOrder(
  payOrigin: string,
  input: { packageId: string; accountId?: string; token?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; order: LingqituOrder; payUrl: string | null } | { ok: false; message: string }> {
  if (!PACKAGE_ID.test(input.packageId)) return { ok: false, message: "网络错误，稍后重试" };
  const token = input.token ? lingqituSessionToken(input.token) : "";
  const accountId = input.accountId && ACCOUNT_ID.test(input.accountId) ? input.accountId : "";
  if (!accountId && !token) return { ok: false, message: "网络错误，稍后重试" };
  const response = await fetchImpl(`${payOrigin}/api/orders`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(accountId ? { accountId, packageId: input.packageId } : { packageId: input.packageId }),
  });
  const body = await readJson(response);
  const record = body && typeof body === "object" ? body as { ok?: unknown; order?: unknown; payUrl?: unknown; message?: unknown } : null;
  const order = readOrder(record?.order);
  if (record?.ok === true && order) return { ok: true, order, payUrl: alipayPagePayUrl(record.payUrl) };
  return { ok: false, message: publicHostError(typeof record?.message === "string" ? record.message : "") };
}

export async function fetchLingqituMe(
  payOrigin: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; accountId: string } | { ok: false; message: string }> {
  const session = lingqituSessionToken(token);
  if (!session) return { ok: false, message: "网络错误，稍后重试" };
  const response = await fetchImpl(`${payOrigin}/api/auth/me`, {
    headers: { accept: "application/json", authorization: `Bearer ${session}` },
  });
  const body = await readJson(response);
  const accountId = lingqituUserId(body);
  if (body && typeof body === "object" && (body as { ok?: unknown }).ok === true && accountId) return { ok: true, accountId };
  return { ok: false, message: publicHostError(body && typeof body === "object" && typeof (body as { message?: unknown }).message === "string" ? (body as { message: string }).message : "") };
}

export async function fetchLingqituOrder(
  payOrigin: string,
  orderId: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; order: LingqituOrder } | { ok: false; message: string }> {
  const session = lingqituSessionToken(token);
  if (!session || !/^[A-Za-z0-9_-]{1,80}$/.test(orderId)) return { ok: false, message: "网络错误，稍后重试" };
  const response = await fetchImpl(`${payOrigin}/api/orders/${encodeURIComponent(orderId)}`, {
    headers: { accept: "application/json", authorization: `Bearer ${session}` },
  });
  const body = await readJson(response);
  const record = body && typeof body === "object" ? body as { ok?: unknown; order?: unknown; message?: unknown } : null;
  const order = readOrder(record?.order);
  if (record?.ok === true && order) return { ok: true, order };
  return { ok: false, message: publicHostError(typeof record?.message === "string" ? record.message : "") };
}

/** A signed-in checkout uses the session bearer and never POST /api/accounts.
 * clientId is only the signed-out path and cannot credit the chat account. */
export async function startLingqituCheckout(
  payOrigin: string,
  packageId: string,
  auth: { token: string; accountId?: string } | { clientId: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; orderId: string; status: string; payUrl: string } | { ok: false; message: string }> {
  const placed = "token" in auth
    ? await placeLingqituOrder(payOrigin, {
      packageId,
      token: auth.token,
      ...(auth.accountId ? { accountId: auth.accountId } : {}),
    }, fetchImpl)
    : await (async () => {
      const account = await createLingqituAccount(payOrigin, auth.clientId, fetchImpl);
      if (!account.ok) return account;
      return placeLingqituOrder(payOrigin, { accountId: account.accountId, packageId }, fetchImpl);
    })();
  if (!placed.ok) return placed;
  if (!placed.payUrl) return { ok: false, message: "网络错误，稍后重试" };
  return { ok: true, orderId: placed.order.id, status: placed.order.status, payUrl: placed.payUrl };
}

export interface LingqituChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface LingqituOpenedTask {
  ok: boolean;
  taskId?: string;
  /** Shenzhen's short-lived proof for this one task; the US host accepts nothing else. */
  pass?: string;
  message?: string;
  quota?: LingqituQuota;
}

/** Shenzhen opens a task before the US gateway will answer. A refused task is the quota gate. */
/** Opens the quota task a call spends from. Shenzhen is sent no words of the conversation. */
export async function openLingqituTask(
  payOrigin: string,
  token: string,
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
    body: "{}",
  });
  const body: unknown = await readJson(response);
  if (!body || typeof body !== "object") return { ok: false, message: "网络错误，稍后重试" };
  const record = body as { ok?: unknown; message?: unknown; pass?: unknown; task?: { id?: unknown } };
  const taskId = typeof record.task?.id === "string" ? record.task.id : "";
  const pass = typeof record.pass === "string" ? record.pass : "";
  const quota = readLingqituQuota(body);
  const withQuota = Object.keys(quota).length ? { quota } : {};
  if (record.ok === true && taskId && pass) return { ok: true, taskId, pass, ...withQuota };
  if (record.ok === true) return { ok: false, message: "网络错误，稍后重试", ...withQuota };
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
): Promise<{ tasks: LingqituBoardTask[]; quota: LingqituQuota; paid: boolean } | null> {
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
  const quota = readLingqituQuota(body);
  return { tasks, quota, paid: (quota.total ?? 0) > 0 };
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
export function lingqituChatBody(pass: string, messages: readonly LingqituChatTurn[], taskId: string): string {
  return JSON.stringify({ messages, pass, taskId });
}

export { takeChatCompletionDelta as takeLingqituDelta } from "./chat-completion-text.ts";
