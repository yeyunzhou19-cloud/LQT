/** Signed-in checkout for the public web app.
 * Shenzhen (https://vgyryo.com, local 127.0.0.1:8787) is account, quota, packages, payment, and hosted chat.
 * Hosted chat is only that domestic origin. The US host is not the chat URL.
 * A pay link is opened only for https://openapi.alipay.com/gateway.do.
 * Paid is only status "paid" from GET /api/orders/:id with the session bearer. */

const PACKAGE_ID = /^p(?:70|140|700|1400)$/;
const SESSION = /^[a-f0-9]{64}$/i;
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const CONVERSATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VENDOR = /openai|anthropic|claude|gpt-|deepseek|aliyun|grok|qwen/i;
const BALANCE = /insufficient_quota|insufficient_balance|billing|exceeded your current quota|credit balance/i;

export function endpoints(host) {
  const local = host === "localhost" || host === "127.0.0.1";
  if (local) return { pay: "http://127.0.0.1:8787", us: "http://127.0.0.1:8788" };
  return { pay: "https://vgyryo.com", us: "https://us.vgyryo.com" };
}

function allowedOrigin(value, liveHost, localPort) {
  let url;
  try { url = new URL(value); } catch { return ""; }
  const local = url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost") && url.port === localPort;
  const live = url.protocol === "https:" && url.hostname === liveHost && url.port === "";
  if ((!local && !live) || url.username || url.password || url.pathname !== "/") return "";
  return url.origin;
}

export function payOriginOf(value) {
  return allowedOrigin(value, "vgyryo.com", "8787");
}

export function chatUrl(payOrigin) {
  const origin = allowedOrigin(payOrigin, "vgyryo.com", "8787");
  return origin ? `${origin}/api/chat` : "";
}

export function conversationIdOf(value) {
  return typeof value === "string" && CONVERSATION.test(value) ? value.toLowerCase() : "";
}

export function cloudRunUrl(usOrigin) {
  const origin = allowedOrigin(usOrigin, "us.vgyryo.com", "8788");
  return origin ? `${origin}/api/cloud/run` : "";
}

export function safeId(value) {
  return typeof value === "string" && SAFE_ID.test(value) ? value : "";
}

export function userIdOf(body) {
  const id = body && body.user && body.user.id;
  return safeId(id);
}

export function sessionToken(value) {
  return typeof value === "string" && SESSION.test(value) ? value.toLowerCase() : "";
}

export function publicNote(message) {
  const text = typeof message === "string" ? message.trim() : "";
  if (!text || VENDOR.test(text) || BALANCE.test(text)) return "网络错误，稍后重试";
  return text;
}

export function alipayPagePayUrl(value) {
  if (typeof value !== "string") return "";
  let url;
  try { url = new URL(value); } catch { return ""; }
  if (url.protocol !== "https:" || url.hostname !== "openapi.alipay.com" || url.pathname !== "/gateway.do" || url.username || url.password) return "";
  return url.href;
}

export function orderBody(packageId, accountId) {
  if (!PACKAGE_ID.test(packageId)) return null;
  const id = safeId(accountId);
  return id ? { accountId: id, packageId } : { packageId };
}

export function packageTurns(amount) {
  if (typeof amount !== "string" || !/^\d+\.\d{2}$/.test(amount)) return null;
  const value = Number(amount);
  if (!Number.isInteger(value) || value <= 0) return null;
  return value;
}

function whole(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

export function paymentsOpen(body) {
  return Boolean(body && typeof body === "object" && body.payments === true);
}

export function quotaOf(body) {
  const record = body && typeof body === "object" ? body : {};
  const nested = record.quota && typeof record.quota === "object" ? record.quota : record;
  return { turns: whole(nested.turns), total: whole(nested.total) };
}

/** Granted quota is the paid path. A `paid` flag with no total is not. */
export function accountPaid(body) {
  return quotaOf(body).total > 0;
}

export function chatAllowed(body) {
  const { turns } = quotaOf(body);
  return accountPaid(body) && typeof turns === "number" && turns > 0;
}

/** Payment does not make a user's own engine a commercial option. */
export function ownEngineAllowed(body) {
  void body;
  return false;
}

/** Visitors, and signed-in accounts that have never bought, see purchase guidance. */
export function showPurchaseGuidance(signedIn, body) {
  if (!signedIn) return true;
  return !accountPaid(body);
}

export function quotaLine(body) {
  const { turns, total } = quotaOf(body);
  if (total === 0 && turns !== undefined) return turns > 0 ? `剩余额度 ${turns} 点。` : "购买尚未开放。";
  if (total !== undefined && total > 0) return turns === undefined ? `已购额度 ${total} 点，剩余额度暂不可用。` : `已购额度 ${total} 点，剩余额度 ${turns} 点。`;
  if (turns !== undefined) return `剩余额度 ${turns} 点。`;
  return "";
}

export function paymentNote(order) {
  const status = order && typeof order.status === "string" ? order.status : "";
  if (status === "refunded") return "已全额退款。";
  if (status === "paid") return "已支付。";
  if (status === "pending") return "待支付。";
  return "还不能确认已支付。";
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function stayedOn(origin, response) {
  if (!response || !response.url) return true;
  try {
    return new URL(response.url).origin === new URL(origin).origin;
  } catch {
    return false;
  }
}

export async function startCheckout(fetchImpl, payOrigin, token, packageId, accountId) {
  const origin = payOriginOf(payOrigin);
  const session = sessionToken(token);
  const body = orderBody(packageId, accountId);
  if (!origin || !session || !body) return { ok: false, message: "网络错误，稍后重试" };
  let response;
  try {
    response = await fetchImpl(`${origin}/api/orders`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: `Bearer ${session}`,
      },
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, message: "网络错误，稍后重试" };
  }
  if (!stayedOn(origin, response)) return { ok: false, message: "网络错误，稍后重试" };
  const payload = await readJson(response);
  const order = payload && payload.order;
  const payUrl = alipayPagePayUrl(payload && payload.payUrl);
  if (!payload || payload.ok !== true || !order || typeof order.id !== "string" || !payUrl) {
    return { ok: false, message: publicNote(payload && payload.message) };
  }
  return { ok: true, orderId: order.id, status: typeof order.status === "string" ? order.status : "", payUrl };
}

export async function readPayment(fetchImpl, payOrigin, token, orderId) {
  const origin = payOriginOf(payOrigin);
  const session = sessionToken(token);
  const id = safeId(orderId);
  if (!origin || !session || !id) return { ok: false, status: "", note: "还不能确认已支付。" };
  let response;
  try {
    response = await fetchImpl(`${origin}/api/orders/${encodeURIComponent(id)}`, {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${session}`,
      },
    });
  } catch {
    return { ok: false, status: "", note: "还不能确认已支付。" };
  }
  if (!stayedOn(origin, response)) return { ok: false, status: "", note: "还不能确认已支付。" };
  const payload = await readJson(response);
  const order = payload && payload.ok === true ? payload.order : null;
  const status = order && typeof order.status === "string" ? order.status : "";
  return { ok: status === "paid", status, note: paymentNote(order) };
}
