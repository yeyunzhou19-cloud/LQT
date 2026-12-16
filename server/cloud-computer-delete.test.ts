import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushDecisionLog, readDecisions } from "./decision-log.ts";
import { createCloudDeleteNods } from "./cloud-computer-delete.ts";

const dirs: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) {
    await flushDecisionLog(dir);
    rmSync(dir, { recursive: true, force: true });
  }
});

const bot = { id: "b1", name: "Scout", color: "green" as const, notifications: true, avatarUrl: undefined };

function setup(holdMs = 1_000) {
  const dataDir = mkdtempSync(join(tmpdir(), "cloud-delete-"));
  dirs.push(dataDir);
  const messages: Array<{ id: string; card?: Record<string, unknown> }> = [];
  const activity: string[] = [];
  let task: { activity?: string; busy?: boolean } = { activity: "working", busy: true };
  const store = {
    appendMessage: (_threadId: string, message: Record<string, unknown>) => {
      const row = { ...message, id: `m${messages.length + 1}` };
      messages.push(row);
      return row;
    },
    bot: () => ({ ...bot, activity: task.activity, busy: task.busy }),
    messagesFor: () => messages,
    patchMessage: (_threadId: string, messageId: string, patch: { card?: Record<string, unknown> }) => {
      const row = messages.find((item) => item.id === messageId);
      if (row && patch.card) row.card = patch.card;
      return null;
    },
    setActivity: (_botId: string, value: string) => { activity.push(value); return null; },
    setTaskActivity: (_botId: string, _threadId: string, value: string) => {
      task = { activity: value, busy: true };
      activity.push(value);
      return null;
    },
    taskByThread: () => task,
  };
  const nods = createCloudDeleteNods({
    store: store as never,
    dataDir,
    notify: () => {},
    holdMs,
  });
  const signal = new AbortController();
  let live = true;
  const confirm = (command = "rm /tmp/notes") => nods.confirm({
    bot, threadId: "t1", command, signal: signal.signal, group: false, active: () => live,
  });
  return { nods, dataDir, messages, activity, signal, confirm, stop() { live = false; } };
}

async function decisions(dataDir: string) {
  await flushDecisionLog(dataDir);
  return readDecisions(dataDir, 20);
}

describe("cloud computer delete nods", () => {
  it("raises an approval card and runs only after the person allows it", async () => {
    const held = setup();
    const pending = held.confirm();
    expect(held.messages).toHaveLength(1);
    expect(held.messages[0]?.card).toMatchObject({
      title: "Approval needed",
      subtitle: "rm /tmp/notes",
      options: ["Allow", "Deny"],
      requestType: "permission",
      tool: "exec",
      heldCode: "approval.held.nod",
    });
    expect(held.activity).toEqual(["waiting-on-you"]);
    const requestId = held.messages[0]?.card?.requestId as string;
    expect(held.nods.resolve("t1", requestId, "allow")).toEqual({ claimed: true, allowed: true });
    await expect(pending).resolves.toBe(true);
    expect(held.activity).toEqual(["waiting-on-you", "working"]);
    expect(held.messages[0]?.card).toMatchObject({ answered: "allow" });
    const rows = await decisions(held.dataDir);
    expect(rows.map((row) => row.decision)).toEqual(["card-shown", "user-approved"]);
    expect(rows.every((row) => row.tool === "exec")).toBe(true);
    expect(rows[1]).toMatchObject({ source: "user", summary: "rm /tmp/notes" });
  });

  it("does not grant a delete the person denies, and a second answer changes nothing", async () => {
    const held = setup();
    const pending = held.confirm();
    const requestId = held.messages[0]?.card?.requestId as string;
    expect(held.nods.resolve("other", requestId, "allow")).toEqual({ claimed: false });
    expect(held.nods.resolve("t1", requestId, "deny")).toEqual({ claimed: true, allowed: false });
    await expect(pending).resolves.toBe(false);
    expect(held.nods.resolve("t1", requestId, "allow")).toMatchObject({ claimed: true, allowed: false, already: true });
    expect(held.messages[0]?.card).toMatchObject({ answered: "deny" });
    const rows = await decisions(held.dataDir);
    expect(rows.map((row) => row.decision)).toEqual(["card-shown", "user-denied"]);
  });

  it("expires the card without granting the delete", async () => {
    vi.useFakeTimers();
    const held = setup(5_000);
    const pending = held.confirm();
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(pending).resolves.toBe(false);
    expect(held.messages[0]?.card).toMatchObject({ expired: true, dismissed: true });
    const rows = await decisions(held.dataDir);
    expect(rows.map((row) => row.decision)).toEqual(["card-shown"]);
  });

  it("drops the card when the turn ends or the call is aborted", async () => {
    const ended = setup();
    const ending = ended.confirm();
    ended.nods.cancel("t1");
    await expect(ending).resolves.toBe(false);
    expect(ended.messages[0]?.card).toMatchObject({ dismissed: true, answered: "unavailable" });

    const aborted = setup();
    const aborting = aborted.confirm();
    aborted.signal.abort();
    await expect(aborting).resolves.toBe(false);
    expect(aborted.messages[0]?.card).toMatchObject({ dismissed: true });
  });

  it("does not run after an allow once the turn is no longer active", async () => {
    const held = setup();
    const pending = held.confirm();
    held.stop();
    const requestId = held.messages[0]?.card?.requestId as string;
    held.nods.resolve("t1", requestId, "allow");
    await expect(pending).resolves.toBe(false);
  });
});
