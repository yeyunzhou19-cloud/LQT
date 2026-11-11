/** Local Shenzhen account sidecar. It does not serve the model and does not
 * collect money: no Alipay credentials are read. Bind is 127.0.0.1:8787 unless
 * LINGQITU_PAY_PORT is set. */

import { createServer } from "node:http";
import { signPass, passSecret } from "../pass.mjs";

const PACKAGES = [
  { id: "p70", title: "灵启途套餐 70", amount: "70.00", currency: "CNY", quota: 70 },
  { id: "p99", title: "灵启途套餐 99", amount: "99.00", currency: "CNY", quota: 99 },
  { id: "p140", title: "灵启途套餐 140", amount: "140.00", currency: "CNY", quota: 140 },
  { id: "p700", title: "灵启途套餐 700", amount: "700.00", currency: "CNY", quota: 700 },
];
const FREE_TURNS = 3;

const users = new Map();
const sessions = new Map();
const tasks = new Map();
const accounts = new Map();
const orders = new Map();

function token() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function userFrom(authorization) {
  const raw = String(authorization ?? "").replace(/^Bearer /, "");
  return sessions.get(raw) ?? null;
}

export function handlePay(method, path, body, authorization) {
  if (method === "GET" && path === "/api/packages") return { status: 200, body: { ok: true, packages: PACKAGES, payments: false } };
  if (method === "POST" && path === "/api/auth/register") {
    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    if (!email.includes("@") || password.length < 8) return { status: 400, body: { ok: false, message: "网络错误，稍后重试" } };
    if (users.has(email)) return { status: 400, body: { ok: false, message: "网络错误，稍后重试" } };
    const user = { id: crypto.randomUUID(), email, phone: "", createdAt: new Date().toISOString(), turns: FREE_TURNS, total: 0 };
    users.set(email, { password, user });
    const session = token();
    sessions.set(session, user);
    return { status: 200, body: { ok: true, token: session, user } };
  }
  if (method === "POST" && path === "/api/auth/login") {
    const email = String(body.email ?? "").trim().toLowerCase();
    const row = users.get(email);
    if (!row || row.password !== String(body.password ?? "")) return { status: 400, body: { ok: false, message: "网络错误，稍后重试" } };
    const session = token();
    sessions.set(session, row.user);
    return { status: 200, body: { ok: true, token: session, user: row.user } };
  }
  // Local sidecar only. The published web app signs in with email and password; this body is not a production contract.
  if (method === "POST" && path === "/api/auth/code") {
    const phone = String(body.phone ?? "");
    const code = String(body.code ?? "");
    if (!/^1\d{10}$/.test(phone) || !/^\d{6}$/.test(code)) return { status: 400, body: { ok: false, message: "网络错误，稍后重试" } };
    const user = { id: crypto.randomUUID(), email: "", phone, createdAt: new Date().toISOString(), turns: FREE_TURNS, total: 0 };
    const session = token();
    sessions.set(session, user);
    return { status: 200, body: { ok: true, token: session, user } };
  }
  if (method === "POST" && path === "/api/auth/logout") {
    const raw = String(authorization ?? "").replace(/^Bearer /, "");
    sessions.delete(raw);
    return { status: 200, body: { ok: true } };
  }
  // Unsigned Alipay callbacks stay failure and do not change an order.
  if (method === "POST" && (path === "/api/alipay/notify" || path === "/api/alipay/notify/")) {
    return { status: 200, body: "failure", type: "text" };
  }
  if (method === "POST" && path === "/api/accounts") {
    const clientId = String(body.clientId ?? "");
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(clientId)) return { status: 400, body: { ok: false, message: "网络错误，稍后重试" } };
    let account = accounts.get(clientId);
    if (!account) {
      account = { id: crypto.randomUUID(), createdAt: new Date().toISOString() };
      accounts.set(clientId, account);
    }
    return { status: 200, body: { ok: true, account: { id: account.id, createdAt: account.createdAt } } };
  }
  if (method === "GET" && path === "/api/auth/me") {
    const user = userFrom(authorization);
    if (!user) return { status: 401, body: { ok: false, message: "网络错误，稍后重试" } };
    return { status: 200, body: { ok: true, user } };
  }
  if (method === "POST" && path === "/api/orders") {
    const sessionUser = userFrom(authorization);
    const packageId = String(body.packageId ?? "");
    const pack = PACKAGES.find((item) => item.id === packageId);
    const requested = body.accountId === undefined || body.accountId === null ? "" : String(body.accountId);
    let accountId = "";
    if (sessionUser) {
      if (requested && requested !== sessionUser.id) return { status: 400, body: { ok: false, message: "网络错误，稍后重试" } };
      accountId = sessionUser.id;
    } else if ([...accounts.values()].some((account) => account.id === requested)) {
      accountId = requested;
    }
    if (!accountId || !pack) return { status: 400, body: { ok: false, message: "网络错误，稍后重试" } };
    const order = {
      id: `o${crypto.randomUUID().replaceAll("-", "")}`,
      accountId,
      packageId,
      amount: pack.amount,
      currency: pack.currency,
      subject: pack.title,
      status: "pending",
      createdAt: new Date().toISOString(),
    };
    orders.set(order.id, order);
    return { status: 200, body: { ok: true, order } };
  }
  const orderMatch = path.match(/^\/api\/orders\/([^/]+)$/);
  if (method === "GET" && orderMatch) {
    const user = userFrom(authorization);
    const order = orders.get(decodeURIComponent(orderMatch[1]));
    if (!user || !order || order.accountId !== user.id) return { status: 404, body: { ok: false, message: "网络错误，稍后重试" } };
    return { status: 200, body: { ok: true, order } };
  }
  if (method === "GET" && path === "/api/board") {
    const user = userFrom(authorization);
    if (!user) return { status: 401, body: { ok: false, message: "网络错误，稍后重试" } };
    const mine = [...tasks.values()].filter((task) => task.userId === user.id);
    return { status: 200, body: { ok: true, tasks: mine, turns: user.turns, total: user.total } };
  }
  if (method === "POST" && path === "/api/cloud/tasks") {
    const user = userFrom(authorization);
    if (!user) return { status: 401, body: { ok: false, message: "网络错误，稍后重试" } };
    if (user.turns <= 0) return { status: 200, body: { ok: false, message: "额度已用完。", turns: user.turns, total: user.total } };
    const first = Array.isArray(body.messages) ? body.messages.find((row) => row && row.role === "user" && typeof row.content === "string") : null;
    user.turns -= 1;
    const task = {
      id: crypto.randomUUID(),
      userId: user.id,
      title: String(first?.content ?? "").slice(0, 80),
      body: "",
      status: "running",
    };
    tasks.set(task.id, task);
    const pass = signPass(passSecret(), { uid: user.id, tid: task.id });
    return { status: 200, body: { ok: true, task: { id: task.id, title: task.title, body: task.body, status: task.status }, ...(pass ? { pass } : {}), turns: user.turns, total: user.total } };
  }
  const taskMatch = path.match(/^\/api\/cloud\/tasks\/([^/]+)(?:\/(settle))?$/);
  if (taskMatch) {
    const user = userFrom(authorization);
    const task = tasks.get(decodeURIComponent(taskMatch[1]));
    if (!user || !task || task.userId !== user.id) return { status: 401, body: { ok: false, message: "网络错误，稍后重试" } };
    if (method === "POST" && taskMatch[2] === "settle") {
      task.status = "done";
      task.body = typeof body.text === "string" ? body.text : typeof body.error === "string" ? body.error : task.body;
      return { status: 200, body: { ok: true, task } };
    }
    if (method === "GET") return { status: 200, body: { ok: true, task } };
  }
  return { status: 404, body: { ok: false, message: "网络错误，稍后重试" } };
}

export function startPayServer(port = Number(process.env.LINGQITU_PAY_PORT || 8787)) {
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { body = {}; }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const result = handlePay(request.method ?? "GET", url.pathname, body, request.headers.authorization);
    const text = result.type === "text";
    response.writeHead(result.status, { "content-type": text ? "text/plain; charset=utf-8" : "application/json; charset=utf-8" });
    response.end(text ? String(result.body) : JSON.stringify(result.body));
  });
  server.listen(port, "127.0.0.1");
  return server;
}

if (process.argv[1] && process.argv[1].endsWith("server.mjs")) startPayServer();
