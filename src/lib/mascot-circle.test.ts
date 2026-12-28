import { describe, expect, it } from "vitest";

import { LINGQITU_COLORS } from "./mascot";
import { assignUniqueCircles, uniqueCircleColors } from "./mascot-circle";

describe("unique mascot circle colours", () => {
  it("gives every id a different circle, including when the named palette is exhausted", () => {
    const items = Array.from({ length: 16 }, (_, index) => ({
      id: `dot-${String(index).padStart(2, "0")}`,
      color: index % 2 === 0 ? "green" : "blue",
    }));
    const colors = uniqueCircleColors(items);
    const values = Object.values(colors);
    expect(values).toHaveLength(16);
    expect(new Set(values).size).toBe(16);
  });

  it("keeps a stored circle for the same id across a reload", () => {
    const items = [{ id: "atlas", color: "blue" }, { id: "bea", color: "blue" }];
    const first = assignUniqueCircles(items);
    const again = assignUniqueCircles(items, first);
    expect(again).toEqual(first);
    expect(first.atlas).not.toBe(first.bea);
  });

  it("does not give a newcomer a circle another id already wears", () => {
    const first = assignUniqueCircles([{ id: "atlas", color: "green" }]);
    const next = assignUniqueCircles(
      [{ id: "atlas", color: "green" }, { id: "bea", color: "green" }],
      first,
    );
    expect(next.atlas).toBe(first.atlas);
    expect(next.bea).not.toBe(next.atlas);
    expect(next.atlas).toBe(LINGQITU_COLORS.green.toLowerCase());
  });
});
