/** A password box is filled only by fill_login. The model hears success or failure, never the keystrokes. */

export const PASSWORD_TYPING_REFUSAL =
  "This field is a password box. Do not type into it. Use fill_login in the browser; you only hear whether that worked.";

/** True for an input whose type or hints say it is a password, not a one-time code or a card number. */
export function isPasswordField(type: string, hints: ReadonlyArray<string | null | undefined>): boolean {
  if (type.toLowerCase() === "password") return true;
  const raw = hints.filter((hint): hint is string => typeof hint === "string" && hint.length > 0).join(" ").toLowerCase();
  if (/\b(?:current-password|new-password)\b/.test(raw)) return true;
  return /(?:^|[^a-z])(?:password|passwd)(?:[^a-z]|$)/.test(raw);
}

export function passwordTypingRefusal(type: string, hints: ReadonlyArray<string | null | undefined>): string | null {
  return isPasswordField(type, hints) ? PASSWORD_TYPING_REFUSAL : null;
}
