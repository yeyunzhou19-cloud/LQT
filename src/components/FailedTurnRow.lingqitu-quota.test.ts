import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InstanceInfo, Message } from "@/state/store";
import { failedTurnTool } from "../../shared/failed-turn";
import { LINGQITU_QUOTA_SPENT, LINGQITU_UNPAID } from "../../shared/lingqitu-service";
import { setLocale } from "@/lib/i18n";

const fixture = vi.hoisted(() => {
  vi.stubGlobal("window", { dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  return { dispatch: vi.fn() };
});
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, useStore: () => ({ state: { ...original.initialState, config: {}, instances: [] as InstanceInfo[], bots: [] }, dispatch: fixture.dispatch, refreshInstances: vi.fn(), refreshModels: vi.fn() }) };
});
vi.mock("./DesktopCapabilities", async (importOriginal) => ({
  ...await importOriginal<typeof import("./DesktopCapabilities")>(),
  useDesktopCapabilities: () => ({ capabilities: { dictation: { available: false }, host: { packaged: true, platform: "darwin" }, localComputer: { available: true } }, ready: true }),
  useCaptionChrome: () => ({}),
}));
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => null }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

const { FailedTurnRow } = await import("./ChatView");
const engine = { instanceId: "lingqitu-us", driverKind: "lingqitu" } as unknown as InstanceInfo;
const show = (tool: NonNullable<Message["tool"]>, onRetry?: () => void) => {
  const html = renderToStaticMarkup(createElement(FailedTurnRow, { tool, engine, onRetry }));
  return { html, buttons: (html.match(/<button[^>]*>[\s\S]*?<\/button>/g) ?? []).map(button => button.replace(/<[^>]+>/g, "")) };
};

beforeEach(() => setLocale("en"));
afterEach(() => setLocale("en"));

describe("a turn Shenzhen refused for an empty balance", () => {
  it("is a quiet note that says nothing was charged, and does not offer checkout while purchases are closed", () => {
    const { html, buttons } = show(failedTurnTool(LINGQITU_QUOTA_SPENT, { terminal: true }), vi.fn());
    expect(html).toContain('role="note" data-lingqitu-quota-notice');
    expect(html).toContain("this turn was not charged");
    expect(html).toContain("Purchases are not open yet.");
    expect(html).not.toMatch(/danger|lucide-triangle-alert|lucide-alert-triangle/);
    expect(buttons).toEqual(["Purchases are not open yet."]);
  });

  it("opens the account page's packages when Buy is pressed", async () => {
    const { act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { Window } = await import("happy-dom");
    const window = new Window();
    vi.stubGlobal("document", window.document);
    const host = window.document.createElement("div");
    window.document.body.appendChild(host);
    const root = createRoot(host as unknown as Element);
    try {
      await act(async () => root.render(createElement(FailedTurnRow, { tool: failedTurnTool(LINGQITU_QUOTA_SPENT), engine })));
      (host.querySelector("button") as unknown as HTMLButtonElement).click();
      expect(fixture.dispatch).toHaveBeenCalledWith({ type: "toggleAppSettings", open: true, section: "general" });
      expect(fixture.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ section: "engines" }));
    } finally {
      await act(async () => root.unmount());
      await window.happyDOM.close();
    }
  });

  it("shows the same purchase note when the account has never been granted quota", () => {
    const { html, buttons } = show(failedTurnTool(LINGQITU_UNPAID, { terminal: true }), vi.fn());
    expect(html).toContain('role="note" data-lingqitu-quota-notice');
    expect(html).toContain("Purchases are not open yet.");
    expect(buttons).toEqual(["Purchases are not open yet."]);
  });

  it("is any other failure when the words differ", () => {
    expect(show(failedTurnTool("额度已用完。"), vi.fn()).html).not.toContain("data-lingqitu-quota-notice");
  });
});
