import assert from "node:assert/strict";
import test from "node:test";
import { awakeCharge, freezeBalance, grantCredit, grantMonthly, refreshBalance, settleBalance } from "./quota.mjs";

function user() {
  return { turns: 0, total: 0 };
}

test("monthly packs expire, credit packs do not, and a freeze takes the monthly pack first", () => {
  const account = user();
  grantMonthly(account, 4, 1_000, 0);
  grantCredit(account, 3, 0);
  assert.equal(account.turns, 7);
  assert.equal(refreshBalance(account, 1_000), 3);
  assert.equal(account.packs.find((pack) => pack.kind === "monthly").remaining, 0);

  const again = user();
  grantMonthly(again, 4, 5_000, 0);
  grantCredit(again, 3, 0);
  const frozen = freezeBalance(again, 5, 0);
  assert.equal(frozen.ok, true);
  assert.deepEqual(frozen.parts.map((part) => part.kind), ["monthly", "credit"]);
  assert.deepEqual(frozen.parts.map((part) => part.amount), [4, 1]);
  assert.equal(again.turns, 2);
  settleBalance(again, frozen.parts, 1, 0);
  assert.equal(again.packs.find((pack) => pack.kind === "monthly").remaining, 3);
  assert.equal(again.packs.find((pack) => pack.kind === "credit").remaining, 3);
  assert.equal(again.turns, 6);

  const expired = freezeBalance(again, 2, 0);
  settleBalance(again, expired.parts, 0, 5_000);
  assert.equal(again.packs.find((pack) => pack.kind === "monthly").remaining, 0);
  assert.equal(again.packs.find((pack) => pack.kind === "credit").remaining, 3);
  assert.equal(again.turns, 3);
});

test("awake time charges only for a positive rate and a positive duration", () => {
  assert.equal(awakeCharge(0, 1000), 0);
  assert.equal(awakeCharge(1500, null), 0);
  assert.equal(awakeCharge(1500, 1000), 2);
  assert.equal(awakeCharge(1000, 1000), 1);
});
