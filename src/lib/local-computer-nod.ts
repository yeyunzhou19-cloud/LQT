/** First nod before this desktop lets the agent use it. The flag stays on this computer. */

const KEY = "lingqitu.localComputerNod";

type Waiter = { resolve: (allowed: boolean) => void };

let waiter: Waiter | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function localComputerNodGiven(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function localComputerNodOpen(): boolean {
  return waiter !== null;
}

export function subscribeLocalComputerNod(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Resolves true when this desktop may be used. Shows the nod once. */
export function requestLocalComputerNod(): Promise<boolean> {
  if (localComputerNodGiven()) return Promise.resolve(true);
  if (waiter) {
    const current = waiter;
    return new Promise((resolve) => {
      const previous = current.resolve;
      current.resolve = (allowed) => {
        previous(allowed);
        resolve(allowed);
      };
    });
  }
  return new Promise((resolve) => {
    waiter = { resolve };
    notify();
  });
}

export function rememberLocalComputerNod(): void {
  try { localStorage.setItem(KEY, "1"); } catch { /* the dialog can be shown again */ }
}

export function answerLocalComputerNod(allowed: boolean): void {
  const current = waiter;
  waiter = null;
  notify();
  current?.resolve(allowed);
}
