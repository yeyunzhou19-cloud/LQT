// A background command is started on the account computer and remembered here until it exits or the awake window ends.
// Its process id names the computer that started it, so a read through another computer is refused.
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isolatedRemoteCommand, runCommand } from "./aliyun-computer.ts";
import { getBoatDeletion } from "./boat-delete-journal.ts";
import type { CloudComputerResult } from "./cloud-computer-tools.ts";
import type { AppConfig } from "./config.ts";

const PROCESS_ID = /^bg-([1-9][0-9]{0,15})-([0-9a-f]{8})$/;
export const PROCESS_ID_PATTERN = PROCESS_ID.source;
export const STATUS_WAIT_MAX_SECONDS = 60;
export const STDOUT_TAIL_CHARS = 4_000;
export const STDERR_TAIL_CHARS = 2_000;
const POLL_MS = 2_000;
const MAX_LAST_READ_WINDOW_MS = 1_000;
/** Bounds what a forgotten background server can cost while a computer is on. */
export const BACKGROUND_KEEPS_AWAKE_MS = 2 * 60 * 60_000;
const MAX_TRACKED_PER_COMPUTER = 20;
const AWAKE_CHECK_MS = 20_000;
const MAX_UTF8_BYTES_PER_UTF16_UNIT = 3;
const TAIL_BYTES = MAX_UTF8_BYTES_PER_UTF16_UNIT * STDOUT_TAIL_CHARS;

const CHECK_BEFORE_RERUN = "Check before starting it again, for example with exec `pgrep -af '<part of the command>'` or by looking at the files it writes";
export const EXEC_LATE = "The command did not finish within this call's time limit. It may still be running on the cloud computer, so do not run it "
  + `again blindly: a second copy can collide with the first, for example by reading its half-written files. ${CHECK_BEFORE_RERUN}. `
  + "Start a command that may run long (downloads, installs, builds, data jobs) with background: true, then follow it with exec_status.";
const START_LATE = `The cloud computer did not confirm the start in time. The command may have started. ${CHECK_BEFORE_RERUN}.`;
const STATUS_LATE = "The cloud computer did not answer in time. Nothing was changed; call exec_status again.";
const OTHER_COMPUTER = "That process_id is not from this cloud computer. Use the process_id that exec with background: true returned on this computer.";
const UNKNOWN_PROCESS = "This cloud computer has no background command with that process_id; it may have restarted since. "
  + "Look at the files the command writes to see how far it got.";
const LOST = "The cloud computer restarted or lost track of this command, so its exit code may be unknown. Look at the files it writes to see how far it got.";
const CUT = "Only the end of the output is shown. Write long output to a file and read the part you need with exec.";
const STALE = "No newer status was confirmed before the wait ended. This is the last observed status; it may have changed. Call exec_status again.";
const UNREADABLE = "The cloud computer gave an unreadable answer about this command. Call exec_status again.";

type StatusClock = {
  now: () => number;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  timeout: (ms: number) => AbortSignal;
};
const statusClock: StatusClock = {
  now: Date.now,
  sleep: (ms, signal) => delay(ms, undefined, { signal }),
  timeout: ms => AbortSignal.timeout(ms),
};

const text = (value: string, isError = false): CloudComputerResult => ({ ...(isError ? { isError } : {}), content: [{ type: "text", text: value }] });
const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

const computerTag = (boxId: string) => createHash("sha256").update(boxId).digest("hex").slice(0, 8);
export const processIdOn = (boxId: string, processId: number) => `bg-${processId}-${computerTag(boxId)}`;

function processIdFrom(boxId: string, value: string): number | null {
  const match = PROCESS_ID.exec(value);
  const processId = Number(match?.[1]);
  return match && match[2] === computerTag(boxId) && Number.isSafeInteger(processId) ? processId : null;
}

function assertNotDeleting(boxId: string): void {
  if (!boxId.startsWith("bx_")) return;
  if (getBoatDeletion(boxId)) {
    throw Object.assign(new Error("this cloud computer is being deleted — wait for it to finish, or retry Delete if it needs attention"), { status: 409 });
  }
}

function tail(value: unknown, chars: number): { text: string; cut: boolean } {
  const whole = typeof value === "string" ? value : "";
  if (whole.length <= chars) return { text: whole, cut: false };
  const kept = whole.slice(-chars);
  const first = kept.charCodeAt(0);
  return { text: first >= 0xdc00 && first <= 0xdfff ? kept.slice(1) : kept, cut: true };
}

function ranInForeground(body: { exitCode: number | null; stdout: string; stderr: string }): CloudComputerResult {
  const stdout = tail(body.stdout, STDOUT_TAIL_CHARS), stderr = tail(body.stderr, STDERR_TAIL_CHARS);
  return text(JSON.stringify({
    status: "finished", exitCode: body.exitCode, stdout: stdout.text, stderr: stderr.text,
    ...(stdout.cut || stderr.cut ? { outputCut: CUT } : {}), note: "The cloud computer ran this command to the end instead of in the background.",
  }), body.exitCode !== 0);
}

