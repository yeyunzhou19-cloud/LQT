/** Same operations as `boat.ts`: find, provision, wake, join, sleep, exec.
 * The owner id is the account. Every teammate passes that same id and reaches one instance.
 * Quota defaults to closed so a caller cannot boot a machine by forgetting the check. */

import type { AppConfig } from "./config.ts";
import {
  computerConfigured as aliyunConfigured,
  execOnComputer,
  findComputer,
  instanceNameFor,
  openComputer,
  sleepComputer,
} from "../commercial/aliyun-computer.mjs";

export {
  isolatedRemoteCommand,
  MAX_REMOTE_COMMAND_LENGTH,
  PANEL_FRAME_QUALITY,
  PANEL_FRAME_WIDTH,
  panelShotCommand,
  SLEEPING_BOAT_STATES,
  boatTurnLifecycleAction,
} from "./boat.ts";

export type { BoatTurnLifecycleAction, ManagedBoatInventory, ManagedBoatInventoryInstance, ManagedBoatOwner } from "./boat.ts";

type ComputerQuota = (accountId: string) => boolean;

let quota: ComputerQuota = () => false;

export function setComputerQuotaCheck(check: ComputerQuota): void {
  quota = check;
}

export function boatConfigured(_cfg?: AppConfig): boolean {
  return aliyunConfigured();
}

function machineOf(opened: { id: string; name: string; state: string; joinUrl: string | null } | null) {
  if (!opened) return null;
  return { id: opened.id, name: opened.name, state: opened.state, desktopAvailable: opened.joinUrl !== null };
}

export async function findBoat(_cfg: AppConfig, accountId: string) {
  return machineOf(await findComputer(accountId));
}

export async function provisionBoat(_cfg: AppConfig, accountId: string, _name: string) {
  const opened = await openComputer(accountId, { allowed: quota(accountId) });
  return { boxId: opened.id, machineName: opened.name, reused: false, state: opened.state, joinUrl: opened.joinUrl };
}

export async function readyBoat(_cfg: AppConfig, accountId: string, _budgetMs = 60_000) {
  const opened = await openComputer(accountId, { allowed: quota(accountId) });
  return machineOf(opened);
}

export async function joinBoat(_cfg: AppConfig, accountId: string) {
  const opened = await findComputer(accountId);
  if (!opened?.joinUrl) throw Object.assign(new Error("云端电脑还没就绪"), { status: 409 });
  return { joinUrl: opened.joinUrl, state: opened.state };
}

export async function joinReadyBoat(cfg: AppConfig, accountId: string) {
  return joinBoat(cfg, accountId);
}

export async function sleepBoat(_cfg: AppConfig, accountId: string) {
  await sleepComputer(accountId);
  return { ok: true as const };
}

export async function execOnBoat(_cfg: AppConfig, accountId: string, command: string) {
  const result = await execOnComputer(accountId, command);
  return { exitCode: result.exitCode, stdout: result.stdout.slice(-4000), stderr: result.stderr.slice(-2000) };
}

export async function boatStatus(cfg: AppConfig, accountId: string) {
  if (!boatConfigured(cfg)) return { configured: false, box: null };
  const machine = await findBoat(cfg, accountId);
  return { configured: true, box: machine ? { boxId: machine.id, state: machine.state, desktopAvailable: machine.desktopAvailable } : null };
}

export function accountInstanceName(accountId: string): string {
  return instanceNameFor(accountId);
}
