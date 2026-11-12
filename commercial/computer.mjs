/** One cloud computer per account, and the desktops paired to it.
 * A desktop token is returned once and stored only as a hash. Re-pairing deletes the old desktop
 * before the new token exists, so the old desktop cannot open the computer again. */

import { createHash, randomBytes } from "node:crypto";

export const MAX_DESKTOPS = 8;

export function computerIdFor(accountId) {
  return `cmp_${createHash("sha256").update(String(accountId)).digest("hex").slice(0, 20)}`;
}

export function canStartComputer(user) {
  return Boolean(user) && Number.isInteger(user.turns) && user.turns > 0;
}

function token() {
  return randomBytes(32).toString("base64url");
}

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

function desktopsOf(desktops, accountId) {
  return [...desktops.values()].filter((row) => row.accountId === accountId);
}

function ensureComputer(computers, accountId) {
  const id = computerIdFor(accountId);
  const existing = computers.get(accountId);
  if (existing) return existing;
  const computer = { id, accountId };
  computers.set(accountId, computer);
  return computer;
}

export function accountComputer(computers, accountId) {
  return computers.get(accountId) ?? null;
}

export function listDesktops(desktops, accountId) {
  return desktopsOf(desktops, accountId).map(({ id, pairedAt }) => ({ id, pairedAt }));
}

/** Pair another desktop onto the account's one computer. */
export function pairDesktop(desktops, computers, accountId, now) {
  if (desktopsOf(desktops, accountId).length >= MAX_DESKTOPS) return { error: "full" };
  const secret = token();
  const desktop = { id: `dsk_${randomBytes(8).toString("hex")}`, accountId, tokenHash: hash(secret), pairedAt: now };
  desktops.set(desktop.id, desktop);
  return { desktop: { id: desktop.id, pairedAt: desktop.pairedAt }, token: secret, computer: ensureComputer(computers, accountId) };
}

/** Replace one desktop. The previous id and token are gone before this returns. */
export function repairDesktop(desktops, computers, accountId, desktopId, now) {
  const current = desktops.get(desktopId);
  if (!current || current.accountId !== accountId) return { error: "missing" };
  desktops.delete(desktopId);
  const paired = pairDesktop(desktops, computers, accountId, now);
  if (paired.error) {
    desktops.set(desktopId, current);
    return paired;
  }
  return paired;
}

export function revokeDesktop(desktops, accountId, desktopId) {
  const current = desktops.get(desktopId);
  if (!current || current.accountId !== accountId) return false;
  desktops.delete(desktopId);
  return true;
}

export function desktopOwned(desktops, accountId, desktopId) {
  const current = desktops.get(desktopId);
  return Boolean(current && current.accountId === accountId);
}
