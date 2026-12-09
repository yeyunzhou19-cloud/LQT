import { describe, expect, it } from "vitest";
import { localComputerOperating, markLocalComputerOperating, stopLocalComputerOperating } from "./local-computer-operating.ts";

describe("local computer operating", () => {
  it("stays on until it is stopped", () => {
    stopLocalComputerOperating();
    expect(localComputerOperating()).toBe(false);
    markLocalComputerOperating(1_000, 500);
    expect(localComputerOperating(1_200)).toBe(true);
    stopLocalComputerOperating();
    expect(localComputerOperating(1_200)).toBe(false);
  });
});
