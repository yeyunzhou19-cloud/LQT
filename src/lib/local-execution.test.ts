// @ts-nocheck
import { expect, it } from "vitest";
import { credit, handlePay } from "../../commercial/pay/server.mjs";
import { LOCAL_SCREENSHOT_NOTICE, UNPAID_LOCAL } from "../../shared/local-execution";
import { allowLocalExecutionTurnOn } from "./local-execution";

const PAY = "http://127.0.0.1:8787";

function signUp(email: string) {
  const asked = handlePay("POST", "/api/auth/email-code", { email, purpose: "register" }, "", Date.now(), { mail: true });
  const code = asked.mail.text.match(/验证码：(\d{6})/)?.[1] ?? "";
  return handlePay("POST", "/api/auth/register", { email, password: "long-enough", code, agreed: true }, "");
}

function routed() {
  const calls: { method: string; body: string }[] = [];
  const fetchImpl = async (url: unknown, init?: RequestInit) => {
    const href = String(url);
    const body = typeof init?.body === "string" ? init.body : "";
    calls.push({ method: init?.method ?? "GET", body });
    const result = handlePay(init?.method ?? "GET", new URL(href).pathname, body ? JSON.parse(body) : {}, new Headers(init?.headers).get("authorization") ?? "");
    return new Response(JSON.stringify(result.body), { status: result.status });
  };
  return { calls, fetchImpl };
}

it("a desktop with no account session cannot turn local execution on", async () => {
  let asked = false;
  const refused = await allowLocalExecutionTurnOn({
    session: "",
    ask: async () => { asked = true; return true; },
    remember: () => { throw new Error("unsigned must not be remembered"); },
  });
  expect(refused).toMatchObject({ ok: false, paid: false, enabled: false, message: UNPAID_LOCAL });
  expect(asked).toBe(false);
});

it("an unpaid account cannot enable local execution", async () => {
  const created = signUp("local-unpaid@b.c");
  const { calls, fetchImpl } = routed();
  let asked = false;
  const refused = await allowLocalExecutionTurnOn({
    session: created.body.token,
    payOrigin: PAY,
    fetchImpl,
    ask: async () => { asked = true; return true; },
    remember: () => { throw new Error("unpaid must not be remembered"); },
  });
  expect(refused.enabled).toBe(false);
  expect(refused.ok).toBe(false);
  expect(refused.message).toBe(UNPAID_LOCAL);
  expect(asked).toBe(false);
  expect(calls.some((call) => call.method === "POST")).toBe(false);
  expect(handlePay("GET", "/api/cloud/local-computer", {}, `Bearer ${created.body.token}`).body.enabled).toBe(false);
});

it("stays off after payment until the screenshot notice is confirmed", async () => {
  const created = signUp("local-paid@b.c");
  credit(created.body.user.id, 70);
  const authorization = `Bearer ${created.body.token}`;
  expect(handlePay("GET", "/api/cloud/local-computer", {}, authorization).body).toMatchObject({
    paid: true, enabled: false, notice: LOCAL_SCREENSHOT_NOTICE,
  });
  const { calls, fetchImpl } = routed();
  let remembered = false;
  const declined = await allowLocalExecutionTurnOn({
    session: created.body.token,
    payOrigin: PAY,
    fetchImpl,
    ask: async () => false,
    remember: () => { remembered = true; },
  });
  expect(declined.enabled).toBe(false);
  expect(remembered).toBe(false);
  expect(calls.map((call) => call.method)).toEqual(["GET"]);
  expect(handlePay("GET", "/api/cloud/local-computer", {}, authorization).body.enabled).toBe(false);
  const accepted = await allowLocalExecutionTurnOn({
    session: created.body.token,
    payOrigin: PAY,
    fetchImpl,
    ask: async () => true,
    remember: () => { remembered = true; },
  });
  expect(accepted).toMatchObject({ ok: true, enabled: true, notice: LOCAL_SCREENSHOT_NOTICE });
  expect(remembered).toBe(true);
  expect(calls.some((call) => call.method === "POST" && call.body === "{\"confirm\":true}")).toBe(true);
  expect(handlePay("POST", "/api/cloud/local-computer", { confirm: false, token: "sk-not-stored" }, authorization).body.enabled).toBe(true);
  const again = handlePay("GET", "/api/cloud/local-computer", {}, authorization);
  expect(again.body.enabled).toBe(true);
  expect(again.body.notice).toBe(LOCAL_SCREENSHOT_NOTICE);
  expect(JSON.stringify(again.body).includes("sk-not-stored")).toBe(false);
});
