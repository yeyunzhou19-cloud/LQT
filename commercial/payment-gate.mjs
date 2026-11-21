/** An account is paid once quota has been granted. Checkout being closed does not grant it. */
export const UNPAID_CHAT = "还没有购买套餐，这次没有开始对话。";
export const UNPAID_ENGINE = "购买后才能接入自己的引擎。";
export const UNPAID_VIDEO = "还没有购买套餐，这次没有提交视频。";

export function accountPaid(user) {
  return Boolean(user && Number.isInteger(user.total) && user.total > 0);
}

export function canStartChat(user) {
  return accountPaid(user) && Number.isInteger(user.turns) && user.turns > 0;
}

export function canConnectOwnEngine(user) {
  return accountPaid(user);
}
