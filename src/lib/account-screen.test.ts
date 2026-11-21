import { describe, expect, it } from "vitest";

import { accountComputerFrame } from "../../shared/account-computer";
import { openAccountComputerFrame } from "./account-screen";

const memory = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
};

describe("account computer frame", () => {
  it("keeps a direct US picture and drops Shenzhen, a fly home, and a model route", () => {
    const pass = "signed-pass";
    expect(accountComputerFrame(`https://203.0.113.10:6901/#${pass}`)).toBe(`https://203.0.113.10:6901/#${pass}`);
    expect(accountComputerFrame("https://vgyryo.com/computer#signed-pass")).toBe("https://vgyryo.com/computer#signed-pass");
    expect(accountComputerFrame("http://127.0.0.1:8787/computer#signed-pass")).toBe("http://127.0.0.1:8787/computer#signed-pass");
    expect(accountComputerFrame("https://vgyryo.com/v1/computer/desktop#signed-pass")).toBeNull();
    expect(accountComputerFrame("https://lingqitu-u-1.fly.dev/#signed-pass")).toBeNull();
    expect(accountComputerFrame("https://us.vgyryo.com/v1/computer/desktop#signed-pass")).toBeNull();
    expect(accountComputerFrame("https://203.0.113.10:6901/")).toBeNull();
  });

  it("does not ask the US host to boot when the balance is empty", async () => {
    const seen: string[] = [];
    const storage = memory();
    const frame = await openAccountComputerFrame({
      session: "a".repeat(64),
      payOrigin: "https://vgyryo.com",
      usOrigin: "https://us.vgyryo.com",
      storage,
      fetchImpl: async (input) => {
        const url = String(input);
        seen.push(url);
        if (url.endsWith("/api/cloud/desktops")) {
          return new Response(JSON.stringify({ ok: true, desktop: { id: "dsk_" + "ab".repeat(8) } }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: false }), { status: 402 });
      },
    });
    expect(frame).toBeNull();
    expect(seen).toEqual(["https://vgyryo.com/api/cloud/desktops", "https://vgyryo.com/api/cloud/computer/open"]);
  });

  it("loads the domestic computer page and does not call the US desktop route", async () => {
    const storage = memory();
    storage.setItem("lingqitu.desktopId", "dsk_" + "cd".repeat(8));
    const seen: string[] = [];
    const token = "a".repeat(22);
    const frame = await openAccountComputerFrame({
      session: "b".repeat(64),
      payOrigin: "https://vgyryo.com",
      usOrigin: "https://us.vgyryo.com",
      storage,
      fetchImpl: async (input) => {
        const url = String(input);
        seen.push(url);
        expect(url.includes("us.vgyryo.com")).toBe(false);
        expect(url.includes("/v1/computer/desktop")).toBe(false);
        return new Response(JSON.stringify({ ok: true, frame: { path: "/computer", token } }), { status: 200 });
      },
    });
    expect(frame).toBe(`https://vgyryo.com/computer#${token}`);
    expect(seen).toEqual(["https://vgyryo.com/api/cloud/computer/open"]);
  });
});
