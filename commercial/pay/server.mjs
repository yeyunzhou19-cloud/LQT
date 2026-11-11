/** Shenzhen account sidecar. It does not serve the model and does not
 * collect money: no Alipay credentials are read. Bind is 127.0.0.1:8787 unless
 * LINGQITU_PAY_PORT is set.
 *
 * Required settings:
 * - LINGQITU_PAY_STATE: path of the state file; accounts, sessions, orders, tasks and holds survive a restart.
 * - LINGQITU_PASS_SIGNING_KEY: Shenzhen's Ed25519 private key (`node commercial/keys.mjs`) that signs passes.
 * - LINGQITU_USAGE_VERIFY_KEY: the US runtime's Ed25519 public key that its usage reports must verify against. */

import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { PASS_TTL_MS, privateKey, publicKey, readUsage, signPass } from "../pass.mjs";
import { missingSettings, readState, writeState } from "../state.mjs";

const PACKAGES = [
  { id: "p70", title: "灵启途套餐 70", amount: "70.00", currency: "CNY", quota: 70 },
  { id: "p99", title: "灵启途套餐 99", amount: "99.00", currency: "CNY", quota: 99 },
  { id: "p140", title: "灵启途套餐 140", amount: "140.00", currency: "CNY", quota: 140 },
  { id: "p700", title: "灵启途套餐 700", amount: "700.00", currency: "CNY", quota: 700 },
];
const TASK_HOLD = 1;
const REPORT_GRACE_MS = 10 * 60 * 1000;
/** Model calls one turn may make: the desktop runtime stops a turn after 64 rounds too. */
const MAX_TURN_CALLS = 64;
/** Background helper calls (titles, memory upkeep, routing) are free but need a balance and are capped per day. */
const HELPER_DAILY = 200;
const DAY_MS = 24 * 60 * 60 * 1000;

const users = new Map();
const usersById = new Map();
const sessions = new Map();
const tasks = new Map();
const accounts = new Map();
const orders = new Map();
const TABLES = { users, usersById, sessions, tasks, accounts, orders };

export function loadPayState(file) {
  const saved = readState(file);
  for (const [name, table] of Object.entries(TABLES)) {
    table.clear();
    for (const [key, value] of saved?.[name] ?? []) table.set(key, value);
  }
}

export function savePayState(file) {
  writeState(file, Object.fromEntries(Object.entries(TABLES).map(([name, table]) => [name, [...table]])));
}

export function payKeys(env = process.env) {
  return { pass: privateKey(env.LINGQITU_PASS_SIGNING_KEY), usage: publicKey(env.LINGQITU_USAGE_VERIFY_KEY) };
}

export function payConfigProblems(env = process.env) {
  const keys = payKeys(env);
  return missingSettings({
    LINGQITU_PAY_STATE: Boolean(env.LINGQITU_PAY_STATE),
    LINGQITU_PASS_SIGNING_KEY: Boolean(keys.pass),
    LINGQITU_USAGE_VERIFY_KEY: Boolean(keys.usage),
  });
}

function sessionKey(raw) {
  return createHash("sha256").update(raw).digest("hex");
}

function openSession(user) {
  const session = token();
  sessions.set(sessionKey(session), user.id);
  return session;
}

