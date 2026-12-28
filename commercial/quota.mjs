/** One balance for token calls, video jobs, and awake computer time.
 * A monthly pack lasts until expiresAt; what remains is dropped, not carried.
 * A credit pack does not expire. A freeze takes monthly packs first, soonest expiry first.
 * Settle charges from that freeze and refunds the rest. A monthly refund at or after expiresAt is dropped. */

export const TASK_HOLD = 1;

export function ensurePacks(user) {
  if (Array.isArray(user.packs)) return user;
  const remaining = Number.isInteger(user.turns) && user.turns > 0 ? user.turns : 0;
  user.packs = [{ id: "credit", kind: "credit", remaining, expiresAt: null }];
  return user;
}

export function refreshBalance(user, now) {
  ensurePacks(user);
  let turns = 0;
  for (const pack of user.packs) {
    if (pack.kind === "monthly" && Number.isInteger(pack.expiresAt) && now >= pack.expiresAt) pack.remaining = 0;
    if (pack.remaining > 0) turns += pack.remaining;
  }
  user.turns = turns;
  return turns;
}

export function grantCredit(user, amount, now) {
  ensurePacks(user);
  const pack = user.packs.find((row) => row.kind === "credit");
  pack.remaining += amount;
  user.total += amount;
  return refreshBalance(user, now);
}

export function grantMonthly(user, amount, expiresAt, now) {
  ensurePacks(user);
  user.packs.push({
    id: `monthly-${expiresAt}-${user.packs.length}`,
    kind: "monthly",
    remaining: amount,
    expiresAt,
  });
  user.total += amount;
  return refreshBalance(user, now);
}

function sources(user, now) {
  refreshBalance(user, now);
  const monthly = user.packs.filter((pack) => pack.kind === "monthly" && pack.remaining > 0);
  monthly.sort((a, b) => a.expiresAt - b.expiresAt);
  const credit = user.packs.filter((pack) => pack.kind === "credit" && pack.remaining > 0);
  return [...monthly, ...credit];
}

/** Takes `amount` out of the balance. `parts` records which packs funded the freeze, monthly first. */
export function freezeBalance(user, amount, now) {
  if (!Number.isInteger(amount) || amount < 0) return { ok: false, parts: [] };
  if (refreshBalance(user, now) < amount) return { ok: false, parts: [] };
  const parts = [];
  let left = amount;
  for (const pack of sources(user, now)) {
    if (left === 0) break;
    const take = Math.min(pack.remaining, left);
    if (take === 0) continue;
    pack.remaining -= take;
    left -= take;
    parts.push({ id: pack.id, kind: pack.kind, amount: take });
  }
  refreshBalance(user, now);
  return { ok: left === 0, parts };
}

/** Charges `charge` against a freeze and puts the unused part back. Expired monthly packs do not receive a refund. */
export function settleBalance(user, parts, charge, now) {
  ensurePacks(user);
  let left = Number.isInteger(charge) && charge > 0 ? charge : 0;
  for (const part of parts ?? []) {
    const used = Math.min(part.amount, left);
    const refund = part.amount - used;
    left -= used;
    if (refund <= 0) continue;
    const pack = user.packs.find((row) => row.id === part.id);
    const expired = pack?.kind === "monthly" && Number.isInteger(pack.expiresAt) && now >= pack.expiresAt;
    if (pack && !pack.revoked && !expired) pack.remaining += refund;
  }
  refreshBalance(user, now);
  return (Number.isInteger(charge) && charge > 0 ? charge : 0) - left;
}

/** Quota units for a stretch of awake time. A missing or non-positive rate charges nothing. */
export function awakeCharge(elapsedMs, msPerUnit) {
  if (!Number.isInteger(msPerUnit) || msPerUnit <= 0 || !Number.isInteger(elapsedMs) || elapsedMs <= 0) return 0;
  return Math.ceil(elapsedMs / msPerUnit);
}
