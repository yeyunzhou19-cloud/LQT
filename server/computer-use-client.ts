/** Asks the domestic model what to do with one screenshot. The computer tools on the machine perform the action. */

import { domesticComputerAction } from "../commercial/lk666-desktop.mjs";
import { LINGQITU_SITE_ORIGIN } from "../shared/lingqitu-service.ts";
import { setComputerUseDecider, type ComputerUseStep } from "./computer-use.ts";
import { createLingqituPasses } from "./drivers/lingqitu.ts";
import { lingqituSession } from "./lingqitu-session.ts";

const SCREEN_NOT_DECIDED = "看屏幕的决定还没有接上。这一步没有点击，也没有打字。";

export function installComputerUseDecider(env: NodeJS.ProcessEnv = process.env): void {
  const pay = env.LINGQITU_PAY_ORIGIN || LINGQITU_SITE_ORIGIN;
  const passes = createLingqituPasses(pay, lingqituSession);
  setComputerUseDecider(async (step: ComputerUseStep) => {
    await passes.next(undefined);
    const action = await domesticComputerAction(step, env);
    if (!action || typeof action !== "object") throw new Error(SCREEN_NOT_DECIDED);
    return action;
  });
}
