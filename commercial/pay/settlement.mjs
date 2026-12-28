import { createHash } from "node:crypto";
import { ensurePacks, refreshBalance } from "../quota.mjs";

const PAID = new Set(["TRADE_SUCCESS", "TRADE_FINISHED"]);

export function tradeKey(id) {
  if (typeof id !== "string" || !/^\d{1,64}$/.test(id)) return null;
  return createHash("sha256").update("alipay:" + id).digest("hex");
}

function review(order, reason) {
  order.review = reason;
  return false;
}

// Called only after signature, app, seller, amount and payment-switch checks.
// Grant, reversal and transaction binding share the exclusive Pay snapshot writer.
export function settleNotification(orders, order, user, product, body, now) {
  const key = tradeKey(body.trade_no);
  if (!key || (order.tradeKey && order.tradeKey !== key)) return false;
  if (!order.tradeKey) {
    for (const other of orders.values()) if (other.tradeKey === key) return false;
  }
  const closed = body.trade_status === "TRADE_CLOSED";
  const refund = body.refund_fee;
  const full = closed && refund === order.amount && body.refund_amount === undefined;
  const hasRefund = refund !== undefined || body.refund_amount !== undefined || body.gmt_refund !== undefined;
  if (order.status === "refunded") return order.tradeKey === key;
  if (!full && !closed && !hasRefund && !PAID.has(body.trade_status)) return true;
  if (!user || user.id !== order.accountId) return review(order, "account_missing");
  if (order.status === "paid" && !order.tradeKey) return review(order, "legacy_unallocated");
  order.tradeKey = key;
  if (!full && (closed || hasRefund)) return review(order, closed && !hasRefund ? "closed_unconfirmed" : "refund_unconfirmed");
  if (full) {
    if (order.status === "paid") {
      const source = user.packs?.find(pack => pack.id === order.id);
      if (!source || source.revoked || !Number.isSafeInteger(order.granted) || order.granted <= 0 ||
          !Number.isSafeInteger(source.remaining) || source.remaining < 0 || source.remaining > order.granted ||
          !Number.isSafeInteger(user.total) || user.total < order.granted) return review(order, "allocation_mismatch");
      order.revoked = source.remaining;
      source.remaining = 0;
      source.revoked = true;
      user.total -= order.granted;
      refreshBalance(user, now);
    } else if (order.status !== "pending") return false;
    order.status = "refunded";
    order.refundedAt = new Date(now).toISOString();
    delete order.review;
    return true;
  }
  if (order.review) return false;
  if (order.status === "paid") return true;
  if (order.status !== "pending" || !product || product.id !== order.packageId || product.amount !== order.amount ||
      !Number.isSafeInteger(product.quota) || product.quota <= 0 || !["credit", "monthly"].includes(product.kind) ||
      (product.kind === "monthly" && !Number.isSafeInteger(product.expiresAt))) return review(order, "product_mismatch");
  ensurePacks(user);
  if (user.packs.some(pack => pack.id === order.id)) return review(order, "allocation_mismatch");
  user.packs.push({ id: order.id, kind: product.kind, remaining: product.quota, expiresAt: product.expiresAt ?? null });
  user.total += product.quota;
  refreshBalance(user, now);
  Object.assign(order, { status: "paid", granted: product.quota, paidAt: new Date(now).toISOString() });
  return true;
}
