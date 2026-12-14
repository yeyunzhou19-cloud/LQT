/** Same operations the desktop server asks of a cloud computer: find, provision, wake, join, sleep, exec, screenshot, list, delete.
 * The owner id is the account. Every teammate passes that same id and reaches one instance.
 * Quota defaults to closed so a caller cannot boot a machine by forgetting the check. */

import type { AppConfig } from "./config.ts";
import { computerOwnerForBot } from "./account-computer.ts";
import {
  commandOnInstance,
  computerConfigured as aliyunConfigured,
  deleteComputer,
  execOnComputer,
  findComputer,
  instanceNameFor,
  openComputer,
  sleepComputer,
} from "../commercial/aliyun-computer.mjs";
import {
  assertBoatNotDeleting,
  isolatedRemoteCommand,
  MAX_REMOTE_COMMAND_LENGTH,
  panelShotCommand,
  SLEEPING_BOAT_STATES,
  boatTurnLifecycleAction,
  type ManagedBoatInventory,
  type ManagedBoatInventoryInstance,
  type ManagedBoatOwner,
} from "./boat.ts";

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

type ComputerView = { id: string; name: string; state: string; joinUrl: string | null };
type ComputerQuota = (accountId: string) => boolean;

const FRAME_PATH = "/tmp/ogb-panel.jpg";
const MAX_FRAME_BYTES = 8 * 1024 * 1024;

let quota: ComputerQuota = () => false;
let beforeBoot: () => Promise<void> = async () => {};
let transport: typeof fetch = fetch;

export function setComputerQuotaCheck(check: ComputerQuota): void {
  quota = check;
}

/** Runs immediately before a start or wake, so the quota function sees the account's current turns. */
export function setComputerBootCheck(check: () => Promise<void>): void {
  beforeBoot = check;
}

export function setComputerTransport(next: typeof fetch): void {
  transport = next;
}

export function boatConfigured(_cfg?: AppConfig): boolean {
  return aliyunConfigured();
}

export function boatAccount(_cfg?: AppConfig): { token: string; api: string; included: boolean } | null {
  return null;
}

export function describeBoatAccount(cfg?: AppConfig): { configured: boolean; included?: true } {
  return { configured: boatConfigured(cfg) };
}

function machineOf(opened: ComputerView | null) {
  if (!opened) return null;
  return { id: opened.id, name: opened.name, state: opened.state, desktopAvailable: opened.joinUrl !== null };
}

function accountOf(ownerId: string): string {
  return computerOwnerForBot(ownerId);
}

const pendingBoots = new Map<string, Promise<ComputerView>>();

async function boot(ownerId: string): Promise<ComputerView> {
  await beforeBoot();
  const accountId = accountOf(ownerId);
  const allowed = quota(accountId);
  if (!allowed) return openComputer(accountId, { allowed, fetch: transport });
  const pending = pendingBoots.get(accountId);
  if (pending) return pending;
  const opening = openComputer(accountId, { allowed, fetch: transport });
  pendingBoots.set(accountId, opening);
  try {
    return await opening;
  } finally {
    pendingBoots.delete(accountId);
  }
}

export async function findBoat(_cfg: AppConfig, ownerId: string) {
  return machineOf(await findComputer(accountOf(ownerId), { fetch: transport }));
}

export async function provisionBoat(_cfg: AppConfig, ownerId: string, _name: string) {
  const opened = await boot(ownerId);
  return { boxId: opened.id, machineName: opened.name, reused: false, state: opened.state, joinUrl: opened.joinUrl };
}

export async function readyBoat(_cfg: AppConfig, ownerId: string, _budgetMs = 60_000) {
  return machineOf(await boot(ownerId));
}

export async function joinBoat(_cfg: AppConfig, ownerId: string) {
  const opened = await boot(ownerId);
  if (!opened.joinUrl) throw new Error("the cloud computer did not wake in time — try again");
  return { joinUrl: opened.joinUrl, state: opened.state };
}

