// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "./lib/i18n";
import { EMPTY_ONBOARDING } from "./lib/onboarding";
import { initialState, type AppState, type Bot, type InstanceInfo } from "./state/store";

let state: AppState;
const crashes: string[] = [];

vi.mock("./state/store", async (original) => ({
  ...await original<typeof import("./state/store")>(),
  StoreProvider: ({ children }: { children: ReactNode }) => children,
  useStore: () => ({ state, dispatch: () => {}, flushBotPatches: async () => null, refreshInstances: async () => {}, refreshModels: async () => {} }),
}));

const { default: App } = await import("./App");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const engines = ["grok", "kimi", "droid", "cursor", "claude", "codex", "chatgpt", "openai"].map((id) => ({
  instanceId: id,
  driverKind: id === "claude" ? "claudeAgent" : id === "codex" || id === "chatgpt" ? "codex" : `${id}Agent`,
  displayName: id,
  install: { docsUrl: "https://example.test" },
  snapshot: { state: "unavailable", reason: "CLI missing" },
  models: { default: "" },
  capabilities: { computerMcp: false, agentsMcp: false, localComputerMcp: false, modelVariants: id === "claude" },
  access: "subscription",
})) as unknown as InstanceInfo[];

function firstRun(): AppState {
  const bot = {
    id: "lingqitu",
    threadId: "thread-1",
    name: "灵启途",
    title: "",
    description: "",
    color: "chrome",
    notifications: true,
    unread: false,
    chiefOfStaff: true,
    hidden: false,
    defaultBot: {},
    messages: [],
    modelSelection: { instanceId: "", model: "" },
    tasks: [{
      threadId: "thread-1",
      title: "New thread",
      createdAt: 1,
      updatedAt: 1,
      modelSelection: { instanceId: "", model: "" },
      followsBotModel: true,
    }],
  } as unknown as Bot;
  return {
    ...initialState,
    connected: true,
    hydrated: true,
    selectedId: bot.id,
    bots: [bot],
    instances: engines,
    config: { onboarding: EMPTY_ONBOARDING, language: "zh", profile: { name: "", email: "" } } as AppState["config"],
  };
}

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setLocale("en");
  vi.unstubAllGlobals();
});

it("lands a signed-in first run in the 灵启途 chat, with no page error and no third-party connect screen", async () => {
  vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("vgyryo.com") && !url.includes("us.vgyryo.com")) throw new Error("model traffic must not use Shenzhen");
    return new Promise(() => {});
  });
  setLocale("zh");
  Object.defineProperty(navigator, "language", { value: "zh-CN", configurable: true });
  localStorage.setItem("lingqitu.session", "a".repeat(64));
  Object.assign(window, {
    ogb: {
      platform: "win32",
      remoteClient: { active: false },
      app: { version: "0.1.151", ownPage: true },
      workspaces: {
        state: async () => ({ local: true, name: "This PC" }),
        places: async () => ({ places: [], add: { cloud: false, link: false, address: false } }),
      },
      desktopLanguage: { choice: () => "zh", set: async () => {}, onChange: () => () => {}, shown: () => {} },
      updater: { onState: () => () => {}, check: async () => {}, install: async () => {}, seen: async () => {} },
      environments: { state: async () => ({ environments: [], activeId: "local" }), onOpenSettings: () => () => {}, onStatus: () => () => {} },
      cloudAccount: {
        state: async () => ({ status: "signed-out" }),
        onState: () => () => {},
        offer: async () => ({ recommended: "pro" }),
        files: { state: async () => ({}), onState: () => () => {} },
      },
      cloudPlan: { state: async () => ({ status: "none" }) },
      organization: { state: async () => ({ status: "signed-out" }), onState: () => () => {} },
      desktopNotices: { state: async () => ({ cloud: true, seen: [] }), seen: async () => {} },
      twoPlaces: { state: async () => ({ suggest: false }), onChanged: () => () => {} },
      cloudSendPage: { notice: async () => null, onNotice: () => () => {} },
    },
  });
  state = firstRun();
  crashes.length = 0;
  const container = document.createElement("div");
  document.body.append(container);
  const root: Root = createRoot(container, {
    onCaughtError(error) {
      crashes.push(error instanceof Error ? error.message : String(error));
    },
    onUncaughtError(error) {
      crashes.push(error instanceof Error ? error.message : String(error));
    },
  });
  try {
    await act(async () => { root.render(createElement(App)); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    const text = container.textContent ?? "";
    expect(crashes, crashes.join("\n")).toEqual([]);
    expect(text).not.toContain("此页面出错了");
    expect(text).not.toContain("Connect claude");
    expect(text).not.toContain("连接 claude");
    expect(text).toContain("灵启途");
    expect(text).toContain("还没有对话。发一条消息，灵启途就开始办。");
    expect(container.querySelector("textarea")).not.toBeNull();
    expect(container.querySelector("[data-welcome]")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
