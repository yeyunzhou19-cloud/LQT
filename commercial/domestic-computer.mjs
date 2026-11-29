/** One domestic cloud computer per account. Phase 1 is Linux with a browser.
 * The mock keeps that computer, its disk, and its login state in the maps it is given.
 * It does not call a cloud API. `wake` accepts `task` and `sidebar`. `sweep` sleeps an idle
 * computer. `tick` runs due routines on this computer; no desktop process is involved.
 * `deleteAccount` removes the disk and the login state. */

import { randomBytes, timingSafeEqual } from "node:crypto";
import { computerIdFor } from "./computer.mjs";

export const DOMESTIC_COMPUTER_IMAGE = { os: "linux", apps: ["browser"], region: "cn" };
export const DOMESTIC_COMPUTER_PAGE = "/computer";
const MAX_ROUTINES = 200;
const MAX_PROMPT = 20_000;
const MAX_RUNS = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

export function emptyComputerTables() {
  return {
    computers: new Map(),
    computerDisks: new Map(),
    computerLogins: new Map(),
    computerRoutines: new Map(),
    computerRuns: new Map(),
  };
}

function accountIdOf(value) {
  const accountId = String(value ?? "");
  return accountId && accountId.length <= 80 ? accountId : "";
}

function tablesOf(tables) {
  return {
    computers: tables?.computers,
    computerDisks: tables?.computerDisks,
    computerLogins: tables?.computerLogins,
    computerRoutines: tables?.computerRoutines,
    computerRuns: tables?.computerRuns,
  };
}

export function domesticComputerView(computer) {
  if (!computer) return null;
  return {
    id: computer.id,
    state: computer.state === "awake" ? "awake" : "asleep",
    os: DOMESTIC_COMPUTER_IMAGE.os,
    apps: [...DOMESTIC_COMPUTER_IMAGE.apps],
    region: DOMESTIC_COMPUTER_IMAGE.region,
  };
}

export function ensureDomesticComputer(tables, accountId, now) {
  const id = accountIdOf(accountId);
  const held = tablesOf(tables);
  if (!id || !held.computers || !held.computerDisks || !held.computerLogins) return null;
  let computer = held.computers.get(id);
  if (!computer) {
    computer = { id: computerIdFor(id), accountId: id };
    held.computers.set(id, computer);
  }
  computer.os = DOMESTIC_COMPUTER_IMAGE.os;
  computer.apps = [...DOMESTIC_COMPUTER_IMAGE.apps];
  computer.region = DOMESTIC_COMPUTER_IMAGE.region;
  if (computer.state !== "awake" && computer.state !== "asleep") computer.state = "asleep";
  if (typeof computer.lastActiveAt !== "number") computer.lastActiveAt = null;
  let disk = held.computerDisks.get(id);
  if (!disk) {
    disk = { id: `disk_${randomBytes(8).toString("hex")}`, accountId: id };
    held.computerDisks.set(id, disk);
  }
  let login = held.computerLogins.get(id);
  if (!login) {
    login = { id: `login_${randomBytes(8).toString("hex")}`, accountId: id, view: randomBytes(16).toString("base64url") };
    held.computerLogins.set(id, login);
  }
  computer.diskId = disk.id;
  computer.loginId = login.id;
  if (typeof now === "number" && computer.createdAt == null) computer.createdAt = now;
  return { computer, disk, login };
}

export function wakeDomesticComputer(tables, accountId, reason, now) {
  if (reason !== "task" && reason !== "sidebar") return null;
  const row = ensureDomesticComputer(tables, accountId, now);
  if (!row) return null;
  row.computer.state = "awake";
  row.computer.lastActiveAt = now;
  return row;
}

export function domesticFrame(login) {
  if (!login?.view) return null;
  return { path: DOMESTIC_COMPUTER_PAGE, token: login.view };
}

