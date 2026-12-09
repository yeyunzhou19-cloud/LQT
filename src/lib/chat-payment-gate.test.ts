import { afterEach, describe, expect, it } from "vitest";
import { chatAccountUnpaid, chatSendBlocked, hostedChatBlocked, notePaymentGate, ownEnginesOpen, paymentGateAnswered, resetPaymentGate } from "./chat-payment-gate";

afterEach(() => resetPaymentGate());

describe("desktop payment gate", () => {
  it("waits for the account service, then blocks an unpaid account", () => {
    expect(paymentGateAnswered()).toBe(false);
    expect(chatSendBlocked()).toBe(true);
    expect(chatAccountUnpaid()).toBe(false);
    expect(ownEnginesOpen()).toBe(false);
    notePaymentGate(null);
    expect(chatSendBlocked()).toBe(true);
    expect(chatAccountUnpaid()).toBe(false);
    notePaymentGate({ paid: false, turns: 0, total: 0 });
    expect(paymentGateAnswered()).toBe(true);
    expect(chatAccountUnpaid()).toBe(true);
    expect(chatSendBlocked()).toBe(true);
    expect(hostedChatBlocked()).toBe(true);
    expect(ownEnginesOpen()).toBe(false);
  });

  it("keeps own engines closed for a paid account and blocks chat when the balance is spent", () => {
    notePaymentGate({ quota: { turns: 0, total: 70 } });
    expect(chatAccountUnpaid()).toBe(false);
    expect(chatSendBlocked()).toBe(true);
    expect(hostedChatBlocked()).toBe(true);
    expect(ownEnginesOpen()).toBe(false);
    notePaymentGate({ paid: true, turns: 70, total: 70 });
    expect(hostedChatBlocked()).toBe(false);
    expect(ownEnginesOpen()).toBe(false);
    notePaymentGate({ paid: true, turns: 70 });
    expect(chatSendBlocked()).toBe(true);
    expect(ownEnginesOpen()).toBe(false);
  });
});
