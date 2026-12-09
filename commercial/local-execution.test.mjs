import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decideLocalExecution, LOCAL_SCREENSHOT_NOTICE, localExecutionDefault, UNPAID_LOCAL } from "./local-execution.mjs";

const zh = JSON.parse(readFileSync(new URL("../src/locales/zh.json", import.meta.url), "utf8"));

test("the screenshot notice is product copy, and a new account is off", () => {
  assert.equal(zh["computer.local.screenshots"], LOCAL_SCREENSHOT_NOTICE);
  assert.equal(zh["computer.local.title"], "操作这台电脑");
  assert.deepEqual(localExecutionDefault(), { enabled: false, confirmed: false });
});

test("an unpaid account cannot enable local execution, even if it confirms", () => {
  const refused = decideLocalExecution({ paid: false, ...localExecutionDefault(), confirm: true });
  assert.equal(refused.ok, false);
  assert.equal(refused.enabled, false);
  assert.equal(refused.message, UNPAID_LOCAL);
  assert.equal(refused.notice, LOCAL_SCREENSHOT_NOTICE);
});

test("payment leaves local execution off, and it stays off without confirmation", () => {
  const paid = { paid: true, ...localExecutionDefault() };
  assert.equal(decideLocalExecution(paid).enabled, false);
  assert.equal(decideLocalExecution({ ...paid, confirm: false }).enabled, false);
  assert.equal(decideLocalExecution({ ...paid, confirm: true }).enabled, true);
  assert.equal(decideLocalExecution({ ...paid, confirm: true }).notice, LOCAL_SCREENSHOT_NOTICE);
});
