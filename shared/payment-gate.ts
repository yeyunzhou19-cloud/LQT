/** A granted total is the paid path. A client `paid` flag alone is not. */
export const UNPAID_ENGINE = "灵启途使用公司提供的模型，不能接入自己的引擎。";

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

/** Payment does not make a user's own engine a commercial option. */
export function canConnectOwnEngine(account: PaymentAccount | null | undefined): boolean {
  void account;
  return false;
}

/** Visitors, and signed-in accounts that have never been granted quota, see purchase guidance. */
export function showPurchaseGuidance(signedIn: boolean, account: PaymentAccount | null | undefined): boolean {
  if (!signedIn) return true;
  return !accountPaid(account);
}

/** Own-engine settings stay hidden. Payment does not reveal them. */
export function settingsHiddenUntilPaid<T extends string>(paid: boolean, hidden: ReadonlySet<T>, ownEngine: ReadonlySet<T>): ReadonlySet<T> {
  void paid;
  void ownEngine;
  return hidden;
}
