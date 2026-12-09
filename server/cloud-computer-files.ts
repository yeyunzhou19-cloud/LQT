// A copy reads or writes only inside the bot's working folder, judged after every existing link is followed, and never
// under its secret folder. The bytes move through the account computer's command channel, in parts, and a failed copy
// leaves the previous file in place.
import { randomBytes } from "node:crypto";
import { constants, lstatSync, mkdirSync, realpathSync, renameSync, rmSync, statfsSync } from "node:fs";
import { open } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, posix, relative, win32 } from "node:path";
import { runCommand } from "./aliyun-computer.ts";
import { getBoatDeletion } from "./boat-delete-journal.ts";
import type { AppConfig } from "./config.ts";
import { inSecretFolder, SECRET_FILE_REFUSAL } from "./secret-folder.ts";
import { isInside, resolveThroughLinks } from "./sentinel/paths.ts";

const MiB = 1024 * 1024;
const COPY_MAX_BYTES = 2 * 1024 * MiB;
/** Left free on the folder's disk, so a download never fills it. */
const DISK_RESERVE_BYTES = 256 * MiB;
/** Raw bytes per command, so the encoded command stays within the provider's command size. */
const CHUNK_BYTES = 2 * 1024;
const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;

export type CopyOutcome = { path: string; bytes: number } | { error: string };
export interface CopyOptions {
  /** Bytes free on the disk that holds `dir`. */
  freeBytes?(dir: string): number;
}

const sized = (bytes: number) => bytes >= 1024 * MiB ? `${(bytes / 1024 / MiB).toFixed(1)} GiB` : `${(bytes / MiB).toFixed(1)} MiB`;
const diskFree = (dir: string) => { const disk = statfsSync(dir); return Number(disk.bavail) * Number(disk.bsize); };
const tooBig = (path: string, bytes: number) =>
  `${path} is ${sized(bytes)}; a copy moves at most 2 GiB. Make it smaller on the cloud computer first (filter, compress or split it), then copy the parts.`;
const noSpace = (path: string, bytes: number, free: number) =>
  `Not enough space for ${path}: it needs ${sized(bytes)} with ${sized(DISK_RESERVE_BYTES)} kept free, and the working folder's disk has ${sized(free)} free.`;
const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
const interrupted = "The download from the cloud computer was interrupted; nothing was saved. Try again.";
const uploadInterrupted = (name: string) => `The upload of ${name} was interrupted; the cloud computer still has its old file, if any. Try again.`;

type Placed = { root: string; file: string } | { error: string };

function placeInFolder(folder: string, wanted: string): Placed {
  if (isAbsolute(wanted) || win32.isAbsolute(wanted) || wanted.split(/[\\/]/).includes("..")) {
    return { error: `${wanted} must be a path relative to your working folder, without "..".` };
  }
  let root: string;
  try { root = realpathSync(folder); } catch { return { error: "Your working folder is not available right now." }; }
  const file = resolveThroughLinks(join(root, wanted));
  if (file === root) return { error: "Name a file inside your working folder, not the folder itself." };
  if (!isInside(file, root)) return { error: `${wanted} leads outside your working folder.` };
  if (inSecretFolder(file)) return { error: SECRET_FILE_REFUSAL };
  return { root, file };
}

/** Checked again once the bytes are here: a link made in the folder meanwhile would lead the file out. */
function land(placed: { root: string; file: string }, wanted: string): { parent: string; target: string } | { error: string } {
  let parent: string;
  try {
    mkdirSync(dirname(placed.file), { recursive: true });
    parent = realpathSync(dirname(placed.file));
  } catch {
    return { error: `${wanted} cannot be made in your working folder.` };
  }
  if (!isInside(parent, placed.root)) return { error: `${wanted} leads outside your working folder.` };
  const target = join(parent, basename(placed.file));
  if (lstatSync(target, { throwIfNoEntry: false })?.isDirectory()) return { error: `${wanted} is a folder in your working folder; name a file instead.` };
  return { parent, target };
}

function remoteFile(path: string): string | { error: string } {
  if ((!path.startsWith("/tmp/") && !path.startsWith("/home/user/")) || path.includes("\0") || /[\r\n]/.test(path) || path.split("/").includes("..")) {
    return { error: `${path} is not on the cloud computer.` };
  }
  return path;
}

function assertNotDeleting(boxId: string): void {
  if (!boxId.startsWith("bx_")) return;
  if (getBoatDeletion(boxId)) {
    throw Object.assign(new Error("this cloud computer is being deleted — wait for it to finish, or retry Delete if it needs attention"), { status: 409 });
  }
}

async function command(cfg: AppConfig, boxId: string, script: string, signal: AbortSignal) {
  return runCommand(cfg, boxId, script, { signal, timeoutMs: 120_000 });
}

