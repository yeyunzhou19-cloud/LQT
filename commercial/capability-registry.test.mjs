import assert from "node:assert/strict";
import test from "node:test";

import { buildRegistry, sanitizeInventory } from "./capability-registry.mjs";
import { COMPANY_CATALOG } from "./company-catalog.mjs";

test("the commercial registry lists company capabilities and drops own engines", () => {
  const list = buildRegistry();
  const chat = list.find((row) => row.id === "company-hosted-chat");
  const desktop = list.find((row) => row.id === "desktop-runtime");
  const computer = list.find((row) => row.id === "local-computer");
  assert.deepEqual(chat.models, COMPANY_CATALOG.map((row) => row.id));
  const cloudSpend = chat.actions.find((row) => row.name === "spend");
  const cloudSend = chat.actions.find((row) => row.name === "send");
  assert.equal(cloudSpend.risk, "R3");
  assert.deepEqual(cloudSpend.permission, { path: "nod", nod: "spend" });
  assert.equal(cloudSend.risk, "R2");
  assert.deepEqual(cloudSend.permission, { path: "nod", nod: "outbound" });
  assert.equal(chat.availability, "available");
  assert.equal(chat.actions.find((row) => row.name === "converse").availability, "unavailable");
  assert.equal(chat.actions.find((row) => row.name === "converse").executor, "hosted");
  assert.equal(buildRegistry({ hostedReady: true }).find((row) => row.id === "company-hosted-chat").actions.find((row) => row.name === "converse").availability, "available");
  assert.equal(desktop.actions.some((row) => row.name === "read"), false);
  assert.equal(computer.actions.some((row) => row.name === "read"), false);
  assert.equal(desktop.actions.find((row) => row.name === "work").executor, "runtime");
  assert.equal(list.some((row) => row.actions.some((action) => action.name === "read" && action.availability === "available")), false);
  const localSpend = computer.actions.find((row) => row.name === "spend");
  const localSend = computer.actions.find((row) => row.name === "send");
  assert.equal(localSpend.risk, "R3");
  assert.deepEqual(localSpend.permission, { path: "nod", nod: "spend" });
  assert.equal(localSend.risk, "R2");
  assert.deepEqual(localSend.permission, { path: "nod", nod: "outbound" });
  assert.equal(desktop.availability, "offline");
  assert.equal(computer.availability, "unavailable");
  assert.equal(computer.kind, "local-computer");
  assert.equal(buildRegistry({ desktopPaired: true }).find((row) => row.id === "desktop-runtime").availability, "available");
  assert.equal(buildRegistry({ localExecution: { enabled: true, confirmed: true } }).find((row) => row.id === "local-computer").availability, "available");
  assert.equal(buildRegistry({ localExecution: { enabled: true, confirmed: false } }).find((row) => row.id === "local-computer").availability, "unavailable");

  const dirty = sanitizeInventory({
    skills: [
      { name: "weekly", enabled: true, token: "secret-token" },
      { name: "claude", enabled: true },
      { name: "self-host", enabled: true },
    ],
    mcp: [
      { name: "notes", enabled: true, token: "secret-token", password: "nope", tools: [{ name: "read" }], runsOn: "cloud" },
      { name: "private-deploy", enabled: true, runsOn: "self-host" },
    ],
  });
  assert.deepEqual(dirty.skills, [{ name: "weekly", enabled: true }]);
  assert.equal(JSON.stringify(dirty).includes("secret-token"), false);
  assert.equal(JSON.stringify(dirty).includes("claude"), false);
  assert.equal(JSON.stringify(dirty).includes("self-host"), false);
  assert.equal(JSON.stringify(dirty).includes("private-deploy"), false);

  const unpaired = buildRegistry({ inventory: dirty });
  assert.equal(unpaired.find((row) => row.id === "skill:weekly").availability, "offline");
  assert.equal(unpaired.find((row) => row.id === "skill:weekly").actions[0].name, "run");
  const notes = unpaired.find((row) => row.id === "mcp:notes");
  assert.equal(notes.availability, "unavailable");
  assert.deepEqual(notes.actions, []);
  assert.equal(unpaired.some((row) => /claude|self-host|selfhost|private-deploy/.test(row.id)), false);
  assert.equal(buildRegistry({ desktopPaired: true, inventory: { skills: [{ name: "weekly", enabled: false }] } }).find((row) => row.id === "skill:weekly").availability, "unavailable");
  const pairedSkill = buildRegistry({ desktopPaired: true, inventory: { skills: [{ name: "weekly", enabled: true }] } }).find((row) => row.id === "skill:weekly");
  assert.equal(pairedSkill.availability, "available");
  assert.equal(pairedSkill.actions[0].executor, "runtime");
  const search = buildRegistry({ inventory: { mcp: [{ name: "notes", enabled: true, runsOn: "cloud", tools: [{ name: "search" }, { name: "read" }] }] } }).find((row) => row.id === "mcp:notes");
  assert.equal(search.availability, "available");
  assert.deepEqual(search.actions.map((row) => row.name), ["search"]);
  assert.equal(search.actions[0].executor, "runtime");
  assert.equal(search.actions[0].availability, "available");
});

