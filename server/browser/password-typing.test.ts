import { describe, expect, it } from "vitest";
import { isPasswordField, passwordTypingRefusal } from "./password-typing.ts";

describe("password fields", () => {
  it("matches a password box and leaves a one-time code alone", () => {
    expect(isPasswordField("password", [])).toBe(true);
    expect(isPasswordField("text", ["current-password"])).toBe(true);
    expect(isPasswordField("text", ["one-time-code"])).toBe(false);
    expect(isPasswordField("text", ["card number"])).toBe(false);
    expect(passwordTypingRefusal("password", [])).toContain("fill_login");
    expect(passwordTypingRefusal("text", ["email"])).toBeNull();
  });
});
