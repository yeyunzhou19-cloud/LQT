import { useEffect, useState } from "react";
import { accountPaid, canStartChat, type PaymentAccount } from "../../shared/payment-gate";

/** null until the account service answers. A missing answer does not pretend the account is unpaid. */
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

/** Confirmed unpaid accounts cannot send. An unknown account service is not this block. */
export function chatSendBlocked(): boolean {
  return current !== null && !accountPaid(current);
}

/** Hosted chat, including the in-app note, needs a granted balance. */
export function hostedChatBlocked(): boolean {
  return current !== null && !canStartChat(current);
}

export function ownEnginesOpen(): boolean {
  return current !== null && accountPaid(current);
}

export function useOwnEnginesOpen(): boolean {
  const [open, setOpen] = useState(ownEnginesOpen);
  useEffect(() => subscribePaymentGate(() => setOpen(ownEnginesOpen())), []);
  return open;
}
