import { describe, expect, it } from "vitest";
import { decideLocalExecution as serverDecide, LOCAL_SCREENSHOT_NOTICE as serverNotice, UNPAID_LOCAL as serverUnpaid } from "../commercial/local-execution.mjs";
import { decideLocalExecution, LOCAL_SCREENSHOT_NOTICE, localExecutionDefault, UNPAID_LOCAL } from "./local-execution";

describe("local execution gate", () => {
  it("uses the account service sentences and leaves a paid account off until confirmation", () => {
    expect(LOCAL_SCREENSHOT_NOTICE).toBe(serverNotice);
    expect(UNPAID_LOCAL).toBe(serverUnpaid);
    const unpaid = decideLocalExecution({ paid: false, confirm: true });
    expect(unpaid).toEqual(serverDecide({ paid: false, confirm: true }));
    expect(unpaid.enabled).toBe(false);
    const paid = { paid: true, ...localExecutionDefault() };
    expect(decideLocalExecution(paid).enabled).toBe(false);
    expect(decideLocalExecution({ ...paid, confirm: false }).enabled).toBe(false);
    expect(decideLocalExecution({ ...paid, confirm: true })).toEqual(serverDecide({ ...paid, confirm: true }));
  });
});
