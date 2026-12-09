/** Per-account computer, disk, and session records on the US host.
 * Deletion removes those records and that account's issued routines, so a later wake has nothing to start.
 * A live Aliyun DeleteInstance runs only when `allowed` is true
 * and the six Aliyun settings are present; otherwise no request is made. */

import { randomBytes } from "node:crypto";
import { destroyComputer } from "../aliyun-computer.mjs";
import { readPass } from "../pass.mjs";

export function emptyAccountRecords() {
  return { computers: new Map(), disks: new Map(), sessions: new Map() };
}

export function rememberAccountComputer(records, accountId, now) {
  let disk = records.disks.get(accountId);
  if (!disk) {
    disk = { id: `disk_${randomBytes(8).toString("hex")}`, accountId };
    records.disks.set(accountId, disk);
  }
  const existing = records.computers.get(accountId);
  const awakeN = (existing?.awakeN ?? 0);
  records.computers.set(accountId, { accountId, diskId: disk.id, state: "awake", awakeN });
  const session = { id: `ses_${randomBytes(8).toString("hex")}`, accountId, at: now };
  records.sessions.set(session.id, session);
  return { computer: records.computers.get(accountId), disk, session };
}

export function nextAwakeN(records, accountId) {
  const computer = records.computers.get(accountId);
  const n = (computer?.awakeN ?? 0) + 1;
  if (computer) computer.awakeN = n;
  else records.computers.set(accountId, { accountId, diskId: "", state: "awake", awakeN: n });
  return n;
}

export function deleteAccountRecords(records, accountId) {
  const removed = {
    computer: records.computers.delete(accountId),
    disk: records.disks.delete(accountId),
    sessions: 0,
  };
  for (const [id, row] of records.sessions) {
    if (row.accountId === accountId) {
      records.sessions.delete(id);
      removed.sessions += 1;
    }
  }
  return removed;
}

export function accountRecordSnapshot(records) {
  return {
    computers: [...records.computers],
    disks: [...records.disks],
    sessions: [...records.sessions],
  };
}

export function loadAccountRecords(records, saved) {
  records.computers.clear();
  records.disks.clear();
  records.sessions.clear();
  for (const [key, value] of saved?.computers ?? []) records.computers.set(key, value);
  for (const [key, value] of saved?.disks ?? []) records.disks.set(key, value);
  for (const [key, value] of saved?.sessions ?? []) records.sessions.set(key, value);
}

/** A Shenzhen delete pass. The bearer is not a login session and not a model call. */
export async function handleAccountDelete(authorization, records, opts = {}) {
  const token = String(authorization ?? "").replace(/^Bearer /, "");
  const pass = readPass(opts.passKey, token, opts.now ?? Date.now());
  if (!pass || pass.kind !== "delete") return { status: 401, body: { ok: false } };
  const removed = deleteAccountRecords(records, pass.uid);
  removed.routines = opts.routines?.delete(pass.uid) === true;
  const remote = await destroyComputer(pass.uid, { allowed: opts.allowed === true, env: opts.env, fetch: opts.fetch });
  if (opts.onDeleted) opts.onDeleted(pass.uid);
  return { status: 200, body: { ok: true, removed, remote: remote.remote === true } };
}
