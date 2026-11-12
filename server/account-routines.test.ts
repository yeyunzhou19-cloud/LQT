import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { accountComputerSchedulesRoutines, routineIssue } from "./account-routines.ts";
import { RoutineManager } from "./routines.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("account computer routines", () => {
  it("issues the routine and does not run it on this process", async () => {
    const dir = mkdtempSync(join(tmpdir(), "account-routines-"));
    dirs.push(dir);
    const now = Date.now();
    const started: string[] = [];
    const issued: unknown[] = [];
    const manager = new RoutineManager({
      file: join(dir, "routines.json"),
      now: () => now,
      botState: () => "ready",
      createTask: () => ({ threadId: "thread" }),
      startTurn: async () => { started.push("turn"); },
      accountComputer: { issue: (rows) => { issued.push(rows); return Promise.resolve(false); } },
    });
    manager.create({ name: "Morning", prompt: "Check the inbox", botId: "bot", schedule: { type: "once", at: now - 1000 } });
    manager.start();
    await manager.tick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(started).toEqual([]);
    expect(issued.length).toBeGreaterThan(0);
    const row = routineIssue(manager.listRoutines())[0];
    expect(row).toMatchObject({ name: "Morning", prompt: "Check the inbox", runOn: "cloud" });
    expect(row).not.toHaveProperty("sourceThreadId");
  });

  it("does not run locally when the account-computer switch is on", async () => {
    const previous = process.env.LINGQITU_ACCOUNT_COMPUTER_ROUTINES;
    process.env.LINGQITU_ACCOUNT_COMPUTER_ROUTINES = "1";
    try {
      const dir = mkdtempSync(join(tmpdir(), "account-routines-"));
      dirs.push(dir);
      const now = Date.now();
      const started: string[] = [];
      const manager = new RoutineManager({
        file: join(dir, "routines.json"),
        now: () => now,
        botState: () => "ready",
        createTask: () => ({ threadId: "thread" }),
        startTurn: async () => { started.push("turn"); },
      });
      manager.create({ name: "Morning", prompt: "Check the inbox", botId: "bot", schedule: { type: "once", at: now - 1000 } });
      manager.start();
      await manager.tick();
      expect(started).toEqual([]);
    } finally {
      if (previous === undefined) delete process.env.LINGQITU_ACCOUNT_COMPUTER_ROUTINES;
      else process.env.LINGQITU_ACCOUNT_COMPUTER_ROUTINES = previous;
    }
  });

  it("treats the control URL as the switch", () => {
    expect(accountComputerSchedulesRoutines({})).toBe(false);
    expect(accountComputerSchedulesRoutines({ LINGQITU_ACCOUNT_COMPUTER_ROUTINES: "1" })).toBe(true);
    expect(accountComputerSchedulesRoutines({ LINGQITU_ROUTINE_CONTROL_URL: "https://example.test/api/account-routines" })).toBe(true);
  });
});
