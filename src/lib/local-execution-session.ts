import { accountPaid, type PaymentAccount } from "../../shared/payment-gate";

export type LocalExecutionSessionAction = "resume" | "halt" | "wait";

/** A later launch resumes only for a signed-in paid session. A signed-out or unpaid session stops local control.
 * The account service has not answered yet: wait, unless this page already resumed and the re-read failed. */
export function localExecutionSessionAction(input: {
  session: string;
  account: PaymentAccount | null;
  resumedThisPage: boolean;
}): LocalExecutionSessionAction {
  if (!input.session) return "halt";
  if (input.account === null) return input.resumedThisPage ? "halt" : "wait";
  if (!accountPaid(input.account)) return "halt";
  return "resume";
}