export async function joinReadyBoat(_cfg: AppConfig, ownerId: string) {
  const opened = await findComputer(accountOf(ownerId), { fetch: transport });
  if (!opened) throw Object.assign(new Error("no computer yet — provision it first"), { status: 409 });
  if (boatTurnLifecycleAction(opened.state) !== "attach" || !opened.joinUrl) {
    throw Object.assign(new Error("the cloud computer is sleeping or starting — interrupt the bot before waking it"), { status: 409 });
  }
  return { joinUrl: opened.joinUrl, state: opened.state };
}

export async function sleepBoat(_cfg: AppConfig, ownerId: string) {
  const accountId = accountOf(ownerId);
  const machine = await findComputer(accountId, { fetch: transport });
  if (!machine) throw new Error("no computer for this bot");
  await sleepComputer(accountId, { fetch: transport });
  return { ok: true as const };
}

export async function execOnBoat(_cfg: AppConfig, ownerId: string, command: string) {
  if (command.length > MAX_REMOTE_COMMAND_LENGTH) {
    throw new RangeError(`command is too long (maximum ${MAX_REMOTE_COMMAND_LENGTH} characters)`);
  }
  const accountId = accountOf(ownerId);
  let machine = await findComputer(accountId, { fetch: transport });
  if (!machine || boatTurnLifecycleAction(machine.state) !== "attach") machine = await boot(ownerId);
  const result = await execOnComputer(accountId, isolatedRemoteCommand(command), { fetch: transport });
  return { exitCode: result.exitCode, stdout: result.stdout.slice(-4000), stderr: result.stderr.slice(-2000) };
}

async function runningInstance(ownerId: string, boxId?: string): Promise<ComputerView> {
  const accountId = accountOf(ownerId);
  if (!accountId) throw new Error("no computer for this bot yet");
  const machine = await findComputer(accountId, { fetch: transport });
  if (!machine || (boxId !== undefined && machine.id !== boxId)) throw new Error("no computer for this bot yet");
  if (boatTurnLifecycleAction(machine.state) !== "attach") throw new Error(`the cloud computer is ${machine.state}`);
  return machine;
}

export async function runCommand(
  _cfg: AppConfig,
  boxId: string,
  command: string,
  opts: { timeoutMs?: number; signal?: AbortSignal } = {},
) {
  opts.signal?.throwIfAborted();
  if (boxId.startsWith("bx_")) assertBoatNotDeleting(boxId);
  const machine = await runningInstance("", boxId);
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const result = await commandOnInstance(machine.id, command, { fetch: transport, signal, timeoutMs });
  opts.signal?.throwIfAborted();
  return {
    ok: result.exitCode === 0 && result.timedOut !== true,
    exitCode: result.exitCode,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    ...(result.timedOut ? { timedOut: true as const } : {}),
  };
}

