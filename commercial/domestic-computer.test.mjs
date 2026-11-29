import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMockComputerProvider, domesticComputerPage, domesticComputerText, DOMESTIC_COMPUTER_IMAGE } from "./domestic-computer.mjs";

const IDLE = 10 * 60 * 1000;

function provider() {
  return createMockComputerProvider(undefined, { idleMs: IDLE });
}

test("one account has one computer and two clients see it", () => {
  const computers = provider();
  const first = computers.ensure("acct-a", 1_000);
  const second = computers.ensure("acct-a", 2_000);
  const other = computers.ensure("acct-b", 2_000);
  assert.equal(first.computer.id, second.computer.id);
  assert.equal(first.disk.id, second.disk.id);
  assert.equal(first.login.id, second.login.id);
  assert.notEqual(other.computer.id, first.computer.id);
  assert.equal(computers.tables.computers.size, 2);
  assert.deepEqual(computers.view("acct-a"), computers.view("acct-a"));
  assert.equal(computers.view("acct-a").id, first.computer.id);
  assert.equal(computers.view("acct-a").state, "asleep");
  assert.deepEqual(computers.image, DOMESTIC_COMPUTER_IMAGE);
  assert.deepEqual(computers.view("acct-a").apps, ["browser"]);
  assert.equal(computers.view("acct-a").os, "linux");
  assert.equal(computers.view("acct-a").region, "cn");
});

test("the computer sleeps when idle and wakes for a task or the sidebar", () => {
  const computers = provider();
  assert.equal(computers.wake("acct-a", "poll", 1_000), null);
  assert.equal(computers.view("acct-a"), null);
  const sidebar = computers.wake("acct-a", "sidebar", 1_000);
  assert.equal(sidebar.computer.state, "awake");
  assert.equal(computers.sweep(1_000 + IDLE - 1).length, 0);
  assert.equal(computers.view("acct-a").state, "awake");
  assert.deepEqual(computers.sweep(1_000 + IDLE), ["acct-a"]);
  assert.equal(computers.view("acct-a").state, "asleep");
  computers.wake("acct-a", "task", 20_000);
  assert.equal(computers.view("acct-a").state, "awake");
  assert.deepEqual(computers.sweep(20_000 + IDLE, () => true), []);
  assert.equal(computers.view("acct-a").state, "awake");
  assert.deepEqual(computers.sweep(20_000 + IDLE, () => false), ["acct-a"]);
  assert.equal(computers.frame("acct-a").path, "/computer");
  assert.match(computers.frame("acct-a").token, /^[A-Za-z0-9_-]{16,}$/);
});

test("routines run on the computer without a desktop process", () => {
  const computers = provider();
  const now = 50_000;
  const stored = computers.putRoutines("acct-a", [
    { id: "once", name: "早报", prompt: "看一眼收件箱", botId: "bot", schedule: { type: "once", at: now - 1 }, nextRunAt: now - 1, conversation: "不要留下" },
    { id: "again", name: "重复", prompt: "再看一眼", botId: "bot", schedule: { type: "interval", everyMinutes: 1 }, nextRunAt: now - 1 },
    { id: "later", name: "以后", prompt: "还没到", botId: "bot", schedule: { type: "once", at: now + 120_000 }, nextRunAt: now + 120_000 },
  ], now);
  assert.equal(stored.ok, true);
  assert.equal(stored.count, 3);
  assert.equal(JSON.stringify(computers.routines("acct-a")).includes("不要留下"), false);
  assert.equal(computers.view("acct-a").state, "asleep");
  const ran = computers.tick(now);
  assert.deepEqual(ran.map((row) => row.routineId), ["once", "again"]);
  assert.equal(ran[0].computerId, stored.computerId);
  assert.equal(computers.view("acct-a").state, "awake");
  assert.equal(computers.routines("acct-a").find((row) => row.id === "once").enabled, false);
  const second = computers.tick(now + 60_000);
  assert.deepEqual(second.map((row) => row.routineId), ["again"]);
  assert.equal(second[0].computerId, stored.computerId);
  assert.equal(computers.runs("acct-a").some((row) => row.routineId === "later"), false);
  assert.equal(computers.putRoutines("acct-a", [{ id: "bad" }], now).ok, false);
});

test("deleting the account removes that computer's disk and login state", () => {
  const computers = provider();
  const kept = computers.ensure("acct-b", 1);
  computers.wake("acct-a", "sidebar", 1);
  computers.putRoutines("acct-a", [
    { id: "once", name: "早报", prompt: "看一眼收件箱", botId: "bot", schedule: { type: "once", at: 1 }, nextRunAt: 1 },
  ], 1);
  computers.tick(1);
  const disk = computers.tables.computerDisks.get("acct-a").id;
  const login = computers.tables.computerLogins.get("acct-a").id;
  const removed = computers.deleteAccount("acct-a");
  assert.equal(removed.disk, true);
  assert.equal(removed.login, true);
  assert.equal(computers.view("acct-a"), null);
  assert.equal(computers.tables.computerDisks.has("acct-a"), false);
  assert.equal(computers.tables.computerLogins.has("acct-a"), false);
  assert.equal(computers.routines("acct-a").length, 0);
  assert.equal(computers.runs("acct-a").length, 0);
  assert.equal(computers.view("acct-b").id, kept.computer.id);
  const again = computers.ensure("acct-a", 2);
  assert.notEqual(again.disk.id, disk);
  assert.notEqual(again.login.id, login);
  assert.equal(again.computer.id, computers.view("acct-a").id);
});

test("the mock provider does not call a cloud API", () => {
  const source = readFileSync(new URL("./domestic-computer.mjs", import.meta.url), "utf8");
  const code = source.replace(/`(?:\\`|[^`])*`/gs, "``");
  assert.equal(code.includes("fetch("), false);
  assert.equal(source.includes("aliyuncs.com"), false);
  assert.equal(source.includes("api.openai.com"), false);
  assert.equal(source.includes("lk666"), false);
  assert.equal(source.includes("lk888"), false);
  assert.equal(source.includes("/v1/computer/desktop"), false);
  const page = domesticComputerPage();
  assert.match(page, /打不开这台云电脑/);
  assert.equal(page.includes("这是这个账号的云电脑"), false);
  assert.match(page, /\/api\/cloud\/computer\/frame/);
  assert.equal(page.includes("innerHTML"), false);
  assert.equal(page.includes("openai"), false);
  assert.equal(page.includes("lk666"), false);
  const awake = domesticComputerText({ state: "awake", os: "linux", apps: ["browser"] });
  assert.match(awake, /这是这个账号的云电脑/);
  assert.match(awake, /醒着/);
  assert.match(awake, /Linux/);
  assert.match(awake, /浏览器/);
  assert.match(domesticComputerText({ state: "asleep", os: "linux", apps: ["browser"] }), /休眠/);
  assert.equal(domesticComputerText(null), "");
});
