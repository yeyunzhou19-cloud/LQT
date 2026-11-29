// @ts-nocheck
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { createMockMedia } from "../../commercial/domestic-video.mjs";
import { credit, handleDomesticChat, handleDomesticVideo, handlePay } from "../../commercial/pay/server.mjs";
import { cancelDomesticVideo, clientSurface, continueDomesticThread, domesticComputerUrl, loadDomesticThread, openDomesticComputer, readDomesticVideo, submitDomesticVideo } from "../../site/public/app/client.js";
import { chatAllowed, showPurchaseGuidance } from "../../site/public/app/pay.js";
import { completeLingqituChat, loadLingqituArchive } from "./lingqitu-chat";

const PAY = "http://127.0.0.1:8787";
const CHAT_KEY = "fixture-lk666-key";
const CHAT_ENV = { LINGQITU_LK666_KEY: CHAT_KEY };
const DESKTOP_LINE = "桌面上先说这一句";
const WEB_LINE = "网页上接着说";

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

it("keeps a phone width on the mobile surface and refuses a frame that is not the domestic computer", () => {
  expect(clientSurface(390)).toBe("mobile");
  expect(clientSurface(640)).toBe("mobile");
  expect(clientSurface(1280)).toBe("web");
  expect(clientSurface(0)).toBe("web");
  const token = "a".repeat(22);
  expect(domesticComputerUrl(PAY, token)).toBe(`${PAY}/computer#${token}`);
  expect(domesticComputerUrl("https://vgyryo.com", token)).toBe(`https://vgyryo.com/computer#${token}`);
  expect(domesticComputerUrl("https://us.vgyryo.com", token)).toBe("");
  expect(domesticComputerUrl("http://127.0.0.1:8788", token)).toBe("");
  expect(domesticComputerUrl("https://api.openai.com", token)).toBe("");
  expect(domesticComputerUrl(PAY, "short")).toBe("");
});

it("does not call a user computer, the US gateway, or OpenAI when the origin is not Shenzhen", async () => {
  const calls: string[] = [];
  const fetchImpl = async (url: unknown) => {
    calls.push(String(url));
    return new Response("{}", { status: 200 });
  };
  const storage = memoryStorage();
  const token = "ab".repeat(32);
  for (const payOrigin of ["https://us.vgyryo.com", "http://127.0.0.1:8788", "http://127.0.0.1:3000", "https://api.openai.com"]) {
    expect(await continueDomesticThread({ fetchImpl, payOrigin, token, message: "你好" })).toMatchObject({ ok: false });
    expect(await openDomesticComputer({ fetchImpl, payOrigin, token, storage })).toMatchObject({ ok: false });
    expect(await loadDomesticThread({ fetchImpl, payOrigin, token })).toBeNull();
    expect(await submitDomesticVideo({ fetchImpl, payOrigin, token, job: "一段产品视频" })).toMatchObject({ ok: false });
    expect(await readDomesticVideo({ fetchImpl, payOrigin, token, id: "11111111-1111-4111-8111-111111111111" })).toMatchObject({ ok: false });
    expect(await cancelDomesticVideo({ fetchImpl, payOrigin, token, id: "11111111-1111-4111-8111-111111111111" })).toMatchObject({ ok: false });
  }
  expect(calls).toEqual([]);
});

