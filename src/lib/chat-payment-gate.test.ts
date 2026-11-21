import { afterEach, describe, expect, it } from "vitest";
import { chatSendBlocked, hostedChatBlocked, notePaymentGate, ownEnginesOpen, resetPaymentGate } from "./chat-payment-gate";

afterEach(() => resetPaymentGate());

describe("desktop payment gate", () => {
  it("blocks chat and own engines only after the account service says the account is unpaid", () => {
    expect(chatSendBlocked()).toBe(false);
    expect(ownEnginesOpen()).toBe(false);
    notePaymentGate(null);
    expect(chatSendBlocked()).toBe(false);
    notePaymentGate({ paid: false, turns: 0, total: 0 });
    expect(chatSendBlocked()).toBe(true);
    expect(hostedChatBlocked()).toBe(true);
    expect(ownEnginesOpen()).toBe(false);
  });

  it("opens own engines for a paid account and still blocks a hosted chat with no turns left", () => {
    notePaymentGate({ quota: { turns: 0, total: 70 } });
    expect(chatSendBlocked()).toBe(false);
    expect(hostedChatBlocked()).toBe(true);
    expect(ownEnginesOpen()).toBe(true);
    notePaymentGate({ paid: true, turns: 70, total: 70 });
    expect(hostedChatBlocked()).toBe(false);
    expect(ownEnginesOpen()).toBe(true);
    notePaymentGate({ paid: true, turns: 70 });
    expect(chatSendBlocked()).toBe(true);
    expect(ownEnginesOpen()).toBe(false);
  });
});
