import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { NOD_NOTICE, NOD_REFUSED, approvalView, decideNod, grantedApproval } from "./nod.mjs";

const zh = JSON.parse(readFileSync(new URL("../src/locales/zh.json", import.meta.url), "utf8"));

test("the nod sentence is product copy in Chinese", () => {
  assert.equal(zh["permissions.outbound.nod"], NOD_NOTICE);
  assert.equal(zh["approval.held.nod"], "这一步会花钱、对外发送或删除，所以要等你点头。完全访问也不会跳过。");
});

test("each category is refused unless confirm is exactly true, including under full access", () => {
  for (const category of ["spend", "outbound", "delete"]) {
    for (const confirm of [undefined, false, "true", 1, null]) {
      const refused = decideNod(category, confirm);
      assert.equal(refused.granted, false);
      assert.equal(refused.performed, false);
      assert.equal(refused.message, NOD_REFUSED[category]);
    }
    const granted = decideNod(category, true);
    assert.equal(granted.performed, true);
    assert.equal(granted.outcome, "granted");
  }
  assert.equal(decideNod("chat", true).performed, false);
});

test("a granted row is the category, the outcome, and the time", () => {
  const row = grantedApproval("user-1", 10, "delete");
  assert.deepEqual(row, { userId: "user-1", at: 10, category: "delete", outcome: "granted" });
  assert.deepEqual(approvalView(row), { at: 10, category: "delete", outcome: "granted" });
  assert.equal(approvalView({ userId: "user-1", at: 10, category: "delete", outcome: "declined", note: "rm the chat" }), null);
  assert.equal(JSON.stringify(row).includes("rm the chat"), false);
});
