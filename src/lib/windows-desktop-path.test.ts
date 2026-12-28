// @ts-nocheck
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { credit, handleDomesticChat, handlePay } from "../../commercial/pay/server.mjs";
import { PHASE1_UNSIGNED_INSTALLER } from "../../electron/windows-phase.mjs";
import { UNPAID_LOCAL } from "../../shared/local-execution";
import { openAccountComputerFrame } from "./account-screen";
import { effectiveLanguage } from "./language-preference";
import { completeLingqituChat } from "./lingqitu-chat";
import { allowLocalExecutionTurnOn } from "./local-execution";

const PAY = "http://127.0.0.1:8787";
const CHAT_KEY = "fixture-lk666-key";
const CHAT_ENV = { LINGQITU_LK666_KEY: CHAT_KEY };

function signUp(email: string) {
  const asked = handlePay("POST", "/api/auth/email-code", { email, purpose: "register" }, "", Date.now(), { mail: true });
  const code = asked.mail.text.match(/验证码：(\d{6})/)?.[1] ?? "";
  return handlePay("POST", "/api/auth/register", { email, password: "long-enough", code, agreed: true }, "");
}

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

it("keeps Chinese as the Windows desktop default and leaves the other desktops alone", () => {
  expect(effectiveLanguage(null, "en-US", "win32")).toBe("zh");
  expect(effectiveLanguage(null, undefined, "win32")).toBe("zh");
  expect(effectiveLanguage("", "en-US", "win32")).toBe("");
  expect(effectiveLanguage("de", "zh", "win32")).toBe("de");
  expect(effectiveLanguage(null, "fr", "darwin")).toBe("fr");
  expect(effectiveLanguage(null, undefined, "linux")).toBe("");
});

it("states the unsigned phase-1 installer in the app catalogs and leaves the official download button", () => {
  const zh = JSON.parse(readFileSync(new URL("../locales/zh.json", import.meta.url), "utf8"));
  const en = JSON.parse(readFileSync(new URL("../locales/en.json", import.meta.url), "utf8"));
  expect(zh["settings.updates.unsigned"]).toBe(PHASE1_UNSIGNED_INSTALLER);
  expect(en["settings.updates.unsigned"]).toBe("The phase-1 Windows installer may be unsigned. Windows may say the publisher is unknown.");
  const home = readFileSync(new URL("../../site/index.html", import.meta.url), "utf8");
  expect(home).toContain('href="https://vgyryo.com/packages/lingqitu-0.1.152-setup.exe"');
  expect(home).toContain("版本 0.1.152");
  expect(home).toContain(">下载 Windows 版<");
  const pay = readFileSync(new URL("../../commercial/pay/server.mjs", import.meta.url), "utf8");
  expect(pay).toContain("const PAYMENTS_OPEN = false;");
  expect(handlePay("GET", "/api/packages", {}, "").body.payments).toBe(false);
  const us = readFileSync(new URL("../../commercial/us/server.mjs", import.meta.url), "utf8");
  expect(us).toContain("export async function completeWithOpenAI");
  expect(us).toContain("export async function startUsServer");
});

