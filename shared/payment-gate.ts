/** A granted total is the paid path. A client `paid` flag alone is not. */
export const UNPAID_ENGINE = "购买后才能接入自己的引擎。";

export interface PaymentAccount {
  paid?: boolean;
  turns?: number;
  total?: number;
}

export function accountPaid(account: PaymentAccount | null | undefined): boolean {
  return typeof account?.total === "number" && account.total > 0;
}

export function canStartChat(account: PaymentAccount | null | undefined): boolean {
  return accountPaid(account) && typeof account?.turns === "number" && account.turns > 0;
}

export function canConnectOwnEngine(account: PaymentAccount | null | undefined): boolean {
  return accountPaid(account);
}

/** Visitors, and signed-in accounts that have never been granted quota, see purchase guidance. */
export function showPurchaseGuidance(signedIn: boolean, account: PaymentAccount | null | undefined): boolean {
  if (!signedIn) return true;
  return !accountPaid(account);
}

/** Own-engine settings stay in `hidden` until the account is paid. */
export function settingsHiddenUntilPaid<T extends string>(paid: boolean, hidden: ReadonlySet<T>, ownEngine: ReadonlySet<T>): ReadonlySet<T> {
  if (!paid) return hidden;
  return new Set([...hidden].filter((id) => !ownEngine.has(id)));
}