it("submits and polls a video on the domestic origin after a local grant", async () => {
  const created = signUp("web-video@b.c");
  const token = created.body.token;
  const authorization = `Bearer ${token}`;
  const media = createMockMedia();
  const calls: string[] = [];
  const fetchImpl = async (url: unknown, init?: RequestInit) => {
    const href = String(url);
    calls.push(href);
    const parsed = new URL(href);
    expect(parsed.origin).toBe(PAY);
    expect(parsed.hostname === "us.vgyryo.com" || parsed.hostname === "api.openai.com").toBe(false);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" && init.body ? JSON.parse(init.body) : {};
    const auth = new Headers(init?.headers).get("authorization") ?? "";
    const result = await handleDomesticVideo(method, parsed.pathname, body, auth, Date.now(), { media });
    expect(JSON.stringify(result?.body ?? {}).includes("us.vgyryo.com")).toBe(false);
    return new Response(JSON.stringify(result?.body ?? { ok: false }), { status: result?.status ?? 404 });
  };
  const unpaid = await submitDomesticVideo({ fetchImpl, payOrigin: PAY, token, job: "一段产品视频" });
  expect(unpaid).toMatchObject({ ok: false, message: "还没有购买套餐，这次没有提交视频。" });
  expect(media.jobs.size).toBe(0);
  expect(handlePay("GET", "/api/board", {}, authorization).body.turns).toBe(0);

  credit(created.body.user.id, 2);
  const opened = await submitDomesticVideo({ fetchImpl, payOrigin: PAY, token, job: "一段产品视频" });
  expect(opened).toMatchObject({ ok: true, status: "pending" });
  expect(handlePay("GET", "/api/board", {}, authorization).body.turns).toBe(1);
  const pending = await readDomesticVideo({ fetchImpl, payOrigin: PAY, token, id: opened.id });
  expect(pending).toMatchObject({ ok: true, status: "pending" });
  expect(media.complete([...media.jobs.keys()][0], "ready-clip")).toBe(true);
  const done = await readDomesticVideo({ fetchImpl, payOrigin: PAY, token, id: opened.id });
  expect(done).toMatchObject({ ok: true, status: "done", result: "ready-clip" });
  expect(handlePay("GET", "/api/board", {}, authorization).body.turns).toBe(1);

  const second = await submitDomesticVideo({ fetchImpl, payOrigin: PAY, token, job: "另一段" });
  expect(second.status).toBe("pending");
  expect(handlePay("GET", "/api/board", {}, authorization).body.turns).toBe(0);
  const cancelled = await cancelDomesticVideo({ fetchImpl, payOrigin: PAY, token, id: second.id });
  expect(cancelled).toMatchObject({ ok: true, status: "cancelled" });
  expect(handlePay("GET", "/api/board", {}, authorization).body.turns).toBe(1);
  expect(calls.every((href) => href.startsWith(`${PAY}/api/cloud/videos`))).toBe(true);
});

