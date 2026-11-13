// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EMPTY_ONBOARDING, LOCAL_VIEWER, WELCOME_VERSION } from "@/lib/onboarding";
import { setLocale } from "@/lib/i18n";

const f = vi.hoisted(() => ({ state: {} as Record<string, unknown>, dispatch: vi.fn() }));
vi.mock("@/state/store", async (original) => ({ ...(await original<typeof import("@/state/store")>()), useStore: () => ({ state: f.state, dispatch: f.dispatch }) }));
vi.mock("@/lib/analytics", () => ({ emailGateDone: () => false, track: vi.fn() }));
vi.mock("@/lib/default-bot", async (original) => ({
  ...(await original<typeof import("@/lib/default-bot")>()),
  useViewerEmail: () => null,
}));
const { LingqituWelcome, useLingqituWelcomeDue } = await import("./LingqituWelcome");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
const show = async (viewer: typeof LOCAL_VIEWER | null = LOCAL_VIEWER) => {
  await act(async () => { root.render(createElement(LingqituWelcome, { viewer })); });
};
beforeEach(() => {
  setLocale("en");
  const welcomed = { ...EMPTY_ONBOARDING, completedAt: "2026-10-23T00:00:00.000Z", version: WELCOME_VERSION };
  f.state = { hydrated: true, config: { onboarding: welcomed }, bots: [{ id: "lingqitu", defaultBot: {}, hidden: false }], welcomeOpen: true, tourOpen: false, instances: [], groups: [] };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("does not open the first-launch card, with or without a session, even when welcome is replayed", async () => {
  await show();
  expect(document.querySelector("[data-lingqitu-welcome]")).toBeNull();
  await show(null);
  expect(document.querySelector("[data-lingqitu-welcome]")).toBeNull();
});

it("does not hold later notices for a card that never opens", () => {
  function Probe() {
    const due = useLingqituWelcomeDue(LOCAL_VIEWER);
    return createElement("span", { "data-due": String(due.due) });
  }
  act(() => { root.render(createElement(Probe)); });
  expect(host.querySelector("[data-due]")?.getAttribute("data-due")).toBe("false");
});