it("lets a paid Windows desktop finish one company chat, open the domestic computer, and turn on this computer only after the gates", async () => {
  const created = signUp("windows-phase1@b.c");
  const token = created.body.token;
  const authorization = `Bearer ${token}`;
  const storage = memoryStorage();
  storage.setItem("lingqitu.session", token);
  const upstream: string[] = [];
  const lk666 = async (url: unknown) => {
    const href = String(url);
    upstream.push(href);
    const host = new URL(href).hostname;
    expect(host === "api.openai.com" || host === "us.vgyryo.com" || host === "vgyryo.com").toBe(false);
    return { ok: true, status: 200, text: async () => JSON.stringify({ content: [{ type: "text", text: "先做这一件。" }] }) };
  };
  const clientCalls: string[] = [];
  let issuedPairingToken = "";
  let localPairingHeld = false;
  const localFetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url !== "/api/lingqitu/desktop") return new Response(null, { status: 404 });
    if (init?.method === "GET") return Response.json({ paired: localPairingHeld });
    if (init?.method !== "PUT") return new Response(null, { status: 405 });
    localPairingHeld = !!issuedPairingToken && JSON.parse(String(init.body)).token === issuedPairingToken;
    return Response.json({ paired: localPairingHeld }, { status: localPairingHeld ? 200 : 400 });
  });
  const fetchImpl = async (url: unknown, init?: RequestInit) => {
    const href = String(url);
    clientCalls.push(href);
    const parsed = new URL(href);
    expect(parsed.hostname).toBe("127.0.0.1");
    expect(parsed.port).toBe("8787");
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" && init.body ? JSON.parse(init.body) : {};
    const auth = new Headers(init?.headers).get("authorization") ?? "";
    if (parsed.pathname === "/api/chat" || parsed.pathname.startsWith("/api/conversations")) {
      const result = await handleDomesticChat(method, parsed.pathname, body, auth, Date.now(), { env: CHAT_ENV, fetchImpl: lk666 });
      expect(JSON.stringify(result.body).includes(CHAT_KEY)).toBe(false);
      expect(JSON.stringify(result.body).includes("op-5-5")).toBe(false);
      return new Response(JSON.stringify(result.body), { status: result.status });
    }
    const result = handlePay(method, parsed.pathname, body, auth);
    if (method === "POST" && parsed.pathname === "/api/cloud/desktops") issuedPairingToken = result.body.token;
    const payload = typeof result.body === "string" ? result.body : JSON.stringify(result.body);
    return new Response(payload, { status: result.status });
  };
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("fetch", fetchImpl);
  try {
    await expect(completeLingqituChat([{ role: "user", content: "帮我排一下" }])).resolves.toEqual({
      ok: false,
      message: "还没有购买套餐，这次没有开始对话。",
    });
    expect(upstream).toEqual([]);
    expect(await openAccountComputerFrame({ session: token, payOrigin: PAY, usOrigin: "https://us.vgyryo.com", fetchImpl, localFetch, storage })).toBeNull();
    let asked = false;
    const unpaidLocal = await allowLocalExecutionTurnOn({
      session: token,
      payOrigin: PAY,
      fetchImpl,
      ask: async () => { asked = true; return true; },
      remember: () => { throw new Error("unpaid"); },
    });
    expect(unpaidLocal).toMatchObject({ ok: false, enabled: false, message: UNPAID_LOCAL });
    expect(asked).toBe(false);

    credit(created.body.user.id, 2);
    const spoken = await completeLingqituChat([{ role: "user", content: "帮我排一下" }]);
    expect(spoken).toMatchObject({ ok: true, text: "先做这一件。" });
    expect(upstream).toEqual(["https://api.lk888.ai/v1/messages"]);
    expect(clientCalls.every((href) => href.startsWith(`${PAY}/`))).toBe(true);
    expect(clientCalls.some((href) => href.includes("api.openai.com") || href.includes("us.vgyryo.com") || href.includes(":8788"))).toBe(false);
    expect(JSON.stringify(spoken).includes(CHAT_KEY)).toBe(false);

    const frame = await openAccountComputerFrame({ session: token, payOrigin: PAY, usOrigin: "https://us.vgyryo.com", fetchImpl, localFetch, storage });
    expect(frame?.startsWith(`${PAY}/computer#`)).toBe(true);
    expect(frame?.includes("us.vgyryo.com")).toBe(false);
    const computer = handlePay("GET", "/api/cloud/computer", {}, authorization).body.computer;
    expect(computer).toMatchObject({ state: "awake", os: "linux", apps: ["browser"], region: "cn" });
    const page = handlePay("GET", "/computer", {}, "");
    expect(page.status).toBe(200);
    expect(page.body).toContain("lang=\"zh-CN\"");
    expect(page.body).toContain("打不开这台云电脑");
    expect(page.body).not.toContain("这是这个账号的云电脑");
    expect(handlePay("GET", "/computer/", {}, "").body).toBe(page.body);
    const frameToken = frame?.slice(frame.indexOf("#") + 1) ?? "";
    const framed = handlePay("POST", "/api/cloud/computer/frame", { token: frameToken }, "");
    expect(framed.status).toBe(200);
    expect(framed.body.text).toContain("这是这个账号的云电脑。");
    expect(framed.body.text).toContain("醒着");
    expect(framed.body.computer).toMatchObject({ state: "awake", os: "linux", apps: ["browser"] });
    expect(page.body.includes(CHAT_KEY)).toBe(false);
    expect(framed.body.text.includes(CHAT_KEY)).toBe(false);

    const declined = await allowLocalExecutionTurnOn({
      session: token,
      payOrigin: PAY,
      fetchImpl,
      ask: async () => false,
      remember: () => { throw new Error("declined"); },
    });
    expect(declined.enabled).toBe(false);
    expect(handlePay("GET", "/api/cloud/local-computer", {}, authorization).body.enabled).toBe(false);
    let remembered = false;
    const accepted = await allowLocalExecutionTurnOn({
      session: token,
      payOrigin: PAY,
      fetchImpl,
      ask: async () => true,
      remember: () => { remembered = true; },
    });
    expect(accepted).toMatchObject({ ok: true, paid: true, enabled: true });
    expect(remembered).toBe(true);
    expect(handlePay("GET", "/api/cloud/local-computer", {}, authorization).body.enabled).toBe(true);
    expect(handlePay("POST", "/api/cloud/local-computer", { confirm: true }, authorization).body.notice).toContain("屏幕截图会发给模型");
    expect(clientCalls.every((href) => new URL(href).origin === PAY)).toBe(true);
    expect(localFetch.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      ["/api/lingqitu/desktop", "PUT"],
      ["/api/lingqitu/desktop", "GET"],
    ]);
    expect(issuedPairingToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(localPairingHeld).toBe(true);
    expect(new Headers(localFetch.mock.calls[0]![1]?.headers).has("authorization")).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});