function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(password, salt, 32).toString("hex")}`;
}

function passwordMatches(stored, password) {
  const [salt, hash] = String(stored).split(":");
  if (!salt || !hash) return false;
  const left = Buffer.from(hash, "hex");
  const right = scryptSync(password, salt, 32);
  return left.length === right.length && timingSafeEqual(left, right);
}

function token() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function userFrom(authorization) {
  const raw = String(authorization ?? "").replace(/^Bearer /, "");
  if (!raw) return null;
  return usersById.get(sessions.get(sessionKey(raw))) ?? null;
}

function newUser(email, phone) {
  const user = { id: crypto.randomUUID(), email, phone, createdAt: new Date().toISOString(), turns: 0, total: 0 };
  usersById.set(user.id, user);
  return user;
}

export function credit(userId, amount) {
  const user = usersById.get(userId);
  if (!user || !Number.isInteger(amount) || amount <= 0) return false;
  user.turns += amount;
  user.total += amount;
  return true;
}

function release(task, charge) {
  const user = usersById.get(task.userId);
  if (user) user.turns += task.hold - charge;
  task.charged = charge;
  task.hold = 0;
}

function releaseStale(userId, now) {
  for (const task of tasks.values()) {
    if (task.userId === userId && task.hold > 0 && now > task.holdUntil) release(task, 0);
  }
}

/** One report per issued pass. The first billable call charges the task; the rest only add tokens. */
function settleUsage(report) {
  const task = tasks.get(report.tid);
  if (!task || task.userId !== report.uid || report.n >= (task.calls ?? 1)) return { status: 404, body: { ok: false } };
  task.reported ??= [];
  if (task.reported.includes(report.n)) return { status: 409, body: { ok: false } };
  task.reported.push(report.n);
  task.usage = {
    prompt_tokens: (task.usage?.prompt_tokens ?? 0) + report.usage.prompt_tokens,
    completion_tokens: (task.usage?.completion_tokens ?? 0) + report.usage.completion_tokens,
  };
  const billable = report.ok && report.usage.prompt_tokens + report.usage.completion_tokens > 0;
  if (!billable || task.billed || task.kind === "helper") return { status: 200, body: { ok: true } };
  task.billed = true;
  if (task.hold > 0) {
    release(task, task.hold);
  } else {
    const user = usersById.get(task.userId);
    const late = Math.min(TASK_HOLD, Math.max(0, user?.turns ?? 0));
    if (user) user.turns -= late;
    task.charged = late;
  }
  return { status: 200, body: { ok: true } };
}

function helpersToday(userId, now) {
  let count = 0;
  for (const task of tasks.values()) if (task.userId === userId && task.kind === "helper" && now - task.openedAt < DAY_MS) count += 1;
  return count;
}

/** `testPhoneCodes` admits any 6-digit code. It is for the local sidecar only; nothing sends SMS yet. */
export function handlePay(method, path, body, authorization, now = Date.now(), { testPhoneCodes = false } = {}) {
  if (method === "GET" && path === "/api/health") return { status: 200, body: { ok: true } };
  if (method === "GET" && path === "/api/packages") return { status: 200, body: { ok: true, packages: PACKAGES, payments: false } };
  if (method === "POST" && path === "/api/auth/register") {
    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    if (!email.includes("@") || password.length < 8) return { status: 400, body: { ok: false, message: "网络错误，稍后重试" } };
    if (users.has(email)) return { status: 400, body: { ok: false, message: "网络错误，稍后重试" } };
    const user = newUser(email, "");
    users.set(email, { password: hashPassword(password), userId: user.id });
    return { status: 200, body: { ok: true, token: openSession(user), user } };
  }
  if (method === "POST" && path === "/api/auth/login") {
    const email = String(body.email ?? "").trim().toLowerCase();
    const row = users.get(email);
    const user = row && passwordMatches(row.password, String(body.password ?? "")) ? usersById.get(row.userId) : null;
    if (!user) return { status: 400, body: { ok: false, message: "网络错误，稍后重试" } };
    return { status: 200, body: { ok: true, token: openSession(user), user } };
  }
  if (method === "POST" && path === "/api/auth/code" && testPhoneCodes) {
    const phone = String(body.phone ?? "");
    const code = String(body.code ?? "");
    if (!/^1\d{10}$/.test(phone) || !/^\d{6}$/.test(code)) return { status: 400, body: { ok: false, message: "网络错误，稍后重试" } };
    const user = newUser("", phone);
    return { status: 200, body: { ok: true, token: openSession(user), user } };
  }
  if (method === "POST" && path === "/api/auth/logout") {
    const raw = String(authorization ?? "").replace(/^Bearer /, "");
    if (raw) sessions.delete(sessionKey(raw));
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
    releaseStale(user.id, now);
    const mine = [...tasks.values()].filter((task) => task.userId === user.id && task.kind !== "helper").map(({ id, title, body: text, status }) => ({ id, title, body: text, status }));
    return { status: 200, body: { ok: true, tasks: mine, turns: user.turns, total: user.total } };
  }
  if (method === "POST" && path === "/api/cloud/tasks") {
    const user = userFrom(authorization);
    if (!user) return { status: 401, body: { ok: false, message: "网络错误，稍后重试" } };
    releaseStale(user.id, now);
    if (user.turns < TASK_HOLD) return { status: 200, body: { ok: false, message: "额度已用完。", turns: user.turns, total: user.total } };
    const key = payKeys().pass;
    if (!key) return { status: 503, body: { ok: false, message: "网络错误，稍后重试" } };
    const helper = body.kind === "helper";
    if (helper && helpersToday(user.id, now) >= HELPER_DAILY) return { status: 429, body: { ok: false, message: "网络错误，稍后重试" } };
    const first = Array.isArray(body.messages) ? body.messages.find((row) => row && row.role === "user" && typeof row.content === "string") : null;
    const hold = helper ? 0 : TASK_HOLD;
    const task = {
      id: crypto.randomUUID(),
      userId: user.id,
      kind: helper ? "helper" : "turn",
      title: helper ? "" : String(first?.content ?? "").slice(0, 80) || "对话",
      body: "",
      status: "running",
      openedAt: now,
      hold,
      holdUntil: now + PASS_TTL_MS + REPORT_GRACE_MS,
      charged: 0,
      billed: false,
      calls: 1,
      reported: [],
      usage: null,
    };
    user.turns -= hold;
    tasks.set(task.id, task);
    const pass = signPass(key, { uid: user.id, tid: task.id }, now);
    return { status: 200, body: { ok: true, task: { id: task.id, title: task.title, body: task.body, status: task.status }, pass, turns: user.turns, total: user.total } };
  }
  if (method === "POST" && path === "/api/cloud/usage") {
    const report = readUsage(payKeys().usage, body.report);
    if (!report) return { status: 401, body: { ok: false } };
    return settleUsage(report);
  }
  const taskMatch = path.match(/^\/api\/cloud\/tasks\/([^/]+)(?:\/(settle|pass))?$/);
  if (taskMatch) {
    const user = userFrom(authorization);
    const task = tasks.get(decodeURIComponent(taskMatch[1]));
    if (!user || !task || task.userId !== user.id) return { status: 401, body: { ok: false, message: "网络错误，稍后重试" } };
    const view = () => ({ id: task.id, title: task.title, body: task.body, status: task.status });
    if (method === "POST" && taskMatch[2] === "pass") {
      const key = payKeys().pass;
      if (!key) return { status: 503, body: { ok: false, message: "网络错误，稍后重试" } };
      const limit = task.kind === "helper" ? 1 : MAX_TURN_CALLS;
      if (task.status !== "running") return { status: 409, body: { ok: false, message: "网络错误，稍后重试" } };
      if (task.calls >= limit) return { status: 429, body: { ok: false, message: "这一轮的步骤太多，已经停下。" } };
      const n = task.calls;
      task.calls += 1;
      task.holdUntil = Math.max(task.holdUntil, now + PASS_TTL_MS + REPORT_GRACE_MS);
      return { status: 200, body: { ok: true, pass: signPass(key, { uid: user.id, tid: task.id, n }, now) } };
    }
    if (method === "POST" && taskMatch[2] === "settle") {
      task.status = "done";
      if (task.hold > 0 && !task.billed) release(task, 0);
      task.body = typeof body.text === "string" ? body.text : typeof body.error === "string" ? body.error : task.body;
      return { status: 200, body: { ok: true, task: view() } };
    }
    if (method === "GET") return { status: 200, body: { ok: true, task: view() } };
  }
  return { status: 404, body: { ok: false, message: "网络错误，稍后重试" } };
}

export function startPayServer(port = Number(process.env.LINGQITU_PAY_PORT || 8787)) {
  const problems = payConfigProblems();
  if (problems.length) throw new Error(`Shenzhen pay server is missing or has unusable settings: ${problems.join(", ")}`);
  const file = process.env.LINGQITU_PAY_STATE;
  const testPhoneCodes = process.env.LINGQITU_PAY_TEST_PHONE_CODES === "1";
  loadPayState(file);
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { body = {}; }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const result = handlePay(request.method ?? "GET", url.pathname, body, request.headers.authorization, Date.now(), { testPhoneCodes });
    savePayState(file);
    const text = result.type === "text";
    response.writeHead(result.status, { "content-type": text ? "text/plain; charset=utf-8" : "application/json; charset=utf-8" });
    response.end(text ? String(result.body) : JSON.stringify(result.body));
  });
  server.listen(port, "127.0.0.1");
  return server;
}

if (process.argv[1] && process.argv[1].endsWith("server.mjs")) startPayServer();
