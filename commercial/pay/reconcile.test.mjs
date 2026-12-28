import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { reconcileOrders } from "./reconcile.mjs";
import { tradeKey } from "./settlement.mjs";

const id = "o" + "1".repeat(32);
const other = "o" + "2".repeat(32);
const trade = "12345678901234567890";
const userId = "private-account";
const receipt = { out_trade_no: id, trade_no: trade, total_amount: "70.00", status: "paid" };
function sample() {
  const order = { id, tradeKey: tradeKey(trade), amount: "70.00", status: "paid", accountId: userId, granted: 70 };
  const user = { packs: [{ id, remaining: 69 }] };
  return { orders: [[id, order]], usersById: [[userId, user]] };
}

test("reconciliation compares a full statement without mutating input or returning transaction or user details", () => {
  const state = sample();
  const copy = structuredClone(state);
  assert.deepEqual(reconcileOrders(state, [receipt]).issues, []);
  assert.equal(reconcileOrders(state).compared, false);
  const result = reconcileOrders(state, [{ ...receipt, trade_no: "99", total_amount: "71.00", status: "refunded" },
    receipt, { ...receipt, out_trade_no: other }]);
  assert.deepEqual(result.issues.map(i => i.reason), ["trade_mismatch", "amount_mismatch", "status_mismatch", "duplicate_statement_order", "missing_order"]);
  assert.deepEqual(state, copy);
  assert.doesNotMatch(JSON.stringify(result), /private-account|12345678901234567890/);
  assert.equal(reconcileOrders(state, []).issues[0].reason, "missing_statement_order");
});

test("legacy payments, partial refunds, revived balances and wrong-account grants are reported", () => {
  const state = sample();
  const order = state.orders[0][1];
  delete order.tradeKey;
  order.review = "refund_unconfirmed";
  order.status = "refunded";
  state.usersById.push(["other", { packs: [{ id, remaining: 1 }] }]);
  assert.deepEqual(reconcileOrders(state).issues.map(i => i.reason),
    ["review_required", "missing_trade_binding", "allocation_mismatch", "unexpected_allocation"]);
});

test("offline command distinguishes clean, inconsistent and malformed inputs without echoing data", () => {
  for (const [statement, expected] of [[[receipt], 0], [[], 1], [[{ out_trade_no: "private-account" }], 2]]) {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("./reconcile.mjs", import.meta.url))],
      { encoding: "utf8", input: JSON.stringify({ snapshot: sample(), statement }) });
    assert.equal(result.status, expected);
    assert.doesNotMatch(result.stdout + result.stderr, /private-account|12345678901234567890/);
  }
});
