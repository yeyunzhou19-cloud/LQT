/** Stays off until a paid account confirms it. The notice in the reply is product copy, not a change to the terms or the privacy policy. */

export const LOCAL_SCREENSHOT_NOTICE = "操作这台电脑期间，这台电脑的屏幕截图会发给模型，用来决定下一步点哪里、输入什么。";
export const UNPAID_LOCAL = "购买后才能操作这台电脑。";

export function localExecutionDefault() {
  return { enabled: false, confirmed: false };
}

export function decideLocalExecution({ paid, enabled, confirmed, confirm }) {
  const notice = LOCAL_SCREENSHOT_NOTICE;
  if (paid !== true) {
    return { ok: false, paid: false, enabled: false, confirmed: false, notice, message: UNPAID_LOCAL };
  }
  if (confirm === true) return { ok: true, paid: true, enabled: true, confirmed: true, notice };
  if (enabled === true && confirmed === true) return { ok: true, paid: true, enabled: true, confirmed: true, notice };
  return { ok: false, paid: true, enabled: false, confirmed: false, notice };
}
