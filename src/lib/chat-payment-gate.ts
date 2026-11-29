import { useEffect, useState } from "react";
import { accountPaid, canStartChat, type PaymentAccount } from "../../shared/payment-gate";

/** null until the account service answers. Chat waits; a missing answer is not labeled unpaid. */
let current: PaymentAccount | null = null;
const listeners = new Set<() => void>();

function publish(): void {
  for (const listener of listeners) listener();
}

export function paymentGateSnapshot(): PaymentAccount | null {
  return current;
}

export function notePaymentGate(body: unknown): void {
  if (!body || typeof body !== "object") {
    current = null;
  } else {
    const record = body as { paid?: unknown; turns?: unknown; total?: unknown; quota?: { turns?: unknown; total?: unknown } };
    const quota = record.quota && typeof record.quota === "object" ? record.quota : record;
    const turns = typeof quota.turns === "number" ? quota.turns : 0;
    const total = typeof quota.total === "number" ? quota.total : 0;
    current = { paid: record.paid === true || total > 0, turns, total };
  }
  publish();
}

export function resetPaymentGate(): void {
  current = null;
  publish();
}

export function subscribePaymentGate(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function paymentGateAnswered(): boolean {
  return current !== null;
}

/** The account service said this account has never been granted quota. */
export function chatAccountUnpaid(): boolean {
  return current !== null && !accountPaid(current);
}

/** Unpaid accounts, a spent balance, and an account service that has not answered yet cannot send. */
export function chatSendBlocked(): boolean {
  return current === null || !canStartChat(current);
}

/** Hosted chat, including the in-app note, uses the same rule as the composer. */
export function hostedChatBlocked(): boolean {
  return chatSendBlocked();
}

/** Commercial 1.0 does not offer a user's own engine, whether or not the account is paid. */
export function ownEnginesOpen(): boolean {
  return false;
}

export function useOwnEnginesOpen(): boolean {
  const [open, setOpen] = useState(ownEnginesOpen);
  useEffect(() => subscribePaymentGate(() => setOpen(ownEnginesOpen())), []);
  return open;
}
