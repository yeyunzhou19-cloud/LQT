import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendExchange, latestUserText, listConversations, openConversation, readConversation } from "./conversations.mjs";
import { readState, writeState } from "./state.mjs";

test("a thread is stored, read back, and hidden from another account", () => {
  const table = new Map();
  const first = appendExchange(table, "account-a", { userText: "帮我排一下这周的事", assistantText: "先做最急的一件。", now: 10 });
  assert.equal(first.title, "帮我排一下这周的事");
  const again = appendExchange(table, "account-a", {
    conversationId: first.id, userText: "然后呢", assistantText: "再做第二件。", now: 20,
  });
  assert.equal(again.id, first.id);
  assert.deepEqual(again.messages.map((turn) => turn.content), ["帮我排一下这周的事", "先做最急的一件。", "然后呢", "再做第二件。"]);
  assert.deepEqual(listConversations(table, "account-a").map((row) => row.id), [first.id]);
  assert.equal(readConversation(table, "account-b", first.id), null);
  assert.equal(openConversation(table, "account-b", first.id).error, "missing");
  assert.deepEqual(openConversation(table, "account-a", "").messages, []);
});

test("the archive round-trips through a state file and keeps no model name of its own", () => {
  const table = new Map();
  const saved = appendExchange(table, "account-a", { userText: "你好", assistantText: "在。", now: 1 });
  const file = join(mkdtempSync(join(tmpdir(), "lingqitu-archive-")), "state.json");
  writeState(file, { conversations: [...table] });
  const disk = readFileSync(file, "utf8");
  assert.equal(disk.includes("你好"), true);
  assert.equal(disk.includes("op-5-5"), false);
  assert.equal(disk.includes("fixture-lk666-key"), false);
  const loaded = new Map(readState(file).conversations);
  assert.deepEqual(readConversation(loaded, "account-a", saved.id).messages, saved.messages);
});

test("a hosted turn keeps only the written line", () => {
  assert.equal(latestUserText({ message: "  你好  ", screen: "frame", operations: [{ click: 1 }] }), "你好");
  assert.equal(latestUserText({ messages: [{ role: "user", content: [{ type: "image" }] }, { role: "assistant", content: "skip" }, { role: "user", content: "接着说" }] }), "接着说");
  assert.equal(latestUserText({ messages: [{ role: "user", content: [{ type: "image" }] }] }), "");
});
