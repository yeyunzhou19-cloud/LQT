import { describe, expect, it } from "vitest";
import { recordShenzhenNod } from "./shenzhen-approval.ts";

describe("recordShenzhenNod", () => {
  it("posts only the category", async () => {
    const seen: Array<{ url: string; body: string; authorization: string }> = [];
    recordShenzhenNod("delete", {
      origin: "http://127.0.0.1:9",
      session: () => "session-token",
      fetch: async (url, init) => {
        seen.push({
          url: String(url),
          body: String(init?.body),
          authorization: String(new Headers(init?.headers).get("authorization")),
        });
        return new Response("{}", { status: 200 });
      },
    });
    await Promise.resolve();
    expect(seen).toEqual([{
      url: "http://127.0.0.1:9/api/approvals",
      body: JSON.stringify({ category: "delete", confirm: true }),
      authorization: "Bearer session-token",
    }]);
  });

  it("sends nothing without a session", async () => {
    let called = false;
    recordShenzhenNod("spend", { session: () => "", fetch: async () => { called = true; return new Response(); } });
    await Promise.resolve();
    expect(called).toBe(false);
  });
});
