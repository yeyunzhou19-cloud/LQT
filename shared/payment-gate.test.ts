import { describe, expect, it } from "vitest";
import { UNPAID_CHAT, UNPAID_ENGINE, accountPaid as serverPaid, canConnectOwnEngine as serverEngine, canStartChat as serverChat } from "../commercial/payment-gate.mjs";
import { LINGQITU_UNPAID } from "./lingqitu-service.ts";
import { accountPaid, canConnectOwnEngine, canStartChat, settingsHiddenUntilPaid, showPurchaseGuidance, UNPAID_ENGINE as clientEngine } from "./payment-gate.ts";

describe("payment gate", () => {
  it("uses the same unpaid sentences as the account service", () => {
    expect(UNPAID_CHAT).toBe(LINGQITU_UNPAID);
    expect(UNPAID_ENGINE).toBe(clientEngine);
  });

  it("lets an unpaid account sign in and blocks chat, and never treats an own engine as available", () => {
    const unpaid = { turns: 0, total: 0 };
    const spent = { turns: 0, total: 70 };
    const paid = { turns: 70, total: 70 };
    expect(accountPaid(unpaid)).toBe(serverPaid(unpaid));
    expect(accountPaid(null)).toBe(false);
    expect(canStartChat(unpaid)).toBe(false);
    expect(canStartChat(spent)).toBe(false);
    expect(canStartChat(paid)).toBe(serverChat(paid));
    expect(canConnectOwnEngine(unpaid)).toBe(false);
    expect(canConnectOwnEngine(spent)).toBe(false);
    expect(canConnectOwnEngine(paid)).toBe(false);
    expect(canConnectOwnEngine(spent)).toBe(serverEngine(spent));
    expect(showPurchaseGuidance(false, null)).toBe(true);
    expect(showPurchaseGuidance(true, unpaid)).toBe(true);
    expect(showPurchaseGuidance(true, paid)).toBe(false);
    expect(showPurchaseGuidance(true, spent)).toBe(false);
  });

  it("keeps own-engine settings hidden after the account is paid", () => {
    const hidden = new Set(["engines", "connections", "import"]);
    const own = new Set(["engines", "connections"]);
    expect(settingsHiddenUntilPaid(false, hidden, own)).toBe(hidden);
    expect(settingsHiddenUntilPaid(true, hidden, own)).toBe(hidden);
    expect([...settingsHiddenUntilPaid(true, hidden, own)]).toEqual(["engines", "connections", "import"]);
  });
});
