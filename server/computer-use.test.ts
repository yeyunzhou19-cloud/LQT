import { describe, expect, it } from "vitest";
import { parseComputerAction, runComputerUse, PASSWORD_TYPING_REFUSAL } from "./computer-use.ts";

describe("parseComputerAction", () => {
  it("turns a password keystroke into fill_login", () => {
    expect(parseComputerAction({ type: "type_text", text: "secret", password: true })).toEqual({ type: "fill_login" });
    expect(parseComputerAction({ type: "key_press", key: "a", password: true })).toEqual({ type: "fill_login" });
    expect(parseComputerAction({ type: "type_text", text: "hello", password: false })).toEqual({ type: "type_text", text: "hello" });
  });
});

describe("runComputerUse", () => {
  it("does not act when the decision is a password", async () => {
    const acted: string[] = [];
    const result = await runComputerUse({
      instruction: "sign in",
      observe: async () => ({ image: "frame" }),
      decide: async () => ({ type: "type_text", text: "secret", password: true }),
      act: async (name) => { acted.push(name); return { ok: true, text: "" }; },
    });
    expect(acted).toEqual([]);
    expect(result.ok).toBe(false);
    expect(result.text).toBe(PASSWORD_TYPING_REFUSAL);
  });

  it("performs a click with the existing tool and stops on done", async () => {
    const acted: string[] = [];
    let step = 0;
    const result = await runComputerUse({
      instruction: "press the button",
      observe: async () => ({ image: "frame" }),
      decide: async () => {
        step += 1;
        return step === 1 ? { type: "click", x: 2, y: 3, password: false } : { type: "done", summary: "pressed", password: false };
      },
      act: async (name) => { acted.push(name); return { ok: true, text: "clicked" }; },
    });
    expect(acted).toEqual(["click"]);
    expect(result).toMatchObject({ ok: true, text: "pressed", steps: 2 });
  });
});
