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
