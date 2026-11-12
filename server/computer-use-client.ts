/** Asks the US runtime what to do with one screenshot. The computer tools on the machine perform the action. */

import { LINGQITU_SITE_ORIGIN, LINGQITU_US_ORIGIN } from "../shared/lingqitu-service.ts";
import { setComputerUseDecider, type ComputerUseStep } from "./computer-use.ts";
import { createLingqituPasses } from "./drivers/lingqitu.ts";
import { lingqituSession } from "./lingqitu-session.ts";

const SCREEN_NOT_DECIDED = "看屏幕的决定还没有接上。这一步没有点击，也没有打字。";

export function installComputerUseDecider(env: NodeJS.ProcessEnv = process.env): void {
  const pay = env.LINGQITU_PAY_ORIGIN || LINGQITU_SITE_ORIGIN;
  const us = env.LINGQITU_US_ORIGIN || LINGQITU_US_ORIGIN;
  const passes = createLingqituPasses(pay, lingqituSession);
  setComputerUseDecider(async (step: ComputerUseStep) => {
    const pass = await passes.next(undefined);
    const response = await fetch(`${us}/v1/computer-use`, {
      method: "POST",
      headers: { authorization: `Bearer ${pass}`, "content-type": "application/json" },
      body: JSON.stringify({ instruction: step.instruction, image: step.image }),
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error(SCREEN_NOT_DECIDED);
    const body = await response.json() as { action?: unknown };
    return body.action;
  });
}
