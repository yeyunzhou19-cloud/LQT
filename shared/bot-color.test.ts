import { describe, expect, it } from "vitest";

import { BOT_COLOR_FILL, botBodyFill, STARTER_DOT_COLORS, uniqueDotLook } from "./bot-color.ts";

describe("unique Dot body colours", () => {
  it("gives each new Dot a starter colour no other bot wears", () => {
    const first = uniqueDotLook([], () => 0);
    const second = uniqueDotLook([first], () => 0);
    expect(STARTER_DOT_COLORS).toContain(first.color);
    expect(second.color).not.toBe(first.color);
    expect(first.bodyColor).toBeUndefined();
    expect(botBodyFill(first)).not.toBe(botBodyFill(second));
  });

  it("keeps a Dot's assigned fill stable from its stored colour", () => {
    const look = uniqueDotLook([{ color: "green" }], () => 0.4);
    expect(botBodyFill(look)).toBe(look.bodyColor ?? BOT_COLOR_FILL[look.color]);
    expect(botBodyFill(look)).toBe(botBodyFill({ ...look }));
  });

  it("does not reuse a fill after the starter palette is gone", () => {
    const worn = STARTER_DOT_COLORS.map((color) => ({ color }));
    const extra = uniqueDotLook(worn, () => 0.2);
    expect(extra.bodyColor).toMatch(/^#[0-9A-F]{6}$/);
    expect(worn.map((bot) => BOT_COLOR_FILL[bot.color].toUpperCase())).not.toContain(extra.bodyColor);
    const next = uniqueDotLook([...worn, extra], () => 0.8);
    expect(next.bodyColor).not.toBe(extra.bodyColor);
    expect(botBodyFill(next)).not.toBe(botBodyFill(extra));
  });

  it("keeps assigning unused fills as more Dots are created", () => {
    const bots: Array<{ color: (typeof STARTER_DOT_COLORS)[number]; bodyColor?: string }> = [];
    for (let index = 0; index < STARTER_DOT_COLORS.length + 4; index += 1) {
      const look = uniqueDotLook(bots, () => (index % 10) / 10);
      bots.push(look);
    }
    expect(new Set(bots.map((bot) => botBodyFill(bot))).size).toBe(bots.length);
  });
});