const started = new Map<string, Map<number, number>>();
let nextProcessId = 1;

function track(boxId: string, processId: number): void {
  const mine = started.get(boxId) ?? new Map<number, number>();
  mine.set(processId, Date.now());
  while (mine.size > MAX_TRACKED_PER_COMPUTER) mine.delete(mine.keys().next().value!);
  started.set(boxId, mine);
}

function untrack(boxId: string, processId: number): void {
  const mine = started.get(boxId);
  mine?.delete(processId);
  if (mine?.size === 0) started.delete(boxId);
}

type Probe = { running: boolean; status: string; exitCode: number | null; stdout: string; stderr: string; missing?: boolean };

function statusScript(id: number, tailBytes: number): string {
  return [
    `id=${id}`,
    `if [ ! -f /tmp/lqt-bg/$id.pid ]; then echo MISSING; exit 0; fi`,
    `pid=$(cat /tmp/lqt-bg/$id.pid)`,
    `if kill -0 "$pid" 2>/dev/null; then echo RUNNING; else`,
    `if [ -f /tmp/lqt-bg/$id.exit ]; then echo EXIT:$(cat /tmp/lqt-bg/$id.exit); else echo LOST; fi`,
    "fi",
    "echo ---STDOUT---",
    `tail -c ${tailBytes} /tmp/lqt-bg/$id.out 2>/dev/null || true`,
    "echo ---STDERR---",
    `tail -c ${tailBytes} /tmp/lqt-bg/$id.err 2>/dev/null || true`,
  ].join("\n");
}

function parseProbe(stdout: string): Probe | null {
  const text = stdout.replace(/\r\n/g, "\n");
  if (text.startsWith("MISSING")) return { running: false, status: "missing", exitCode: null, stdout: "", stderr: "", missing: true };
  const outAt = text.indexOf("\n---STDOUT---\n");
  const errAt = text.indexOf("\n---STDERR---\n");
  if (outAt < 0 || errAt < outAt) return null;
  const head = text.slice(0, outAt);
  const out = text.slice(outAt + "\n---STDOUT---\n".length, errAt);
  const err = text.slice(errAt + "\n---STDERR---\n".length);
  if (head.startsWith("RUNNING")) return { running: true, status: "running", exitCode: null, stdout: out, stderr: err };
  if (head.startsWith("LOST")) return { running: false, status: "lost", exitCode: null, stdout: out, stderr: err };
  const code = /^EXIT:(-?\d+)/.exec(head);
  if (!code) return null;
  return { running: false, status: "exited", exitCode: Number(code[1]), stdout: out, stderr: err };
}

function startScript(id: number, command: string): string {
  const inner = `${isolatedRemoteCommand(command)}; echo $? > /tmp/lqt-bg/${id}.exit`;
  return [
    "mkdir -p /tmp/lqt-bg",
    `id=${id}`,
    "rm -f /tmp/lqt-bg/$id.out /tmp/lqt-bg/$id.err /tmp/lqt-bg/$id.exit /tmp/lqt-bg/$id.pid",
    `nohup bash -c ${quote(inner)} > /tmp/lqt-bg/$id.out 2> /tmp/lqt-bg/$id.err &`,
    "echo $! > /tmp/lqt-bg/$id.pid",
    "echo STARTED $id",
  ].join("\n");
}

async function mayStillRun(cfg: AppConfig, boxId: string, processId: number): Promise<boolean> {
  try {
    const result = await runCommand(cfg, boxId, statusScript(processId, 1), { timeoutMs: AWAKE_CHECK_MS });
    const probe = parseProbe(result.stdout);
    if (!probe || probe.missing) return false;
    return probe.running;
  } catch {
    return true;
  }
}

export async function backgroundCommandRunning(cfg: AppConfig, boxId: string): Promise<boolean> {
  for (const [processId, at] of started.get(boxId) ?? []) {
    if (Date.now() - at < BACKGROUND_KEEPS_AWAKE_MS && await mayStillRun(cfg, boxId, processId)) return true;
    untrack(boxId, processId);
  }
  return false;
}

export async function startInBackground(cfg: AppConfig, boxId: string, command: string, signal: AbortSignal): Promise<CloudComputerResult> {
  assertNotDeleting(boxId);
  const id = nextProcessId++;
  let result;
  try {
    result = await runCommand(cfg, boxId, startScript(id, command), { signal, timeoutMs: 60_000 });
  } catch (error) {
    signal.throwIfAborted();
    const status = (error as { status?: number }).status ?? 503;
    if (status >= 500) return text(`The cloud computer did not confirm the start. The command may have started. ${CHECK_BEFORE_RERUN}.`, true);
    return text(`The cloud computer did not start the command. ${CHECK_BEFORE_RERUN}.`, true);
  }
  signal.throwIfAborted();
  if (result.stdout.includes(`STARTED ${id}`)) {
    track(boxId, id);
    return text(JSON.stringify({
      processId: processIdOn(boxId, id), status: "running",
      next: "It keeps running after this call, but its completion will not automatically resume this turn or notify a delegator. If its result is needed for this task, use exec_status with wait_seconds in this turn until it finishes, then check its exit code and output. If you cannot finish checking in this turn, report it as unfinished with the process_id; do not start another copy blindly.",
    }));
  }
  if (result.stdout.length > 0) return ranInForeground({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr });
  return text(`The cloud computer did not say which process it started. The command may have started. ${CHECK_BEFORE_RERUN}.`, true);
}

