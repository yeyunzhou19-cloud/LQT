import { describe, expect, it } from "vitest";
import { localExecutionSessionAction } from "./local-execution-session";

const session = "a".repeat(64);

describe("local execution session", () => {
  it("waits while a signed-in account has not answered, then resumes only a paid session", () => {
    expect(localExecutionSessionAction({ session: "", account: null, resumedThisPage: false })).toBe("halt");
    expect(localExecutionSessionAction({ session, account: null, resumedThisPage: false })).toBe("wait");
    expect(localExecutionSessionAction({ session, account: { paid: false, turns: 0, total: 0 }, resumedThisPage: false })).toBe("halt");
    expect(localExecutionSessionAction({ session, account: { turns: 0, total: 70 }, resumedThisPage: false })).toBe("resume");
    expect(localExecutionSessionAction({ session, account: { turns: 70, total: 70 }, resumedThisPage: false })).toBe("resume");
  });

  it("stops local control when a resumed page loses the account service", () => {
    expect(localExecutionSessionAction({ session, account: null, resumedThisPage: true })).toBe("halt");
    expect(localExecutionSessionAction({ session: "", account: { turns: 70, total: 70 }, resumedThisPage: true })).toBe("halt");
  });
});
