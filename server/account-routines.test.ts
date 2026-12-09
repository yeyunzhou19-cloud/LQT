import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { accountComputerSchedulesRoutines, issueAccountRoutines, routineIssue } from "./account-routines.ts";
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

  it("sends the schedule to the domestic computer and not the US desktop route", async () => {
    const seen: string[] = [];
    const ok = await issueAccountRoutines(
      [{ id: "morning", name: "早报", prompt: "看收件箱", botId: "bot", enabled: true, schedule: { type: "once", at: 10 }, nextRunAt: 10 }],
      {
        env: { LINGQITU_ACCOUNT_COMPUTER_ROUTINES: "1" },
        session: () => "a".repeat(64),
        origin: "http://127.0.0.1:8787",
        fetch: async (input, init) => {
          const url = String(input);
          seen.push(url);
          expect(url.includes("us.vgyryo.com")).toBe(false);
          expect(url.includes("/v1/computer/desktop")).toBe(false);
          expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${"a".repeat(64)}`);
          const body = JSON.parse(String(init?.body));
          expect(body.accountId).toBeUndefined();
          expect(body.routines[0].name).toBe("早报");
          expect(body.routines[0].runOn).toBe("cloud");
          return new Response("{}", { status: 200 });
        },
      },
    );
    expect(ok).toBe(true);
    expect(seen).toEqual(["http://127.0.0.1:8787/api/cloud/computer/routines"]);
  });

  it("treats the control URL as the switch", () => {
    expect(accountComputerSchedulesRoutines({})).toBe(false);
    expect(accountComputerSchedulesRoutines({ LINGQITU_ACCOUNT_COMPUTER_ROUTINES: "1" })).toBe(true);
    expect(accountComputerSchedulesRoutines({ LINGQITU_ROUTINE_CONTROL_URL: "https://example.test/api/account-routines" })).toBe(true);
  });
});
