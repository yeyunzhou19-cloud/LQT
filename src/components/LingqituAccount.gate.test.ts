// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { LingqituGate } from "./LingqituAccount";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const click = async (selector: string) => {
  await act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());
};
const show = async () => {
  await act(async () => root.render(createElement(LingqituGate, { onSession: vi.fn() })));
};
beforeEach(() => {
  setLocale("zh");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.removeItem("lingqitu.email");
  vi.unstubAllGlobals();
});

it("starts with registration and conceals the password again when switching stages", async () => {
  await show();
  expect(host.querySelector("h1")?.textContent).toBe("创建账号");
  expect(host.querySelector<HTMLInputElement>('[type="checkbox"]')?.checked).toBe(false);
  expect(host.querySelector<HTMLButtonElement>(".gate-send")?.disabled).toBe(true);
  await click(".gate-eye");
  expect(host.querySelector<HTMLInputElement>("#gate-password")?.type).toBe("text");
  await click(".gate-switch button");
  expect(host.querySelector<HTMLInputElement>("#gate-password")?.type).toBe("password");
  expect(host.querySelector("#gate-code")).toBeNull();
  await click("form > div:last-child button");
  expect(host.querySelector("#gate-code")).toBeTruthy();
  expect(host.querySelector<HTMLInputElement>("#gate-password")?.minLength).toBe(8);
  await click("form > div:last-child button");
  expect(host.querySelector("h1")?.textContent).toBe("欢迎回来");
});

it("starts remembered accounts at login and keeps the email through a switch", async () => {
  localStorage.setItem("lingqitu.email", "person@example.test");
  await show();
  expect(host.querySelector<HTMLInputElement>("#gate-password")?.autocomplete).toBe("current-password");
  await click(".gate-switch button");
  expect(host.querySelector<HTMLInputElement>("#gate-email")?.value).toBe("person@example.test");
  const request = vi.fn(async () => Response.json({ ok: true }));
  vi.stubGlobal("fetch", request);
  await click(".gate-send");
  expect(request).toHaveBeenCalledWith(expect.stringContaining("/api/auth/email-code"),
    expect.objectContaining({ body: JSON.stringify({ email: "person@example.test", purpose: "register" }) }));
  expect(host.querySelector<HTMLButtonElement>(".gate-send")?.disabled).toBe(true);
  expect(host.querySelector('[role="status"]')).toBeTruthy();
});

it("requires agreement before submitting the registration form", async () => {
  await show();
  const request = vi.fn(async () => Response.json({ ok: false }));
  vi.stubGlobal("fetch", request);
  const submit = async () => {
    await act(async () => {
      host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
  };
  await submit();
  expect(request).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')).toBeTruthy();
  await click('input[type="checkbox"]');
  await submit();
  expect(request).toHaveBeenCalledWith(expect.stringContaining("/api/auth/register"),
    expect.objectContaining({ body: expect.stringContaining('"agreed":true') }));
});
