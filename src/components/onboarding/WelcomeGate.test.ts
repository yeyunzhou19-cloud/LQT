import { createElement, isValidElement, type EffectCallback, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_ONBOARDING, LOCAL_VIEWER, type WelcomeViewer } from "@/lib/onboarding";
import { setLocale } from "@/lib/i18n";
import { WELCOME_DRAFT_KEY } from "@/lib/welcome-draft";

const fixture = vi.hoisted(() => ({ values: [] as unknown[], index: 0, effects: [] as EffectCallback[] }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const index = fixture.index++;
    if (!(index in fixture.values)) fixture.values[index] = typeof initial === "function" ? initial() : initial;
    return [fixture.values[index], (next: unknown) => {
      fixture.values[index] = typeof next === "function" ? next(fixture.values[index]) : next;
    }];
  },
  useEffect: (effect: EffectCallback) => {
    fixture.effects.push(effect);
  },
}));
const store = vi.hoisted(() => ({ state: {} as Record<string, unknown>, dispatch: vi.fn(), api: vi.fn() }));
vi.mock("@/state/store", () => ({ api: store.api, useStore: () => ({ state: store.state, dispatch: store.dispatch }) }));
vi.mock("@/lib/analytics", () => ({ emailGateDone: () => false }));
// The gate's job is choosing; the flow itself has its own recipe.
vi.mock("@/components/Avatar", () => ({ LingqituAvatar: () => null }));
import { SharedWorkspaceHint } from "./SharedWorkspaceHint";
import { useWelcomeViewer, WelcomeGate } from "./WelcomeGate";

type Node = ReactElement<Record<string, unknown> & { onClick?: () => void; onClose?: () => void; onDone?: (botId: string | null) => void; children?: ReactNode }>;
function render(component: () => ReactNode) {
  fixture.index = 0;
  fixture.effects = [];
  let tree: ReactNode = null;
  function Capture() {
    tree = component();
    return tree;
  }
  const html = renderToStaticMarkup(createElement(Capture));
  return { html, tree: tree as Node | null };
}
const gate = (viewer: WelcomeViewer | null) => render(() => WelcomeGate({ viewer }));
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

const fresh = { onboarding: EMPTY_ONBOARDING };
const LOCAL_PAGE = { ogb: { platform: "darwin", remoteClient: { active: false }, workspaces: {} } };
// A hosted workspace the desktop app opened: preload exposes only its remote-safe subset, still truthy.
const REMOTE_PAGE = { ogb: { platform: "darwin", workspaces: {}, getCapabilities: () => ({}) } };
beforeEach(() => {
  fixture.values = [];
  fixture.index = 0;
  fixture.effects = [];
  store.dispatch.mockReset();
  store.api.mockReset();
  store.state = { config: fresh, welcomeOpen: false, appSettingsOpen: false, appSettingsSection: "general", bots: [] };
  vi.stubGlobal("window", {});
  vi.stubGlobal("localStorage", storage());
  vi.stubGlobal("fetch", vi.fn());
  setLocale("en");
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function runEffects() {
  for (const effect of fixture.effects) effect();
}

describe("the welcome stays off the screen", () => {
  it("skips the flow for a signed-in session, a first local run, and a replay", () => {
    vi.stubGlobal("window", LOCAL_PAGE);
    localStorage.setItem("lingqitu.session", "a".repeat(64));
    expect(gate(LOCAL_VIEWER).tree).toBeNull();
    store.state = { ...store.state, welcomeOpen: true };
    expect(gate(LOCAL_VIEWER).tree).toBeNull();
    store.state = { ...store.state, welcomeOpen: false };
    expect(gate(null).tree).toBeNull();
    expect(gate({ hosted: true, canSave: true }).tree).toBeNull();
    expect(gate({ hosted: true, canSave: false }).tree).toBeNull();
  });

  it("closes a replay and selects the default teammate, then the chief, then the first visible bot", () => {
    vi.stubGlobal("window", LOCAL_PAGE);
    store.state = { ...store.state, welcomeOpen: true, bots: [{ id: "old", hidden: true, chiefOfStaff: true }, { id: "helper" }, { id: "chief", defaultBot: {} }] };
    gate(LOCAL_VIEWER);
    runEffects();
    expect(store.dispatch).toHaveBeenCalledWith({ type: "toggleWelcome", open: false });
    expect(store.dispatch).toHaveBeenCalledWith({ type: "select", id: "chief" });
    store.dispatch.mockReset();
    store.state = { ...store.state, welcomeOpen: false, selectedId: "", bots: [{ id: "old", hidden: true, defaultBot: {} }, { id: "helper" }, { id: "chief", chiefOfStaff: true }] };
    gate(LOCAL_VIEWER);
    runEffects();
    expect(store.dispatch).toHaveBeenCalledWith({ type: "select", id: "chief" });
    store.dispatch.mockReset();
    store.state = { ...store.state, bots: [{ id: "old", hidden: true }, { id: "helper" }] };
    gate(LOCAL_VIEWER);
    runEffects();
    expect(store.dispatch).toHaveBeenCalledWith({ type: "select", id: "helper" });
  });

  it("leaves the open chat alone when a teammate is already selected, and selects nothing when there is no bot", () => {
    store.state = { ...store.state, selectedId: "research", bots: [{ id: "chief", defaultBot: {} }] };
    gate(LOCAL_VIEWER);
    runEffects();
    expect(store.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "select" }));
    store.dispatch.mockReset();
    store.state = { ...store.state, selectedId: "", bots: [] };
    gate(LOCAL_VIEWER);
    runEffects();
    expect(store.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "select" }));
  });

  it("clears a welcome draft on every launch, including a replay", () => {
    vi.stubGlobal("window", LOCAL_PAGE);
    localStorage.setItem(WELCOME_DRAFT_KEY, "kept");
    gate(LOCAL_VIEWER);
    runEffects();
    expect(localStorage.getItem(WELCOME_DRAFT_KEY)).toBeNull();
    localStorage.setItem(WELCOME_DRAFT_KEY, "kept");
    store.state = { ...store.state, welcomeOpen: true };
    gate(LOCAL_VIEWER);
    runEffects();
    expect(localStorage.getItem(WELCOME_DRAFT_KEY)).toBeNull();
  });
});