it("continues one domestic thread from the desktop path and the local web client, then shows the mock computer", async () => {
  const created = signUp("web-mobile-client@b.c");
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
    return { ok: true, status: 200, text: async () => JSON.stringify({ content: [{ type: "text", text: "好，接着办。" }] }) };
  };
  const clientCalls: string[] = [];
  const fetchImpl = async (url: unknown, init?: RequestInit) => {
    const href = String(url);
    clientCalls.push(href);
    const parsed = new URL(href);
    expect(parsed.hostname).toBe("127.0.0.1");
    expect(parsed.port).toBe("8787");
    expect(parsed.pathname.startsWith("/api/lingqitu/")).toBe(false);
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
    const payload = typeof result.body === "string" ? result.body : JSON.stringify(result.body);
    return new Response(payload, { status: result.status });
  };
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("fetch", fetchImpl);
  try {
    const board = handlePay("GET", "/api/board", {}, authorization).body;
    expect(showPurchaseGuidance(true, board)).toBe(true);
    expect(chatAllowed(board)).toBe(false);
    await expect(completeLingqituChat([{ role: "user", content: DESKTOP_LINE }])).resolves.toMatchObject({
      ok: false,
      message: "还没有购买套餐，这次没有开始对话。",
    });
    await expect(continueDomesticThread({ fetchImpl, payOrigin: PAY, token, message: WEB_LINE })).resolves.toMatchObject({
      ok: false,
      message: "还没有购买套餐，这次没有开始对话。",
    });
    const unpaidFrame = await openDomesticComputer({ fetchImpl, payOrigin: PAY, token, storage: memoryStorage() });
    expect(unpaidFrame.ok).toBe(false);
    expect(unpaidFrame.frame).toBeUndefined();
    expect(upstream).toEqual([]);
    expect(clientCalls.every((href) => href.startsWith(`${PAY}/`))).toBe(true);

    credit(created.body.user.id, 3);
    const spoken = await completeLingqituChat([{ role: "user", content: DESKTOP_LINE }]);
    expect(spoken).toMatchObject({ ok: true, text: "好，接着办。" });
    const threadId = spoken.conversationId;
    expect(threadId).toMatch(/^[0-9a-f-]{36}$/);

    const fromWeb = await loadDomesticThread({ fetchImpl, payOrigin: PAY, token });
    expect(fromWeb).toEqual({
      id: threadId,
      messages: [
        { role: "user", content: DESKTOP_LINE },
        { role: "assistant", content: "好，接着办。" },
      ],
    });
    const continued = await continueDomesticThread({
      fetchImpl,
      payOrigin: PAY,
      token,
      message: WEB_LINE,
      conversationId: threadId,
    });
    expect(continued).toMatchObject({ ok: true, text: "好，接着办。", conversationId: threadId });

    const fromDesktop = await loadLingqituArchive();
    expect(fromDesktop).toEqual({
      id: threadId,
      messages: [
        { role: "user", content: DESKTOP_LINE },
        { role: "assistant", content: "好，接着办。" },
        { role: "user", content: WEB_LINE },
        { role: "assistant", content: "好，接着办。" },
      ],
    });

    const webStorage = memoryStorage();
    const mobileStorage = memoryStorage();
    const webFrame = await openDomesticComputer({ fetchImpl, payOrigin: PAY, token, storage: webStorage });
    const mobileFrame = await openDomesticComputer({ fetchImpl, payOrigin: PAY, token, storage: mobileStorage });
    expect(webFrame.ok).toBe(true);
    expect(mobileFrame.ok).toBe(true);
    expect(webFrame.frame.startsWith(`${PAY}/computer#`)).toBe(true);
    expect(mobileFrame.frame).toBe(webFrame.frame);
    expect(webFrame.frame.includes("us.vgyryo.com")).toBe(false);
    expect(clientSurface(390)).toBe("mobile");
    expect(clientSurface(1280)).toBe("web");

    const computer = handlePay("GET", "/api/cloud/computer", {}, authorization).body;
    expect(computer.computer).toMatchObject({ state: "awake", os: "linux", apps: ["browser"], region: "cn" });
    expect(computer.desktops).toHaveLength(3);
    const page = handlePay("GET", "/computer", {}, "");
    expect(page.status).toBe(200);
    expect(page.body).toContain("lang=\"zh-CN\"");
    expect(page.body).toContain("打不开这台云电脑");
    expect(page.body).not.toContain("这是这个账号的云电脑");
    expect(handlePay("GET", "/computer/", {}, "").body).toBe(page.body);
    const frameToken = webFrame.frame.slice(webFrame.frame.indexOf("#") + 1);
    const framed = handlePay("POST", "/api/cloud/computer/frame", { token: frameToken }, "");
    expect(framed.status).toBe(200);
    expect(framed.body.text).toContain("这是这个账号的云电脑。");
    expect(framed.body.text).toContain("醒着");
    expect(framed.body.computer).toMatchObject({ state: "awake", os: "linux", apps: ["browser"] });
    expect(page.body.includes(CHAT_KEY)).toBe(false);
    expect(framed.body.text.includes(CHAT_KEY)).toBe(false);
    expect(handlePay("GET", "/api/packages", {}, "").body.payments).toBe(false);
    expect(upstream).toEqual(["https://api.lk888.ai/v1/messages", "https://api.lk888.ai/v1/messages"]);
    expect(clientCalls.every((href) => href.startsWith(`${PAY}/`))).toBe(true);
    expect(clientCalls.some((href) => href.includes("api.openai.com") || href.includes("us.vgyryo.com") || href.includes(":8788") || href.includes("/api/lingqitu/"))).toBe(false);
    expect(JSON.stringify(spoken).includes(CHAT_KEY)).toBe(false);
    expect(JSON.stringify(continued).includes(CHAT_KEY)).toBe(false);

    const pageSource = readFileSync(new URL("../../site/public/app/index.html", import.meta.url), "utf8");
    const clientSource = readFileSync(new URL("../../site/public/app/client.js", import.meta.url), "utf8");
    expect(pageSource).toContain('id="chat" hidden');
    expect(pageSource).toContain('id="computer" hidden');
    expect(pageSource).toContain("payOrigin: ends.pay");
    expect(pageSource.includes("us.vgyryo.com")).toBe(false);
    expect(pageSource.includes("api.openai.com")).toBe(false);
    expect(pageSource.includes("/api/lingqitu/session")).toBe(false);
    expect(clientSource.includes("8788")).toBe(false);
    expect(/capacitor|cordova|react-native/i.test(pageSource + clientSource)).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});
