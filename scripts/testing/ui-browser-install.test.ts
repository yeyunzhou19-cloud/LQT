import { describe, expect, it } from "vitest";

import { agentBrowserReleaseUrl, resolveAgentBrowserReleaseAsset } from "../../server/browser-engine-release.ts";
import { UI_WINDOWS_AGENT_BROWSER_URL, uiAgentBrowserInstallAsset } from "./control-lingqitu-ui.ts";

describe("UI harness agent-browser install asset", () => {
  it("keeps the Windows pin and downloads those bytes from the GitHub release URL", () => {
    const production = resolveAgentBrowserReleaseAsset("win32", "x64")!;
    const harness = uiAgentBrowserInstallAsset("win32", "x64")!;
    expect(production.url).toBe("https://downloads.vgyryo.com/browser-engine/agent-browser-win32-x64-0.36.0-omb.1.exe");
    expect(harness).toEqual({ ...production, url: UI_WINDOWS_AGENT_BROWSER_URL });
    expect(harness.sha256).toBe("33bee834f6a6072ec8688b0914726e0262874d758f69f27e8baf7eaac6b5ed15");
    expect(harness.bytes).toBe(13806080);
    expect(agentBrowserReleaseUrl(harness)).toBe(UI_WINDOWS_AGENT_BROWSER_URL);
    expect(UI_WINDOWS_AGENT_BROWSER_URL.startsWith("https://github.com/")).toBe(true);
  });

  it("leaves Linux and macOS on the resolver URL", () => {
    expect(uiAgentBrowserInstallAsset("linux", "x64")).toEqual(resolveAgentBrowserReleaseAsset("linux", "x64"));
    expect(uiAgentBrowserInstallAsset("darwin", "arm64")).toEqual(resolveAgentBrowserReleaseAsset("darwin", "arm64"));
  });
});
