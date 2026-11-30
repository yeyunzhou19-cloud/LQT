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
  assert.equal(unpaired.some((row) => row.id === "mcp:notes"), true);
  assert.equal(unpaired.some((row) => /claude|self-host|selfhost|private-deploy/.test(row.id)), false);
  assert.equal(buildRegistry({ desktopPaired: true, inventory: { skills: [{ name: "weekly", enabled: false }] } }).find((row) => row.id === "skill:weekly").availability, "unavailable");
  assert.equal(buildRegistry({ desktopPaired: true, inventory: { skills: [{ name: "weekly", enabled: true }] } }).find((row) => row.id === "skill:weekly").availability, "available");
});
