/** 灵启途 public hosts and the account API the live site actually serves.
 * Payments stay off: the public beta does not open a real checkout. */

export const LINGQITU_PRODUCT_NAME = "灵启途";
export const LINGQITU_SITE_ORIGIN = "https://vgyryo.com";
export const LINGQITU_US_ORIGIN = "https://us.vgyryo.com";
export const LINGQITU_REPOSITORY = "https://github.com/yeyunzhou19-cloud/LQT";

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

/** Public beta copy on https://vgyryo.com : login works, checkout does not. */
export const LINGQITU_PAYMENTS_LIVE = false;
export const LINGQITU_PAYMENTS_CLOSED = "公测期暂不开放真支付。";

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

export function lingqituTaskUrl(taskId: string, action?: "approve" | "deny" | "settle"): string {
  const base = `${LINGQITU_SITE_ORIGIN}/api/${action === "approve" || action === "deny" ? "tasks" : "cloud/tasks"}/${encodeURIComponent(taskId)}`;
  return action ? `${base}/${action}` : base;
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

/** Checkout is not called. The public beta does not open real payments. */
export function purchaseLingqituPackage(_packageId: string): { ok: false; message: string } {
  return { ok: false, message: LINGQITU_PAYMENTS_CLOSED };
}

export interface LingqituChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface LingqituOpenedTask {
  ok: boolean;
  taskId?: string;
  message?: string;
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
  if (record.ok === true && taskId) return { ok: true, taskId };
  return { ok: false, message: typeof record.message === "string" ? record.message : "网络错误，稍后重试" };
}

/** The body the published web app posts to POST /api/chat. */
export function lingqituChatBody(token: string, messages: readonly LingqituChatTurn[], taskId: string): string {
  return JSON.stringify({ messages, token: lingqituSessionToken(token), taskId });
}

/** One SSE block from POST /api/chat, the same delta the web app reads. */
export function takeLingqituDelta(block: string): string {
  const data = block
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .join("\n");
  if (!data || data === "[DONE]") return "";
  try {
    const row = JSON.parse(data) as { choices?: { delta?: { content?: unknown }; message?: { content?: unknown } }[] };
    const choice = row.choices?.[0];
    const source = choice?.delta ?? choice?.message;
    return typeof source?.content === "string" ? source.content : "";
  } catch {
    return "";
  }
}
