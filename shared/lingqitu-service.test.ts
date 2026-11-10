import { describe, expect, it, vi } from "vitest";

import {
  LINGQITU_ALIPAY_RETURN_URL,
  LINGQITU_CHAT_URL,
  LINGQITU_CLIENT_URL,
  LINGQITU_PAY_SUCCESS_LINK,
  LINGQITU_US_ORIGIN,
  alipayPagePayUrl,
  fetchLingqituOrder,
  fetchLingqituPackages,
  lingqituCloudRunUrl,
  lingqituDirectChatUrl,
  lingqituEndpoints,
  lingqituSessionToken,
  lingqituTaskUrl,
  lingqituChatBody,
  loginLingqitu,
  openLingqituTask,
  packageTurns,
  readLingqituQuota,
  startLingqituCheckout,
  takeLingqituDelta,
} from "./lingqitu-service.ts";
import { publicHostError } from "./chat-completion-text.ts";

describe("灵启途 hosts", () => {
  it("splits Shenzhen account traffic from the US gateway, including the published local ports", () => {
    expect(lingqituEndpoints("vgyryo.com")).toEqual({ pay: "https://vgyryo.com", us: "https://us.vgyryo.com" });
    expect(lingqituEndpoints("localhost")).toEqual({ pay: "http://127.0.0.1:8787", us: "http://127.0.0.1:8788" });
    expect(LINGQITU_CHAT_URL).toBe(`${LINGQITU_US_ORIGIN}/api/chat`);
    expect(LINGQITU_CLIENT_URL).toBe("https://vgyryo.com/#client");
  });

  it("sends the model stream only to the US host and does not invent a charge", () => {
    expect(lingqituDirectChatUrl(LINGQITU_US_ORIGIN)).toBe(LINGQITU_CHAT_URL);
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
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ok: true, task: { id: "task-9" } })));
    await expect(openLingqituTask("https://vgyryo.com", token, [{ role: "user", content: "hi" }], fetchImpl)).resolves.toEqual({
      ok: true, taskId: "task-9",
    });
    expect(JSON.parse(lingqituChatBody(token, [{ role: "user", content: "hi" }], "task-9"))).toEqual({
      messages: [{ role: "user", content: "hi" }], token, taskId: "task-9",
    });
    expect(takeLingqituDelta('data: {"choices":[{"delta":{"content":"你好"}}]}\n\n')).toBe("你好");
    expect(takeLingqituDelta("data: [DONE]")).toBe("");
  });

  it("places an order on the account from POST /api/accounts and opens only an Alipay page-pay URL", async () => {
    const payUrl = "https://openapi.alipay.com/gateway.do?out_trade_no=o1";
    const fetchImpl = vi.fn(async (url: unknown, init?: RequestInit) => {
      const path = String(url);
      if (path.endsWith("/api/accounts")) {
        expect(JSON.parse(String(init?.body))).toEqual({ clientId: "desk_1" });
        return new Response(JSON.stringify({ ok: true, account: { id: "acc-1", createdAt: "2026-11-10T00:00:00.000Z" } }));
      }
      if (path.endsWith("/api/orders")) {
        expect(JSON.parse(String(init?.body))).toEqual({ accountId: "acc-1", packageId: "p70" });
        expect(init?.headers && "authorization" in (init.headers as object)).toBe(false);
        return new Response(JSON.stringify({
          ok: true,
          order: { id: "o1", accountId: "acc-1", packageId: "p70", amount: "70.00", currency: "CNY", subject: "灵启途套餐 70", status: "pending" },
          payUrl,
        }));
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    });
    await expect(startLingqituCheckout("https://vgyryo.com", "p70", "desk_1", fetchImpl)).resolves.toEqual({
      ok: true, orderId: "o1", status: "pending", payUrl,
    });
    const missing = vi.fn(async (url: unknown) => new Response(JSON.stringify(
      String(url).endsWith("/api/accounts")
        ? { ok: true, account: { id: "acc-1" } }
        : { ok: true, order: { id: "o2", packageId: "p99", status: "pending" } },
    )));
    await expect(startLingqituCheckout("https://vgyryo.com", "p99", "desk_1", missing)).resolves.toEqual({ ok: false, message: "网络错误，稍后重试" });
    const pending = vi.fn(async () => new Response(JSON.stringify({ ok: true, order: { id: "o1", packageId: "p70", status: "pending" } })));
    await expect(fetchLingqituOrder("https://vgyryo.com", "o1", pending)).resolves.toMatchObject({ ok: true, order: { status: "pending" } });
  });
});