export function sweepDomesticComputers(tables, now, idleMs, isBusy = () => false) {
  const held = tablesOf(tables);
  if (!held.computers || !Number.isFinite(idleMs) || idleMs < 1000) return [];
  const slept = [];
  for (const computer of held.computers.values()) {
    if (computer.state !== "awake") continue;
    if (isBusy(computer.accountId)) continue;
    if (typeof computer.lastActiveAt === "number" && now - computer.lastActiveAt < idleMs) continue;
    computer.state = "asleep";
    slept.push(computer.accountId);
  }
  return slept;
}

function routineForComputer(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const id = typeof value.id === "string" ? value.id : "";
  const name = typeof value.name === "string" ? value.name.slice(0, 200) : "";
  const prompt = typeof value.prompt === "string" ? value.prompt.slice(0, MAX_PROMPT) : "";
  const botId = typeof value.botId === "string" ? value.botId : "";
  if (!id || !name || !prompt || !botId) return null;
  if (!value.schedule || typeof value.schedule !== "object" || Array.isArray(value.schedule)) return null;
  return {
    id,
    name,
    prompt,
    botId,
    enabled: value.enabled !== false,
    schedule: value.schedule,
    nextRunAt: typeof value.nextRunAt === "number" ? value.nextRunAt : null,
    runOn: "cloud",
  };
}

function advanceRoutine(routine, now) {
  const schedule = routine.schedule;
  if (schedule?.type === "interval" && Number.isInteger(schedule.everyMinutes) && schedule.everyMinutes > 0) {
    routine.nextRunAt = now + schedule.everyMinutes * 60_000;
    return;
  }
  if (schedule?.type === "daily") {
    routine.nextRunAt = now + DAY_MS;
    return;
  }
  routine.enabled = false;
  routine.nextRunAt = null;
}

export function putDomesticRoutines(tables, accountId, list, now) {
  const id = accountIdOf(accountId);
  const held = tablesOf(tables);
  if (!id || !held.computerRoutines || !Array.isArray(list) || list.length > MAX_ROUTINES) return { ok: false };
  const routines = [];
  for (const item of list) {
    const row = routineForComputer(item);
    if (!row) return { ok: false };
    routines.push(row);
  }
  const ensured = ensureDomesticComputer(tables, id, now);
  if (!ensured) return { ok: false };
  held.computerRoutines.set(id, { accountId: id, routines, at: now });
  return { ok: true, count: routines.length, computerId: ensured.computer.id };
}

export function domesticRoutines(tables, accountId) {
  const id = accountIdOf(accountId);
  return tablesOf(tables).computerRoutines?.get(id)?.routines ?? [];
}

function rememberRun(tables, accountId, run) {
  const held = tablesOf(tables);
  if (!held.computerRuns) return;
  const row = held.computerRuns.get(accountId) ?? { accountId, runs: [] };
  row.runs.push(run);
  if (row.runs.length > MAX_RUNS) row.runs.splice(0, row.runs.length - MAX_RUNS);
  held.computerRuns.set(accountId, row);
}

function routineDue(routine, now) {
  return routine.enabled !== false && typeof routine.nextRunAt === "number" && routine.nextRunAt <= now;
}

