import { describe, expect, it, vi } from "vitest";

import {
  LINGQITU_ALIPAY_RETURN_URL,
  LINGQITU_CHAT_URL,
  LINGQITU_CLIENT_URL,
  LINGQITU_PAY_SUCCESS_LINK,
  LINGQITU_US_ORIGIN,
  alipayPagePayUrl,
  fetchLingqituMe,
  fetchLingqituOrder,
  fetchLingqituPackages,
  lingqituCloudRunUrl,
  lingqituDirectChatUrl,
  lingqituHostedChatUrl,
  lingqituEndpoints,
  lingqituSessionToken,
  lingqituTaskUrl,
  lingqituChatBody,
  loginLingqitu,
  openLingqituTask,
  packageTurns,
  paymentsOpenFrom,
  readLingqituQuota,
  startLingqituCheckout,
  takeLingqituDelta,
} from "./lingqitu-service.ts";
import { publicHostError } from "./chat-completion-text.ts";

describe("灵启途 hosts", () => {
  it("splits Shenzhen account traffic from the US gateway, including the published local ports", () => {
    expect(lingqituEndpoints("vgyryo.com")).toEqual({ pay: "https://vgyryo.com", us: "https://us.vgyryo.com" });
    expect(lingqituEndpoints("localhost")).toEqual({ pay: "http://127.0.0.1:8787", us: "http://127.0.0.1:8788" });
    expect(LINGQITU_CHAT_URL).toBe("https://vgyryo.com/api/chat");
    expect(LINGQITU_CLIENT_URL).toBe("https://vgyryo.com/#client");
  });

  it("sends hosted chat only to the domestic origin and keeps the harness on the US host", () => {
    expect(lingqituHostedChatUrl("https://vgyryo.com")).toBe(LINGQITU_CHAT_URL);
    expect(lingqituHostedChatUrl("http://127.0.0.1:8787")).toBe("http://127.0.0.1:8787/api/chat");
    expect(() => lingqituHostedChatUrl(LINGQITU_US_ORIGIN)).toThrow(/国内/);
    expect(() => lingqituHostedChatUrl("https://api.openai.com")).toThrow(/国内/);
    expect(() => lingqituHostedChatUrl("http://127.0.0.1:8788")).toThrow(/国内/);
    expect(lingqituDirectChatUrl(LINGQITU_US_ORIGIN)).toBe("https://us.vgyryo.com/api/chat");
    expect(lingqituDirectChatUrl("http://127.0.0.1:8788")).toBe("http://127.0.0.1:8788/api/chat");
    expect(lingqituCloudRunUrl(LINGQITU_US_ORIGIN)).toBe("https://us.vgyryo.com/api/cloud/run");
    expect(() => lingqituDirectChatUrl("https://vgyryo.com")).toThrow(/美区/);
    expect(() => lingqituDirectChatUrl("https://us.vgyryo.com/chat/completions")).toThrow(/美区/);
    expect(LINGQITU_ALIPAY_RETURN_URL).toBe("https://vgyryo.com/app/");
    expect(LINGQITU_PAY_SUCCESS_LINK).toBe("lingqitu://pay/success");
    expect(alipayPagePayUrl("https://openapi.alipay.com/gateway.do?x=1")).toBe("https://openapi.alipay.com/gateway.do?x=1");
    expect(alipayPagePayUrl("http://openapi.alipay.com/gateway.do")).toBeNull();
    expect(alipayPagePayUrl("https://openapi.alipay.com/other")).toBeNull();
    expect(alipayPagePayUrl("https://evil.example/gateway.do")).toBeNull();
    expect(paymentsOpenFrom({ payments: true })).toBe(true);
    expect(paymentsOpenFrom({ payments: false })).toBe(false);
    expect(paymentsOpenFrom({})).toBe(false);
    expect(packageTurns("70.00")).toBe(70);
    expect(packageTurns("700.00")).toBe(700);
    expect(readLingqituQuota({ turns: 3, total: 0 })).toEqual({ turns: 3, total: 0 });
    expect(readLingqituQuota({ quota: { turns: 2, total: 70 } })).toEqual({ turns: 2, total: 70 });
    expect(readLingqituQuota({})).toEqual({});
    expect(publicHostError("insufficient_quota on openai gpt-4")).toBe("网络错误，稍后重试");
  });

  it("reads the public package catalog", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      ok: true,
      packages: [{ id: "p70", title: "灵启途套餐 70", amount: "70.00", currency: "CNY" }, { id: 1 }],
    })));
    await expect(fetchLingqituPackages(fetchImpl)).resolves.toEqual([
      { id: "p70", title: "灵启途套餐 70", amount: "70.00", currency: "CNY" },
    ]);
    expect(fetchImpl).toHaveBeenCalledWith("https://vgyryo.com/api/packages", { headers: { accept: "application/json" } });
  });

  it("accepts only the 64-hex session the web app stores", async () => {
    expect(lingqituSessionToken("A".repeat(64))).toHaveLength(64);
    expect(lingqituSessionToken("nope")).toBe("");
    const token = "ab".repeat(32);
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ok: true, token: token.toUpperCase() })));
    await expect(loginLingqitu("a@b.c", "secret", fetchImpl)).resolves.toEqual({ ok: true, token });
    expect(lingqituTaskUrl("task-1", "settle")).toBe("https://vgyryo.com/api/cloud/tasks/task-1/settle");
    expect(lingqituTaskUrl("task-1", "approve")).toBe("https://vgyryo.com/api/tasks/task-1/approve");
  });

  it("opens a Shenzhen task before posting the web app's chat body", async () => {
    const token = "ab".repeat(32);
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ok: true, task: { id: "task-9" }, pass: "pass-9" })));
    await expect(openLingqituTask("https://vgyryo.com", token, fetchImpl)).resolves.toEqual({
      ok: true, taskId: "task-9", pass: "pass-9",
    });
    expect(fetchImpl.mock.calls[0]).toEqual([expect.any(String), expect.objectContaining({ body: "{}" })]);
    const passless = vi.fn(async () => new Response(JSON.stringify({ ok: true, task: { id: "task-9" } })));
    await expect(openLingqituTask("https://vgyryo.com", token, passless)).resolves.toEqual({
      ok: false, message: "网络错误，稍后重试",
    });
    expect(JSON.parse(lingqituChatBody("pass-9", [{ role: "user", content: "hi" }], "task-9"))).toEqual({
      messages: [{ role: "user", content: "hi" }], pass: "pass-9", taskId: "task-9",
    });
    expect(takeLingqituDelta('data: {"choices":[{"delta":{"content":"你好"}}]}\n\n')).toBe("你好");
    expect(takeLingqituDelta("data: [DONE]")).toBe("");
  });

  it("places a signed-in order with the session bearer and does not create a clientId account", async () => {
    const token = "ab".repeat(32);
    const payUrl = "https://openapi.alipay.com/gateway.do?out_trade_no=o1";
    const fetchImpl = vi.fn(async (url: unknown, init?: RequestInit) => {
      expect(String(url)).toBe("https://vgyryo.com/api/orders");
      expect(JSON.parse(String(init?.body))).toEqual({ accountId: "user-1", packageId: "p70" });
      const headers = init?.headers as { authorization?: string };
      expect(headers.authorization).toBe(`Bearer ${token}`);
      return new Response(JSON.stringify({
        ok: true,
        order: { id: "o1", accountId: "user-1", packageId: "p70", amount: "70.00", currency: "CNY", subject: "灵启途套餐 70", status: "pending" },
        payUrl,
      }));
    });
    await expect(startLingqituCheckout("https://vgyryo.com", "p70", { token, accountId: "user-1" }, fetchImpl)).resolves.toEqual({
      ok: true, orderId: "o1", status: "pending", payUrl,
    });
    const omitted = vi.fn(async (_url: unknown, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({ packageId: "p1400" });
      return new Response(JSON.stringify({
        ok: true,
        order: { id: "o2", accountId: "user-1", packageId: "p1400", status: "pending" },
        payUrl,
      }));
    });
    await expect(startLingqituCheckout("https://vgyryo.com", "p1400", { token }, omitted)).resolves.toMatchObject({ ok: true, orderId: "o2" });
    const read = vi.fn(async (url: unknown, init?: RequestInit) => {
      expect(String(url)).toBe("https://vgyryo.com/api/orders/o1");
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${token}`);
      return new Response(JSON.stringify({ ok: true, order: { id: "o1", packageId: "p70", status: "pending" } }));
    });
    await expect(fetchLingqituOrder("https://vgyryo.com", "o1", token, read)).resolves.toMatchObject({ ok: true, order: { status: "pending" } });
    await expect(fetchLingqituOrder("https://vgyryo.com", "o1", "", read)).resolves.toEqual({ ok: false, message: "网络错误，稍后重试" });
    const me = vi.fn(async () => new Response(JSON.stringify({ ok: true, user: { id: "user-1", email: "a@b.c" } })));
    await expect(fetchLingqituMe("https://vgyryo.com", token, me)).resolves.toEqual({ ok: true, accountId: "user-1" });
  });

  it("keeps POST /api/accounts for a signed-out checkout only", async () => {
    const payUrl = "https://openapi.alipay.com/gateway.do?out_trade_no=o1";
    const fetchImpl = vi.fn(async (url: unknown, init?: RequestInit) => {
      const path = String(url);
      if (path.endsWith("/api/accounts")) return new Response(JSON.stringify({ ok: true, account: { id: "acc-1", createdAt: "2026-11-10T00:00:00.000Z" } }));
      expect(JSON.parse(String(init?.body))).toEqual({ accountId: "acc-1", packageId: "p70" });
      expect(new Headers(init?.headers).get("authorization")).toBeNull();
      return new Response(JSON.stringify({
        ok: true,
        order: { id: "o1", accountId: "acc-1", packageId: "p70", status: "pending" },
        payUrl,
      }));
    });
    await expect(startLingqituCheckout("https://vgyryo.com", "p70", { clientId: "desk_1" }, fetchImpl)).resolves.toMatchObject({ ok: true, orderId: "o1" });
    const missing = vi.fn(async (url: unknown) => new Response(JSON.stringify(
      String(url).endsWith("/api/accounts")
        ? { ok: true, account: { id: "acc-1" } }
        : { ok: true, order: { id: "o2", packageId: "p1400", status: "pending" } },
    )));
    await expect(startLingqituCheckout("https://vgyryo.com", "p1400", { clientId: "desk_1" }, missing)).resolves.toEqual({ ok: false, message: "网络错误，稍后重试" });
  });
});
