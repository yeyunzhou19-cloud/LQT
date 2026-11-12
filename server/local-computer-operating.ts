/** How long a screen action keeps the border up after the call that was allowed to run. */
export const LOCAL_COMPUTER_OPERATING_MS = 15_000;

let until = 0;

export function markLocalComputerOperating(now = Date.now(), ms = LOCAL_COMPUTER_OPERATING_MS): void {
  until = Math.max(until, now + ms);
}

export function localComputerOperating(now = Date.now()): boolean {
  return now < until;
}

export function stopLocalComputerOperating(): void {
  until = 0;
}