describe("the shared-workspace note still remembers it was read", () => {
  it("writes nothing to the workspace, and stays dismissed", async () => {
    const hint = render(() => SharedWorkspaceHint({ replay: false, onClose: vi.fn() }));
    const gotIt = (hint.tree!.props.children as Node[]).flatMap(function all(node): Node[] {
      if (!isValidElement(node)) return [];
      const children = (node as Node).props.children;
      return [node as Node, ...(Array.isArray(children) ? children : [children]).flatMap(all)];
    }).find((node) => node.type === "button")!;
    gotIt.props.onClick!();
    await flush();
    expect(store.api).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(localStorage.getItem("lingqitu.onboarding.sharedWorkspaceHint")).toBe("1");
    fixture.values = [];
    expect(render(() => SharedWorkspaceHint({ replay: false, onClose: vi.fn() })).html).toBe("");
  });
});

describe("useWelcomeViewer", () => {
  const viewer = () => {
    let value: WelcomeViewer | null = null;
    render(() => {
      value = useWelcomeViewer();
      return null;
    });
    return value;
  };

  it("knows the desktop app's own window without asking", () => {
    vi.stubGlobal("window", LOCAL_PAGE);
    expect(viewer()).toEqual(LOCAL_VIEWER);
    for (const effect of fixture.effects) effect();
    expect(store.api).not.toHaveBeenCalled();
  });

  it("asks the server from a hosted page the desktop app opened, whose bridge is reduced", async () => {
    vi.stubGlobal("window", REMOTE_PAGE);
    store.api.mockResolvedValueOnce({ kind: "session", scopes: ["client"], hosted: true });
    expect(viewer()).toBeNull();
    for (const effect of fixture.effects) effect();
    await flush();
    expect(store.api).toHaveBeenCalledExactlyOnceWith("/api/auth/session", { timeoutMs: 10_000 });
    expect(viewer()).toEqual({ hosted: true, canSave: false });
  });

  it("asks a browser's server once and reads hosted and scope from the answer", async () => {
    store.api.mockResolvedValueOnce({ kind: "session", scopes: ["client"], hosted: true });
    expect(viewer()).toBeNull();
    for (const effect of fixture.effects) effect();
    await flush();
    expect(store.api).toHaveBeenCalledExactlyOnceWith("/api/auth/session", { timeoutMs: 10_000 });
    expect(viewer()).toEqual({ hosted: true, canSave: false });
  });

  it("keeps today's behaviour when the answer does not come", async () => {
    store.api.mockRejectedValueOnce(new Error("offline"));
    viewer();
    for (const effect of fixture.effects) effect();
    await flush();
    expect(viewer()).toEqual(LOCAL_VIEWER);
  });
});