export async function readFileBase64(cfg: AppConfig, boxId: string, path: string, signal?: AbortSignal): Promise<string | null> {
  const quoted = `'${path.replace(/'/g, `'\\''`)}'`;
  const result = await runCommand(cfg, boxId, `base64 -w 0 ${quoted}`, { signal, timeoutMs: 20_000 });
  if (!result.ok) return null;
  const data = result.stdout.replace(/\s/g, "");
  if (!data) return null;
  if (Buffer.byteLength(data, "base64") > MAX_FRAME_BYTES) throw new Error("the cloud computer's frame exceeds the 8 MB limit");
  return data;
}

export async function screenshotBoat(
  _cfg: AppConfig,
  ownerId: string,
  knownBoatId?: string,
  options?: { signal?: AbortSignal; nativeSize?: boolean },
) {
  options?.signal?.throwIfAborted();
  const machine = await runningInstance(ownerId, knownBoatId);
  const framePath = options?.nativeSize ? `${FRAME_PATH}.model.jpg` : FRAME_PATH;
  const shot = panelShotCommand({ framePath, nativeSize: options?.nativeSize === true });
  const result = await commandOnInstance(machine.id, `${shot} && base64 -w 0 "$f"`, { fetch: transport, signal: options?.signal });
  options?.signal?.throwIfAborted();
  if (!result.stdout.includes("captured")) {
    throw new Error(result.stderr.slice(0, 200) || "screen capture failed on the cloud computer");
  }
  const data = result.stdout.slice(result.stdout.lastIndexOf("captured") + "captured".length).replace(/\s/g, "");
  if (!data) throw new Error("could not read the frame back from the cloud computer");
  if (Buffer.byteLength(data, "base64") > MAX_FRAME_BYTES) throw new Error("the cloud computer's frame exceeds the 8 MB limit");
  return { png: data, format: "jpeg" as const };
}

export async function boatStatus(cfg: AppConfig, ownerId: string) {
  if (!boatConfigured(cfg)) return { configured: false, box: null };
  const machine = await findBoat(cfg, ownerId);
  return { configured: true, box: machine ? { boxId: machine.id, state: machine.state, desktopAvailable: machine.desktopAvailable } : null };
}

export async function listManagedBoats(
  cfg: AppConfig,
  owners: ManagedBoatOwner[],
  _options?: { adoptLegacy?: boolean },
): Promise<ManagedBoatInventory> {
  if (!boatConfigured(cfg)) return { configured: false, available: false, problem: null, instances: [] };
  const seen = new Map<string, ManagedBoatOwner>();
  for (const owner of owners) {
    const accountId = accountOf(owner.botId);
    if (!seen.has(accountId)) seen.set(accountId, owner);
  }
  try {
    const instances = [];
    for (const [accountId, owner] of seen) {
      const machine = await findComputer(accountId, { fetch: transport });
      if (!machine) continue;
      instances.push({
        boxId: machine.id,
        name: machine.name,
        state: machine.state,
        ownerBotId: accountId,
        ownerName: owner.name,
        orphaned: false,
        inUse: owner.inUse,
      });
    }
    return { configured: true, available: true, problem: null, instances };
  } catch (error) {
    return { configured: true, available: false, problem: error instanceof Error ? error.message : String(error), instances: [] };
  }
}

export async function sleepManagedBoat(
  cfg: AppConfig,
  owners: ManagedBoatOwner[],
  boxId: string,
  claim?: (instance: ManagedBoatInventoryInstance) => (() => void) | void,
) {
  if (boxId.startsWith("bx_")) assertBoatNotDeleting(boxId);
  const inventory = await listManagedBoats(cfg, owners);
  if (!inventory.available) throw new Error(inventory.problem ?? "cloud computer inventory is unavailable");
  const instance = inventory.instances.find((row) => row.boxId === boxId);
  if (!instance) throw Object.assign(new Error("no computer for this bot"), { status: 404 });
  if (instance.inUse) throw Object.assign(new Error("this cloud computer is in use — stop its bot's work first"), { status: 409 });
  if (!SLEEPING_BOAT_STATES.has(instance.state) && boatTurnLifecycleAction(instance.state) !== "attach") {
    throw Object.assign(new Error(`this cloud computer cannot sleep while it is ${instance.state}`), { status: 409 });
  }
  const release = claim?.(instance);
  try {
    if (!SLEEPING_BOAT_STATES.has(instance.state)) await sleepComputer(accountOf(instance.ownerBotId ?? ""), { fetch: transport });
    return { ok: true as const };
  } finally {
    release?.();
  }
}

export async function deleteManagedBoat(
  cfg: AppConfig,
  owners: ManagedBoatOwner[],
  boxId: string,
  confirmName: string,
  claim?: (instance: ManagedBoatInventoryInstance) => (() => void) | void,
): Promise<{ ok: true; pending?: true }> {
  const inventory = await listManagedBoats(cfg, owners);
  if (!inventory.available) throw new Error(inventory.problem ?? "cloud computer inventory is unavailable");
  const instance = inventory.instances.find((row) => row.boxId === boxId);
  if (!instance) return { ok: true as const };
  if (instance.inUse) throw Object.assign(new Error("this cloud computer is in use — stop its bot's work first"), { status: 409 });
  if (confirmName !== instance.name) {
    throw Object.assign(new Error("cloud computer confirmation no longer matches — refresh and try again"), { status: 409 });
  }
  const release = claim?.(instance);
  try {
    await deleteComputer(accountOf(instance.ownerBotId ?? ""), { fetch: transport, allowed: true });
    return { ok: true as const };
  } finally {
    release?.();
  }
}

export function accountInstanceName(accountId: string): string {
  return instanceNameFor(accountId);
}
