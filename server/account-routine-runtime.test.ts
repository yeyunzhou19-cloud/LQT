import { describe, expect, it } from "vitest";
import { advanceAccountRoutine, createAccountRoutineClock, dueAccountRoutines, issuedAsRoutine, pullIssuedRoutines } from "./account-routine-runtime.ts";
import type { AccountRoutineIssue } from "./account-routines.ts";

const issue = (nextRunAt: number | null): AccountRoutineIssue => ({
  id: "r1",
  name: "Morning",
  prompt: "Check the inbox",
  botId: "bot",
  enabled: true,
  schedule: { type: "once", at: nextRunAt ?? 0 },
  nextRunAt,
  runOn: "cloud",
});

describe("account routine runtime", () => {
  it("fires a due routine once and moves it forward", () => {
    const now = 1_700_000_000_000;
    const clock = createAccountRoutineClock([issue(now - 1)]);
    expect(dueAccountRoutines(clock, now).map((row) => row.id)).toEqual(["r1"]);
    advanceAccountRoutine(clock, clock.routines[0], now);
    expect(dueAccountRoutines(clock, now)).toEqual([]);
    expect(clock.routines[0].enabled).toBe(false);
  });

  it("builds a cloud routine without a local thread", () => {
    const routine = issuedAsRoutine(issue(10), undefined, 20);
    expect(routine).toMatchObject({ id: "r1", runOn: "cloud", durationMinutes: 30, createdAt: 20 });
    expect(routine).not.toHaveProperty("sourceThreadId");
  });

  it("reads nothing unless this process is the runtime", async () => {
    let called = false;
    const rows = await pullIssuedRoutines({ LINGQITU_ROUTINE_RUNTIME: "0" }, async () => { called = true; return new Response("[]"); });
    expect(rows).toBeNull();
    expect(called).toBe(false);
  });
});
