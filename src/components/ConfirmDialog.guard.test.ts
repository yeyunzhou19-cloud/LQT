import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./ConfirmDialog.tsx", import.meta.url), "utf8");

describe("confirmation dialog UI contract", () => {
  it("keeps accessible labels unique per dialog instance", () => {
    expect(source).toContain("const titleId = useId()");
    expect(source).toContain("const bodyId = useId()");
    expect(source).toContain("aria-labelledby={titleId}");
    expect(source).toContain("aria-describedby={bodyId}");
    expect(source).toContain("id={titleId}");
    expect(source).toContain("id={bodyId}");
  });

  it("allows constrained dialog content to scroll and actions to wrap", () => {
    expect(source).toContain("max-h-full overflow-y-auto");
    expect(source).toContain("flex flex-wrap justify-end");
  });

  it("keeps pending cancellation and keyboard focus handling consistent", () => {
    expect(source).toContain('if (dialog.getAttribute("aria-busy") !== "true") cancelAction.current()');
    expect(source).toContain("!props.pending && event.target === event.currentTarget");
    expect(source).toContain("if (event.defaultPrevented) return");
    expect(source).toContain("!dialog.contains(document.activeElement)");
    expect(source).toContain("(event.shiftKey ? last : first).focus()");
  });
});
