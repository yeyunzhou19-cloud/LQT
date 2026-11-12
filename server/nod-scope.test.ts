import { describe, expect, it } from "vitest";
import { nodCategory, nodDetail } from "./nod-scope.ts";

describe("nodCategory", () => {
  it("names spend, outbound, and delete, and leaves other work alone", () => {
    expect(nodCategory("STRIPE_CREATE_REFUND")).toBe("spend");
    expect(nodCategory("GMAIL_SEND_EMAIL")).toBe("outbound");
    expect(nodCategory("Bash", "rm -rf build")).toBe("delete");
    expect(nodCategory("FILES_DELETE_FILE")).toBe("delete");
    expect(nodCategory("Bash", "ls notes")).toBeNull();
  });

  it("keeps the command text out of the category value", () => {
    expect(nodDetail("rm the notes", { command: "rm notes.txt" })).toContain("rm notes.txt");
    expect(nodCategory("Bash", nodDetail("rm the notes", { command: "rm notes.txt" }))).toBe("delete");
  });
});
