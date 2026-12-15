import { createElement, type EffectCallback, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fetchLingqituBoard } from "../../shared/lingqitu-service";
import { setLocale } from "@/lib/i18n";

const f = vi.hoisted(() => ({
  values: [] as unknown[],
  index: 0,
  effects: [] as EffectCallback[],
  session: "",
  board: null as null | { tasks: unknown[]; quota: { turns?: number; total?: number }; paid: boolean },
  failBoard: false,
}));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useState: (initial: unknown) => {
    const index = f.index++;
    if (!(index in f.values)) f.values[index] = initial;
    return [f.values[index], (next: unknown) => { f.values[index] = typeof next === "function" ? (next as (value: unknown) => unknown)(f.values[index]) : next; }];
  },
  useRef: (initial: unknown) => {
    const index = f.index++;
    if (!(index in f.values)) f.values[index] = { current: initial };
    return f.values[index];
  },
  useEffect: (effect: EffectCallback) => { f.effects.push(effect); },
}));
vi.mock("../../shared/lingqitu-service", async (original) => ({
  ...await original<typeof import("../../shared/lingqitu-service")>(),
  fetchLingqituBoard: vi.fn(async () => {
    if (f.failBoard) throw new Error("network down");
    return f.board;
  }),
}));
vi.mock("@/lib/lingqitu-chat", () => ({
  completeLingqituChat: vi.fn(),
  loadLingqituArchive: vi.fn(async () => null),
  handLingqituSessionToServer: vi.fn(),
  lingqituPayOrigin: () => "http://127.0.0.1:8787",
  readLingqituClientId: () => "",
  readLingqituEmail: () => "person@example.test",
  readLingqituOrder: () => "",
  readLingqituSession: () => f.session,
  readLingqituUserId: () => "acct_fixture",
  rememberLingqituEmail: vi.fn(),
  rememberLingqituOrder: vi.fn(),
  rememberLingqituSession: vi.fn(),
  rememberLingqituUserId: vi.fn(),
  signOutOfLingqitu: vi.fn(async () => undefined),
}));
vi.mock("@/lib/account-screen", () => ({
  readAccountDesktopId: () => "",
  rememberAccountDesktopId: vi.fn(),
}));
vi.mock("@/lib/chat-payment-gate", () => ({
  chatAccountUnpaid: () => false,
  hostedChatBlocked: () => false,
  notePaymentGate: vi.fn(),
  paymentGateAnswered: () => true,
  paymentGateSnapshot: () => null,
  resetPaymentGate: vi.fn(),
  subscribePaymentGate: () => () => undefined,
}));
vi.mock("@/lib/local-execution-session", () => ({ localExecutionSessionAction: () => "wait" }));
vi.mock("./LingqituQuotaNotice", () => ({ LINGQITU_PAID: "lingqitu-paid", LINGQITU_QUOTA_CHANGED: "lingqitu-quota-changed" }));

import { LingqituAccountPanel } from "./LingqituAccount";

const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

function render(): string {
  f.index = 0;
  f.effects = [];
  let tree: ReactNode;
  function Capture() {
    tree = LingqituAccountPanel();
    return tree as ReturnType<typeof createElement>;
  }
  const html = renderToStaticMarkup(createElement(Capture));
  void tree;
  return html;
}

/** Runs the panel's mounted effects (the payment watch cleanup and the quota load), then flushes fetches. */
async function mounted() {
  for (const effect of f.effects) void effect();
  await flush();
}

beforeEach(() => {
  f.values = [];
  f.index = 0;
  f.effects = [];
  f.session = "a".repeat(64);
  f.board = null;
  f.failBoard = false;
  setLocale("zh");
  vi.stubGlobal("fetch", vi.fn(async () => ({ json: async () => ({ packages: [] }) })));
  vi.stubGlobal("window", {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
    ogb: undefined,
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  setLocale("en");
});

describe("desktop account quota display", () => {
  it("shows the reported balance and purchased points without estimating consumption", async () => {
    f.board = { tasks: [], quota: { turns: 40, total: 70 }, paid: true };
    render();
    await mounted();
    const html = render();
    expect(html).toContain('data-lingqitu-quota-state="ready"');
    expect(html).toContain(">40<");
    expect(html).toContain("累计购买额度 70 点。");
    expect(html).not.toContain("已使用");
    expect(html).not.toContain("正在读取额度");
    expect(html).not.toContain("网络异常");
  });

  it("distinguishes a zero balance from every other state", async () => {
    f.board = { tasks: [], quota: { turns: 0, total: 70 }, paid: true };
    render();
    await mounted();
    const html = render();
    expect(html).toContain(">0<");
    expect(html).toContain("还没有可用额度。购买尚未开放。");
    expect(html).toContain("累计购买额度 70 点。");
    expect(html).not.toContain("暂不可用");
  });

  it("says the balance is unavailable when the board answers without one", async () => {
    f.board = { tasks: [], quota: {}, paid: false };
    render();
    await mounted();
    const html = render();
    expect(html).toContain(">–<");
    expect(html).toContain("剩余额度暂不可用");
    expect(html).not.toContain("还没有可用额度");
    expect(html).not.toContain("网络异常");
  });

  it("says it is still reading before the board answers, and never shows a zero", async () => {
    render();
    const html = render();
    expect(html).toContain('data-lingqitu-quota-state="loading"');
    expect(html).toContain("正在读取额度…");
    expect(html).not.toContain(">0<");
  });

  it("says the read failed on a network error instead of showing a balance", async () => {
    f.failBoard = true;
    render();
    await mounted();
    const html = render();
    expect(html).toContain('data-lingqitu-quota-state="error"');
    expect(html).toContain("网络异常，暂时读不到额度。");
    expect(html).not.toContain(">0<");
    expect(html).not.toContain("还没有可用额度");
  });

  it("drops the previous account's balance as soon as the session changes", async () => {
    f.board = { tasks: [], quota: { turns: 40, total: 70 }, paid: true };
    render();
    await mounted();
    expect(render()).toContain(">40<");
    f.session = "b".repeat(64);
    f.board = { tasks: [], quota: { turns: 5, total: 70 }, paid: true };
    expect(render()).not.toContain(">40<");
    for (const effect of f.effects) void effect();
    const mid = render();
    expect(mid).not.toContain(">40<");
    expect(mid).toContain("正在读取额度");
    await flush();
    const html = render();
    expect(html).toContain(">5<");
    expect(html).not.toContain(">40<");
  });

  it("ignores an old account response that arrives after the new balance", async () => {
    let respond!: (board: Awaited<ReturnType<typeof fetchLingqituBoard>>) => void;
    vi.mocked(fetchLingqituBoard).mockReturnValueOnce(new Promise((resolve) => { respond = resolve; }));
    render();
    await mounted();

    f.session = "b".repeat(64);
    f.board = { tasks: [], quota: { turns: 5, total: 70 }, paid: true };
    render();
    await mounted();
    expect(render()).toContain(">5<");

    respond({ tasks: [], quota: { turns: 40, total: 70 }, paid: true });
    await flush();
    const html = render();
    expect(html).toContain(">5<");
    expect(html).not.toContain(">40<");
  });
});