function describeStatus(processId: string, body: Probe, observedAt?: number): CloudComputerResult {
  const stdout = tail(body.stdout, STDOUT_TAIL_CHARS), stderr = tail(body.stderr, STDERR_TAIL_CHARS);
  const status = body.running ? "running" : body.status === "lost" ? "lost" : "finished";
  return text(JSON.stringify({
    processId, status, exitCode: body.running ? null : (Number.isInteger(body.exitCode) ? body.exitCode : null),
    stdout: stdout.text, stderr: stderr.text,
    ...(stdout.cut || stderr.cut ? { outputCut: CUT } : {}),
    ...(status === "lost" ? { note: LOST } : {}),
    ...(observedAt === undefined ? {} : { observedAt: new Date(observedAt).toISOString(), note: STALE }),
  }));
}

function statusError(message: string, processId: string, last?: { body: Probe; observedAt: number }): CloudComputerResult {
  if (!last) return text(message, true);
  const stdout = tail(last.body.stdout, STDOUT_TAIL_CHARS), stderr = tail(last.body.stderr, STDERR_TAIL_CHARS);
  return text(JSON.stringify({
    error: message,
    lastObserved: {
      processId, status: "running", observedAt: new Date(last.observedAt).toISOString(), stdout: stdout.text, stderr: stderr.text,
      ...(stdout.cut || stderr.cut ? { outputCut: CUT } : {}),
      note: "This status and output were last observed at this time and may have changed.",
    },
  }), true);
}

async function readProbe(cfg: AppConfig, boxId: string, processId: number, signal: AbortSignal): Promise<Probe> {
  const result = await runCommand(cfg, boxId, statusScript(processId, TAIL_BYTES), { signal, timeoutMs: 60_000 });
  const probe = parseProbe(result.stdout);
  if (!probe) throw Object.assign(new Error(UNREADABLE), { unreadable: true });
  return probe;
}

export async function backgroundStatus(
  cfg: AppConfig,
  boxId: string,
  args: { process_id: string; wait_seconds?: number },
  signal: AbortSignal,
  clock: StatusClock = statusClock,
): Promise<CloudComputerResult> {
  const processId = processIdFrom(boxId, args.process_id);
  if (processId === null) return text(OTHER_COMPUTER, true);
  const waitMs = Math.min(args.wait_seconds ?? 0, STATUS_WAIT_MAX_SECONDS) * 1_000;
  const until = clock.now() + waitMs;
  const lastReadWindow = Math.min(MAX_LAST_READ_WINDOW_MS, waitMs / 2);
  let last: { body: Probe; observedAt: number } | undefined;
  let finalRead = false;
  for (;;) {
    signal.throwIfAborted();
    assertNotDeleting(boxId);
    if (last && clock.now() >= until) return describeStatus(args.process_id, last.body, last.observedAt);
    const deadline = waitMs && last ? clock.timeout(Math.max(1, until - clock.now())) : null;
    const readSignal = deadline ? AbortSignal.any([signal, deadline]) : signal;
    let probe: Probe;
    try {
      probe = await readProbe(cfg, boxId, processId, readSignal);
      readSignal.throwIfAborted();
    } catch (error) {
      signal.throwIfAborted();
      if (deadline?.aborted) return last ? describeStatus(args.process_id, last.body, last.observedAt) : text(STATUS_LATE, true);
      const status = (error as { status?: number }).status;
      if (status === 409) throw error;
      if ((error as { unreadable?: boolean }).unreadable) return statusError(UNREADABLE, args.process_id, last);
      if (status === 404) return statusError(UNKNOWN_PROCESS, args.process_id, last);
      if (status) return statusError(UNREADABLE, args.process_id, last);
      throw error;
    }
    if (probe.missing) return statusError(UNKNOWN_PROCESS, args.process_id, last);
    if (!probe.running) untrack(boxId, processId);
    const observedAt = clock.now();
    last = { body: probe, observedAt };
    const remaining = until - observedAt;
    if (!probe.running || remaining <= 0 || finalRead) return describeStatus(args.process_id, probe);
    const inLastWindow = remaining <= lastReadWindow;
    finalRead = inLastWindow;
    await clock.sleep(inLastWindow ? Math.max(1, Math.floor(remaining / 2)) : Math.min(POLL_MS, remaining - lastReadWindow), signal);
    signal.throwIfAborted();
    if (clock.now() >= until) return describeStatus(args.process_id, probe, observedAt);
  }
}

export function commandLateText(name: unknown, args: unknown): string | undefined {
  if (name === "exec_status") return STATUS_LATE;
  if (name !== "exec") return undefined;
  return (args as { background?: unknown }).background === true ? START_LATE : EXEC_LATE;
}
