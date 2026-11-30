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

  it("keeps the pairing token on this computer and does not send it to the computer page", async () => {
    const storage = memory();
    const pairing = "c".repeat(43);
    const frameToken = "d".repeat(22);
    const seen: Array<{ url: string; body?: BodyInit | null }> = [];
    const local: Array<{ url: string; method?: string; body?: BodyInit | null }> = [];
    const frame = await openAccountComputerFrame({
      session: "a".repeat(64),
      payOrigin: "https://vgyryo.com",
      storage,
      fetchImpl: async (input, init) => {
        const url = String(input);
        seen.push({ url, body: init?.body });
        if (url.endsWith("/api/cloud/desktops")) {
          return new Response(JSON.stringify({ ok: true, desktop: { id: "dsk_" + "ab".repeat(8) }, token: pairing }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true, frame: { path: "/computer", token: frameToken } }), { status: 200 });
      },
      localFetch: async (input, init) => {
        local.push({ url: String(input), method: init?.method, body: init?.body });
        return new Response(JSON.stringify({ paired: true }), { status: 200 });
      },
    });
    expect(frame).toBe(`https://vgyryo.com/computer#${frameToken}`);
    expect(seen.map((row) => row.url)).toEqual([
      "https://vgyryo.com/api/cloud/desktops",
      "https://vgyryo.com/api/cloud/computer/open",
    ]);
    expect(JSON.stringify(seen)).not.toContain(pairing);
    expect(local).toEqual([{ url: "/api/lingqitu/desktop", method: "PUT", body: JSON.stringify({ token: pairing }) }]);
    expect(storage.getItem("lingqitu.desktopId")).toBe("dsk_" + "ab".repeat(8));
    expect(storage.getItem("lingqitu.desktopId")).not.toContain(pairing);
  });

  it("repairs once when this computer already has a desktop and no pairing token", async () => {
    const storage = memory();
    const oldId = "dsk_" + "ab".repeat(8);
    storage.setItem("lingqitu.desktopId", oldId);
    const pairing = "e".repeat(43);
    const nextId = "dsk_" + "ef".repeat(8);
    const frameToken = "f".repeat(22);
    const seen: Array<{ url: string; body?: BodyInit | null }> = [];
    const local: Array<{ url: string; method?: string; body?: BodyInit | null }> = [];
    const frame = await openAccountComputerFrame({
      session: "a".repeat(64),
      payOrigin: "https://vgyryo.com",
      storage,
      fetchImpl: async (input, init) => {
        const url = String(input);
        seen.push({ url, body: init?.body });
        if (url.endsWith("/repair")) {
          return new Response(JSON.stringify({ ok: true, desktop: { id: nextId }, token: pairing }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true, frame: { path: "/computer", token: frameToken } }), { status: 200 });
      },
      localFetch: async (input, init) => {
        local.push({ url: String(input), method: init?.method, body: init?.body });
        if (init?.method === "PUT") return new Response(JSON.stringify({ paired: true }), { status: 200 });
        return new Response(JSON.stringify({ paired: false }), { status: 200 });
      },
    });
    expect(frame).toBe(`https://vgyryo.com/computer#${frameToken}`);
    expect(seen.map((row) => row.url)).toEqual([
      `https://vgyryo.com/api/cloud/desktops/${oldId}/repair`,
      "https://vgyryo.com/api/cloud/computer/open",
    ]);
    expect(seen[1]?.body).toBe(JSON.stringify({ desktopId: nextId }));
    expect(JSON.stringify(seen)).not.toContain(pairing);
    expect(local).toEqual([
      { url: "/api/lingqitu/desktop", method: "GET", body: undefined },
      { url: "/api/lingqitu/desktop", method: "PUT", body: JSON.stringify({ token: pairing }) },
    ]);
    expect(storage.getItem("lingqitu.desktopId")).toBe(nextId);
  });

  it("does not rotate a desktop that already holds its pairing token", async () => {
    const storage = memory();
    const desktopId = "dsk_" + "cd".repeat(8);
    storage.setItem("lingqitu.desktopId", desktopId);
    const seen: string[] = [];
    const frame = await openAccountComputerFrame({
      session: "b".repeat(64),
      payOrigin: "https://vgyryo.com",
      storage,
      fetchImpl: async (input, init) => {
        seen.push(String(input));
        expect(init?.body).toBe(JSON.stringify({ desktopId }));
        return new Response(JSON.stringify({ ok: true, frame: { path: "/computer", token: "a".repeat(22) } }), { status: 200 });
      },
      localFetch: async () => new Response(JSON.stringify({ paired: true }), { status: 200 }),
    });
    expect(frame).toBe(`https://vgyryo.com/computer#${"a".repeat(22)}`);
    expect(seen).toEqual(["https://vgyryo.com/api/cloud/computer/open"]);
  });
});