test("inventory bots become bot capabilities bound to the paired desktop", () => {
  const clean = sanitizeInventory({
    bots: [
      { id: "bot-1", name: "小助手", token: "secret-token", extra: "drop-me" },
      { id: "bot-1", name: "重复" },
      { id: "claude" },
      { id: "self-host" },
      { id: "bad id with spaces" },
      { id: "bot-2", enabled: false },
    ],
  });
  assert.deepEqual(clean.bots, [{ id: "bot-1", name: "小助手" }, { id: "bot-2", enabled: false }]);
  assert.equal(JSON.stringify(clean).includes("secret-token"), false);
  assert.equal(JSON.stringify(clean).includes("drop-me"), false);

  const unpaired = buildRegistry({ inventory: clean });
  const bot = unpaired.find((row) => row.id === "bot:bot-1");
  assert.equal(bot.kind, "bot");
  assert.equal(bot.title, "小助手");
  assert.equal(bot.botId, "bot-1");
  assert.equal(bot.environment, "local");
  assert.equal(bot.availability, "offline");
  assert.equal(bot.actions.length, 1);
  assert.equal(bot.actions[0].name, "work");
  assert.equal(bot.actions[0].executor, "runtime");
  assert.equal(bot.actions[0].risk, "R1");
  assert.deepEqual(bot.actions[0].permission, { path: "approval-mode" });
  assert.equal(unpaired.find((row) => row.id === "bot:bot-2").availability, "unavailable");
  assert.equal(unpaired.some((row) => row.id === "bot:claude" || row.id === "bot:self-host"), false);

  const paired = buildRegistry({ desktopPaired: true, inventory: clean });
  assert.equal(paired.find((row) => row.id === "bot:bot-1").availability, "available");
  assert.equal(paired.find((row) => row.id === "bot:bot-1").actions[0].availability, "available");
});

test("sanitizeInventory and buildRegistry keep sanitized bot capability profiles and strip soul/secrets", () => {
  const clean = sanitizeInventory({
    bots: [
      {
        id: "bot-research",
        name: "调研助理",
        title: "市场研究员",
        description: "擅长竞品分析与行业调研",
        skills: ["research", "competitor-analysis", "research", "claude", "bad skill with spaces"],
        soul: "SECRET SYSTEM PROMPT",
        token: "sk-secret",
        enabled: true,
      },
      { id: "bot-legacy", name: "旧版机器人" },
    ],
  });
  assert.equal(clean.bots.length, 2);
  assert.deepEqual(clean.bots[0], {
    id: "bot-research",
    name: "调研助理",
    title: "市场研究员",
    description: "擅长竞品分析与行业调研",
    skills: ["competitor-analysis", "research"],
  });
  assert.equal("soul" in clean.bots[0], false);
  assert.equal("token" in clean.bots[0], false);
  assert.deepEqual(clean.bots[1], { id: "bot-legacy", name: "旧版机器人" });

  const reg = buildRegistry({ desktopPaired: true, inventory: clean });
  const row = reg.find((c) => c.id === "bot:bot-research");
  assert.ok(row);
  assert.equal(row.role, "市场研究员");
  assert.equal(row.description, "擅长竞品分析与行业调研");
  assert.deepEqual(row.skills, ["competitor-analysis", "research"]);
  assert.equal(row.availability, "available");
});
