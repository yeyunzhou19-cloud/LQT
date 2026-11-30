import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { loadMemories } from "../../site/public/app/dispatch.js";
import {
  fillMemoryGoals,
  memoryCreateBody,
  memoryEditBody,
  paintMemories,
  presentMemories,
} from "../../site/public/app/memory.js";

const GOAL = "11111111-1111-4111-8111-111111111111";

function documentStub() {
  function createElement(tag) {
    const node = {
      tag,
      children: [],
      dataset: {},
      style: {},
      attributes: {},
      className: "",
      textContent: "",
      value: "",
      append(...kids) { node.children.push(...kids); },
      replaceChildren(...kids) { node.children = []; node.append(...kids); },
      setAttribute(name, value) { node.attributes[name] = String(value); },
    };
    Object.defineProperty(node, "innerHTML", {
      set() { throw new Error("innerHTML"); },
    });
    return node;
  }
  return { createElement };
}

function visibleText(node) {
  const parts = [];
  const walk = (item) => {
    if (item.textContent) parts.push(item.textContent);
    for (const child of item.children || []) walk(child);
  };
  walk(node);
  return parts.join("\n");
}

test("the memory page can show, edit, delete, and disable a row without innerHTML", () => {
  const source = readFileSync(new URL("../../site/public/app/memory.js", import.meta.url), "utf8");
  const page = readFileSync(new URL("../../site/public/app/index.html", import.meta.url), "utf8");
  assert.equal(source.includes("innerHTML"), false);
  assert.equal(source.includes("localStorage"), false);
  assert.equal(page.includes("innerHTML"), false);
  assert.equal(typeof loadMemories, "function");

  const stated = memoryCreateBody({ type: "fact", content: "每周一交周报", sourceType: "user", scope: "user" });
  assert.equal(stated.ok, true);
  assert.equal(stated.body.scopeRef, undefined);
  assert.equal(memoryCreateBody({
    type: "fact", content: "项目截止日期", sourceType: "user", scope: "user", goalId: GOAL,
  }).ok, false);
  assert.equal(memoryCreateBody({
    type: "fact", content: "项目截止日期", sourceType: "user", scope: "project", scopeRef: GOAL,
  }).body.scopeRef, GOAL);
  assert.match(memoryCreateBody({
    type: "fact", content: "从文件来", sourceType: "user", scope: "user", memoryFile: "MEMORY.md",
  }).message, /Bot/);
  assert.equal(memoryCreateBody({
    type: "fact", content: "已经核对", sourceType: "verified", scope: "user",
  }).ok, false);
  assert.equal(memoryEditBody({ content: "改过", type: "fact" }).body.sourceType, undefined);
  assert.equal(memoryEditBody({ content: "改过", type: "fact", sourceType: "verified" }).ok, false);
  assert.equal(memoryCreateBody({
    type: "fact", content: "每周一交周报", sourceType: "user", scope: "user", validUntil: "2026-12-31",
  }).body.validUntil, "2026-12-31");
  assert.equal(memoryCreateBody({
    type: "fact", content: "每周一交周报", sourceType: "user", scope: "user", validUntil: "",
  }).body.validUntil, undefined);
  assert.equal(memoryEditBody({ content: "改过", type: "fact", validUntil: "" }).body.validUntil, "");
  assert.equal(memoryEditBody({ content: "改过", type: "fact" }).body.validUntil, undefined);

  const view = presentMemories({
    memories: [
      { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", type: "fact", content: "每周一交周报", sourceType: "user", confidence: "stated", status: "active", scope: "user", createdAt: "2026-11-29T00:00:00.000Z", updatedAt: "2026-11-29T00:00:00.000Z" },
      { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", type: "progress", content: "这个项目已核对", sourceType: "verified", confidence: "verified", status: "disabled", scope: "project", scopeRef: GOAL, createdAt: "2026-11-29T00:00:00.000Z", updatedAt: "2026-11-29T01:00:00.000Z" },
    ],
  }, [{ id: GOAL, title: "整理周报" }]);
  assert.match(view.progress, /1 条在用，1 条已停用/);
  const document = documentStub();
  const list = document.createElement("div");
  paintMemories(document, list, { memories: view.memories.map((row) => ({ ...row, id: row.id })) }, [{ id: GOAL, title: "整理周报" }]);
  const text = visibleText(list);
  assert.match(text, /每周一交周报/);
  assert.match(text, /这个项目已核对/);
  assert.match(text, /整理周报/);
  assert.match(text, /禁止使用/);
  assert.match(text, /恢复使用/);
  assert.match(text, /编辑/);
  assert.match(text, /删除/);
  assert.match(text, /已停用/);
  const select = document.createElement("select");
  fillMemoryGoals(document, select, [{ id: GOAL, title: "整理周报" }]);
  assert.equal(select.children[1].textContent, "整理周报");
  assert.equal(select.children[1].value, GOAL);
});

test("the memory page shows an expiry, a conflict, and a correction", () => {
  const corrected = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const stale = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const blocked = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const payload = {
    memories: [
      { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", type: "preference", content: "喜欢咖啡", sourceType: "user", confidence: "stated", status: "active", scope: "user", conflict: true, notice: "有一条相反的记忆，那条不再当作事实。", createdAt: "2026-11-29T00:00:00.000Z", updatedAt: "2026-11-29T00:00:00.000Z" },
      { id: blocked, type: "preference", content: "不喜欢咖啡", sourceType: "inference", confidence: "inferred", status: "active", scope: "user", blocked: true, conflict: true, notice: "和另一条记忆相反，不再当作事实。", createdAt: "2026-11-29T00:00:00.000Z", updatedAt: "2026-11-29T00:00:00.000Z" },
      { id: stale, type: "fact", content: "这个季度在北京", sourceType: "user", confidence: "stated", status: "active", scope: "user", expired: true, validUntil: "2020-01-01T00:00:00.000Z", notice: "已过期，不再当作事实。", createdAt: "2020-01-01T00:00:00.000Z", updatedAt: "2020-01-01T00:00:00.000Z" },
      { id: corrected, type: "preference", content: "工作时间是上午", sourceType: "user", confidence: "stated", status: "active", scope: "user", notice: "已纠正，原先的推断不再当作事实。", history: [{ content: "喜欢深夜工作", sourceType: "inference", status: "invalid", at: "2026-11-29T00:00:00.000Z" }], createdAt: "2026-11-29T00:00:00.000Z", updatedAt: "2026-11-29T01:00:00.000Z" },
    ],
  };
  const view = presentMemories(payload, []);
  assert.match(view.progress, /2 条在用，1 条已过期，1 条有冲突/);
  assert.equal(view.memories.find((row) => row.id === stale).statusLabel, "已过期");
  assert.equal(view.memories.find((row) => row.id === blocked).statusLabel, "有冲突");
  assert.equal(view.memories.find((row) => row.id === corrected).revisedFrom, "原先记下的是：喜欢深夜工作（已无效）");
  const document = documentStub();
  const list = document.createElement("div");
  paintMemories(document, list, payload, []);
  const text = visibleText(list);
  assert.match(text, /已过期，不再当作事实/);
  assert.match(text, /和另一条记忆相反，不再当作事实/);
  assert.match(text, /已纠正，原先的推断不再当作事实/);
  assert.match(text, /原先记下的是：喜欢深夜工作（已无效）/);
  assert.match(text, /有效期 2020-01-01/);
  assert.match(text, /禁止使用/);
});
