import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const FILE = "local-execution.json";

/** Windows reports Unix mode bits that are not the file's ACL. */
export function localExecutionRecordEnabled(stat, value, platform = process.platform) {
  if (!stat || typeof stat.isFile !== "function" || !stat.isFile() || stat.isSymbolicLink()) return false;
  if (platform !== "win32" && (stat.mode & 0o077) !== 0) return false;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return value.schemaVersion === 1 && value.enabled === true
    && Object.keys(value).every((key) => key === "schemaVersion" || key === "enabled");
}

export function readLocalExecutionOptIn(userData, fileSystem = { lstatSync, readFileSync }) {
  try {
    const file = join(userData, FILE);
    const stat = fileSystem.lstatSync(file);
    const value = JSON.parse(fileSystem.readFileSync(file, "utf8"));
    return localExecutionRecordEnabled(stat, value);
  } catch {
    return false;
  }
}

export function writeLocalExecutionOptIn(userData) {
  mkdirSync(userData, { recursive: true });
  try { chmodSync(userData, 0o700); } catch { /* Windows does not expose meaningful POSIX directory modes. */ }
  const file = join(userData, FILE);
  const temporary = join(userData, `.${FILE}.${process.pid}.${randomUUID()}.tmp`);
  const handle = openSync(temporary, "wx", 0o600);
  try {
    writeFileSync(handle, `${JSON.stringify({ schemaVersion: 1, enabled: true })}\n`);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  try {
    renameSync(temporary, file);
    try { chmodSync(file, 0o600); } catch { /* Windows does not expose meaningful POSIX file modes. */ }
  } catch (error) {
    try { unlinkSync(temporary); } catch { /* the failed temp is already gone */ }
    throw error;
  }
}