/** Streams the file to a temporary name beside its place and renames it there, so a failed copy never leaves half a file. */
export async function copyFromComputer(
  cfg: AppConfig,
  boxId: string,
  folder: string,
  args: { path: string; to?: string },
  signal: AbortSignal,
  options: CopyOptions = {},
): Promise<CopyOutcome> {
  const wanted = args.to ?? posix.basename(args.path);
  if (!wanted) return { error: "Name the file to copy, or say where it goes with to." };
  const placed = placeInFolder(folder, wanted);
  if ("error" in placed) return placed;
  const remote = remoteFile(args.path);
  if (typeof remote !== "string") return remote;
  assertNotDeleting(boxId);
  let size: number;
  try {
    const listed = await command(cfg, boxId, `stat -c %s ${quote(remote)}`, signal);
    signal.throwIfAborted();
    size = Number(listed.stdout.trim());
    if (!listed.ok || !Number.isSafeInteger(size) || size < 0) return { error: `${args.path} is not on the cloud computer.` };
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  }
  if (size > COPY_MAX_BYTES) return { error: tooBig(args.path, size) };
  const free = (options.freeBytes ?? diskFree)(placed.root);
  if (size + DISK_RESERVE_BYTES > free) return { error: noSpace(args.path, size, free) };
  const temporary = join(placed.root, `.${randomBytes(8).toString("hex")}.part`);
  let handle;
  let written = false;
  try {
    handle = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollow);
    let got = 0;
    while (got < size) {
      const count = Math.min(CHUNK_BYTES, size - got);
      const part = await command(cfg, boxId, `tail -c +${got + 1} ${quote(remote)} | head -c ${count} | base64 -w 0`, signal);
      signal.throwIfAborted();
      if (!part.ok) return { error: interrupted };
      const chunk = Buffer.from(part.stdout.replace(/\s/g, ""), "base64");
      if (chunk.length === 0) return { error: interrupted };
      got += chunk.length;
      if (got > size) return { error: interrupted };
      try {
        await handle.write(chunk);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOSPC") return { error: noSpace(args.path, got, free) };
        throw error;
      }
    }
    await handle.close();
    signal.throwIfAborted();
    const landed = land(placed, wanted);
    if ("error" in landed) return landed;
    renameSync(temporary, landed.target);
    written = true;
    return { path: relative(placed.root, landed.target), bytes: size };
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof Error) || "code" in error) throw error;
    return { error: interrupted };
  } finally {
    await handle?.close().catch(() => {});
    if (!written) rmSync(temporary, { force: true });
  }
}

/** Sends the file in parts and replaces the computer's file only after the last part lands. */
export async function copyToComputer(
  cfg: AppConfig,
  boxId: string,
  folder: string,
  args: { from: string; path: string },
  signal: AbortSignal,
): Promise<CopyOutcome> {
  const placed = placeInFolder(folder, args.from);
  if ("error" in placed) return placed;
  const remote = remoteFile(args.path);
  if (typeof remote !== "string") return remote;
  let handle;
  try {
    handle = await open(placed.file, constants.O_RDONLY | noFollow);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { error: `${args.from} is not in your working folder.` };
    if (code === "ELOOP") return { error: `${args.from} leads outside your working folder.` };
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return { error: `${args.from} is not a file.` };
    if (info.size > COPY_MAX_BYTES) return { error: tooBig(args.from, info.size) };
    assertNotDeleting(boxId);
    const tmp = `/tmp/lqt-up-${randomBytes(8).toString("hex")}`;
    const send = async (script: string) => {
      try {
        return await command(cfg, boxId, script, signal);
      } catch (error) {
        signal.throwIfAborted();
        throw error;
      }
    };
    let offset = 0;
    if (info.size === 0) {
      const result = await send(`mkdir -p ${quote(posix.dirname(remote))}\n: > ${quote(tmp)}\nmv ${quote(tmp)} ${quote(remote)}\necho WROTE`);
      if (!result.ok || !result.stdout.includes("WROTE")) return { error: uploadInterrupted(args.from) };
      return { path: remote, bytes: 0 };
    }
    while (offset < info.size) {
      const count = Math.min(CHUNK_BYTES, info.size - offset);
      const buf = Buffer.alloc(count);
      await handle.read(buf, 0, count, offset);
      const last = offset + count >= info.size;
      const script = [
        offset === 0 ? `mkdir -p ${quote(posix.dirname(remote))}\n: > ${quote(tmp)}` : "",
        `printf %s ${quote(buf.toString("base64"))} | base64 -d >> ${quote(tmp)}`,
        last ? `mv ${quote(tmp)} ${quote(remote)}\necho WROTE` : "",
      ].filter(Boolean).join("\n");
      const result = await send(script);
      signal.throwIfAborted();
      if (!result.ok || (last && !result.stdout.includes("WROTE"))) {
        await send(`rm -f ${quote(tmp)}`).catch(() => null);
        return { error: uploadInterrupted(args.from) };
      }
      offset += count;
    }
    return { path: remote, bytes: info.size };
  } finally {
    await handle.close().catch(() => {});
  }
}
