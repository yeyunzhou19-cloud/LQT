import { describe, expect, it, vi } from "vitest";
import { isOwnEngineConnect, payOriginForGate, unpaidOwnEngineRefusal } from "./own-engine-gate.ts";

describe("own-engine connect gate", () => {
  it("names the writes that connect an engine and leaves reads alone", () => {
    expect(isOwnEngineConnect("POST", "/api/instances/claude-endpoint")).toBe(true);
    expect(isOwnEngineConnect("POST", "/api/instances/codex-endpoint")).toBe(true);
    expect(isOwnEngineConnect("POST", "/api/instances/openai-compat")).toBe(true);
    expect(isOwnEngineConnect("POST", "/api/instances/claude-accounts")).toBe(true);
    expect(isOwnEngineConnect("PATCH", "/api/instances/claude-endpoint-1/claude-endpoint")).toBe(true);
    expect(isOwnEngineConnect("POST", "/api/instances/claude/auth/start")).toBe(true);
    expect(isOwnEngineConnect("POST", "/api/instances/claude/auth/complete")).toBe(true);
    expect(isOwnEngineConnect("POST", "/api/instances/codex/install")).toBe(true);
    expect(isOwnEngineConnect("GET", "/api/instances")).toBe(false);
    expect(isOwnEngineConnect("POST", "/api/instances/claude/check")).toBe(false);
    expect(isOwnEngineConnect("POST", "/api/instances/claude/auth/cancel")).toBe(false);
    expect(isOwnEngineConnect("POST", "/api/instances/claude/auth/sign-out")).toBe(false);
  });

  it("allows a computer with no Shenzhen session", async () => {
    const fetchImpl = vi.fn();
    expect(await unpaidOwnEngineRefusal({ session: "", fetchImpl })).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses a signed-in session even when the account service marks it paid", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, paid: false, allowed: false }), { status: 403 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, paid: true, allowed: false }), { status: 403 }));
    const refused = await unpaidOwnEngineRefusal({ session: "ab".repeat(32), origin: "http://127.0.0.1:8787", fetchImpl });
    expect(refused).toEqual({ status: 402, body: { error: "灵启途使用公司提供的模型，不能接入自己的引擎。" } });
    expect(await unpaidOwnEngineRefusal({ session: "ab".repeat(32), origin: "http://127.0.0.1:8787", fetchImpl })).toEqual(refused);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe("http://127.0.0.1:8787/api/cloud/engines");
  });

  it("refuses when the account service is unreachable", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new Error("offline"));
    expect(await unpaidOwnEngineRefusal({ session: "ab".repeat(32), origin: "http://127.0.0.1:8787", fetchImpl })).toEqual({
      status: 402,
      body: { error: "灵启途使用公司提供的模型，不能接入自己的引擎。" },
    });
  });

  it("only accepts the live host and the local sidecar as the account origin", () => {
    expect(payOriginForGate({})).toBe("https://vgyryo.com");
    expect(payOriginForGate({ LINGQITU_PAY_ORIGIN: "http://127.0.0.1:8787" })).toBe("http://127.0.0.1:8787");
    expect(payOriginForGate({ LINGQITU_PAY_ORIGIN: "https://evil.example" })).toBe("https://vgyryo.com");
  });
});