function sameToken(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

/** Due routines, without waking the computer or moving the schedule. */
export function dueDomesticRoutines(tables, now) {
  const held = tablesOf(tables);
  if (!held.computerRoutines) return [];
  const due = [];
  for (const [accountId, row] of held.computerRoutines) {
    for (const routine of row.routines ?? []) {
      if (!routineDue(routine, now)) continue;
      due.push({ accountId, id: routine.id, prompt: routine.prompt });
    }
  }
  return due;
}

/** Wakes the computer, records the run, and moves the schedule. A routine that is no longer due is left alone. */
export function commitDomesticRoutine(tables, accountId, routineId, now) {
  const held = tablesOf(tables);
  const routine = held.computerRoutines?.get(accountId)?.routines?.find((item) => item.id === routineId);
  if (!routine || !routineDue(routine, now)) return null;
  const woken = wakeDomesticComputer(tables, accountId, "task", now);
  if (!woken) return null;
  const run = { routineId: routine.id, at: now, computerId: woken.computer.id };
  rememberRun(tables, accountId, run);
  advanceRoutine(routine, now);
  return { accountId, ...run };
}

/** Runs due routines on each account's computer. The caller is this process, not a desktop. */
export function tickDomesticComputers(tables, now) {
  const ran = [];
  for (const item of dueDomesticRoutines(tables, now)) {
    const committed = commitDomesticRoutine(tables, item.accountId, item.id, now);
    if (committed) ran.push(committed);
  }
  return ran;
}

export function domesticRuns(tables, accountId) {
  const id = accountIdOf(accountId);
  const runs = tablesOf(tables).computerRuns?.get(id)?.runs ?? [];
  return runs.map(({ routineId, at, computerId }) => ({ routineId, at, computerId }));
}

export function deleteDomesticComputer(tables, accountId) {
  const id = accountIdOf(accountId);
  const held = tablesOf(tables);
  return {
    computer: Boolean(id && held.computers?.delete(id)),
    disk: Boolean(id && held.computerDisks?.delete(id)),
    login: Boolean(id && held.computerLogins?.delete(id)),
    routines: Boolean(id && held.computerRoutines?.delete(id)),
    runs: Boolean(id && held.computerRuns?.delete(id)),
  };
}

export const DOMESTIC_COMPUTER_REFUSAL = "打不开这台云电脑。请从账号里重新打开。";

export function domesticComputerText(view) {
  if (!view) return "";
  const state = view.state === "awake" ? "醒着" : view.state === "asleep" ? "休眠" : "";
  if (!state || view.os !== "linux" || !Array.isArray(view.apps) || !view.apps.includes("browser")) return "";
  return `这是这个账号的云电脑。状态：${state}。系统是 Linux，带浏览器。同一账号的桌面看到的是这一台。空闲时休眠，有任务或打开侧栏时唤醒。`;
}

export function domesticComputerByToken(tables, token) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(token)) return null;
  const held = tablesOf(tables);
  if (!held.computerLogins) return null;
  for (const [accountId, login] of held.computerLogins) {
    if (!sameToken(login?.view, token)) continue;
    return domesticComputerView(held.computers?.get(accountId));
  }
  return null;
}

export function domesticComputerPage() {
  const refusal = JSON.stringify(DOMESTIC_COMPUTER_REFUSAL);
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>云电脑</title><body style="font:16px/1.5 sans-serif;margin:24px"><p id="status">${DOMESTIC_COMPUTER_REFUSAL}</p><script>
const status = document.getElementById("status");
const token = location.hash.startsWith("#") ? location.hash.slice(1) : "";
if (!token) status.textContent = ${refusal};
else fetch("/api/cloud/computer/frame", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) })
  .then(function (response) { return response.json(); })
  .then(function (body) { status.textContent = body && body.ok === true && typeof body.text === "string" ? body.text : ${refusal}; })
  .catch(function () { status.textContent = ${refusal}; });
</script></body></html>`;
}

/** The provider interface. `tables` are the caller's maps, so a snapshot and account deletion see the same records. */
export function createMockComputerProvider(tables = emptyComputerTables(), { idleMs = 10 * 60 * 1000 } = {}) {
  return {
    tables,
    image: DOMESTIC_COMPUTER_IMAGE,
    ensure(accountId, now) { return ensureDomesticComputer(tables, accountId, now); },
    view(accountId) { return domesticComputerView(tables.computers.get(accountIdOf(accountId))); },
    wake(accountId, reason, now) { return wakeDomesticComputer(tables, accountId, reason, now); },
    frame(accountId) { return domesticFrame(tables.computerLogins.get(accountIdOf(accountId))); },
    sweep(now, isBusy, idleOverride = idleMs) { return sweepDomesticComputers(tables, now, idleOverride, isBusy); },
    putRoutines(accountId, list, now) { return putDomesticRoutines(tables, accountId, list, now); },
    routines(accountId) { return domesticRoutines(tables, accountId); },
    tick(now) { return tickDomesticComputers(tables, now); },
    runs(accountId) { return domesticRuns(tables, accountId); },
    deleteAccount(accountId) { return deleteDomesticComputer(tables, accountId); },
    page() { return domesticComputerPage(); },
  };
}
