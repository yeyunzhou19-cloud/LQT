export const LOCAL_SCREENSHOT_NOTICE = "操作这台电脑期间，这台电脑的屏幕截图会发给模型，用来决定下一步点哪里、输入什么。";
export const UNPAID_LOCAL = "购买后才能操作这台电脑。";

export interface LocalExecutionDecision {
  ok: boolean;
  paid: boolean;
  enabled: boolean;
  confirmed: boolean;
  notice: string;
  message?: string;
}

export function localExecutionDefault(): { enabled: false; confirmed: false } {
  return { enabled: false, confirmed: false };
}

export function decideLocalExecution(input: {
  paid?: boolean;
  enabled?: boolean;
  confirmed?: boolean;
  confirm?: boolean;
}): LocalExecutionDecision {
  const notice = LOCAL_SCREENSHOT_NOTICE;
  if (input.paid !== true) {
    return { ok: false, paid: false, enabled: false, confirmed: false, notice, message: UNPAID_LOCAL };
  }
  if (input.confirm === true) return { ok: true, paid: true, enabled: true, confirmed: true, notice };
  if (input.enabled === true && input.confirmed === true) {
    return { ok: true, paid: true, enabled: true, confirmed: true, notice };
  }
  return { ok: false, paid: true, enabled: false, confirmed: false, notice };
}
