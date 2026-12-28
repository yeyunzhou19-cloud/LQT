import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { tradeKey } from "./settlement.mjs";

const ORDER = /^o[0-9a-f]{32}$/;

// Statements are comparison data only. Never call settlement code or print the raw input.
export function reconcileOrders(snapshot, statement) {
  if (!Array.isArray(snapshot.orders) || !Array.isArray(snapshot.usersById)) throw new Error("snapshot");
  const users = new Map(snapshot.usersById);
  const orders = new Map(snapshot.orders);
  if (orders.size !== snapshot.orders.length || users.size !== snapshot.usersById.length) throw new Error("duplicate key");
  const issues = [];
  const flag = (id, reason) => issues.push({ id, reason });
  const trades = new Map();
  for (const [id, order] of orders) {
    if (typeof id !== "string" || !ORDER.test(id) || order.id !== id) throw new Error("order");
    if (order.review) flag(id, "review_required");
    if (order.tradeKey) {
      if (trades.has(order.tradeKey)) flag(id, "duplicate_trade");
      trades.set(order.tradeKey, id);
    }
    if (order.status === "pending") continue;
    if (!["paid", "refunded"].includes(order.status)) { flag(id, "unexpected_status"); continue; }
    if (!order.tradeKey) flag(id, "missing_trade_binding");
    const user = users.get(order.accountId);
    if (!user) { flag(id, "account_unavailable"); continue; }
    const packs = user.packs?.filter(p => p.id === id) ?? [];
    if (order.status === "refunded" && order.granted === undefined && !packs.length) continue;
    if (packs.length !== 1) { flag(id, "allocation_missing_or_duplicate"); continue; }
    const [pack] = packs;
    if (!Number.isSafeInteger(order.granted) || order.granted <= 0 || !Number.isSafeInteger(pack.remaining) ||
        pack.remaining < 0 || pack.remaining > order.granted || (order.status === "refunded"
          ? !pack.revoked || pack.remaining !== 0 : pack.revoked)) flag(id, "allocation_mismatch");
  }
  for (const [userId, user] of users) {
    for (const pack of user.packs ?? []) {
      if (typeof pack.id !== "string" || !ORDER.test(pack.id)) continue;
      const order = orders.get(pack.id);
      if (!order || order.accountId !== userId || order.status === "pending") flag(pack.id, "unexpected_allocation");
    }
  }
  if (statement !== undefined) {
    if (!Array.isArray(statement)) throw new Error("statement");
    const seen = new Set();
    for (const row of statement) {
      const id = row.out_trade_no;
      const key = tradeKey(row.trade_no);
      if (typeof id !== "string" || !ORDER.test(id) || !key || !["paid", "refunded"].includes(row.status) ||
          typeof row.total_amount !== "string" || !/^\d+\.\d{2}$/.test(row.total_amount)) throw new Error("statement row");
      if (seen.has(id)) flag(id, "duplicate_statement_order");
      seen.add(id);
      const order = orders.get(id);
      if (!order) { flag(id, "missing_order"); continue; }
      if (order.tradeKey && order.tradeKey !== key) flag(id, "trade_mismatch");
      if (order.amount !== row.total_amount) flag(id, "amount_mismatch");
      if (order.status !== row.status) flag(id, "status_mismatch");
    }
    for (const [id, order] of orders) {
      if (order.status !== "pending" && !seen.has(id)) flag(id, "missing_statement_order");
    }
  }
  return { orders: orders.size, compared: statement !== undefined, issues };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const input = JSON.parse(readFileSync(0, "utf8"));
    const result = reconcileOrders(input.snapshot, input.statement);
    console.log(JSON.stringify(result));
    if (result.issues.length) process.exitCode = 1;
  } catch {
    console.error("Invalid reconciliation input");
    process.exitCode = 2;
  }
}
