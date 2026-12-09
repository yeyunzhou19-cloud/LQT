import assert from "node:assert/strict";
import test from "node:test";
import { canStartComputer, computerIdFor, desktopSession, listDesktops, pairDesktop, repairDesktop, revokeDesktop } from "./computer.mjs";

test("one account has one computer, many desktops, and a re-pair kills the old desktop immediately", () => {
  const desktops = new Map();
  const computers = new Map();
  const first = pairDesktop(desktops, computers, "acct-1", 10);
  const second = pairDesktop(desktops, computers, "acct-1", 20);
  assert.equal(first.computer.id, computerIdFor("acct-1"));
  assert.equal(second.computer.id, first.computer.id);
  assert.equal(computers.size, 1);
  assert.deepEqual(listDesktops(desktops, "acct-1").map((row) => row.id), [first.desktop.id, second.desktop.id]);
  const replaced = repairDesktop(desktops, computers, "acct-1", first.desktop.id, 30);
  assert.equal(desktopSession(desktops, first.token), null);
  assert.deepEqual(desktopSession(desktops, replaced.token), { accountId: "acct-1", desktopId: replaced.desktop.id });
  assert.equal(desktops.has(first.desktop.id), false);
  assert.notEqual(replaced.token, first.token);
  assert.equal(replaced.computer.id, first.computer.id);
  assert.equal(listDesktops(desktops, "acct-1").some((row) => row.id === first.desktop.id), false);
  assert.equal(listDesktops(desktops, "acct-1").some((row) => row.id === second.desktop.id), true);
  assert.equal(revokeDesktop(desktops, "acct-1", second.desktop.id), true);
  assert.equal(desktopSession(desktops, second.token), null);
  assert.equal(desktops.has(second.desktop.id), false);
  assert.equal(canStartComputer({ turns: 0 }), false);
  assert.equal(canStartComputer({ turns: 1 }), true);
  assert.equal(canStartComputer(null), false);
});
