import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import type { UpdaterState } from "@/lib/updater";

const fixture = vi.hoisted(() => ({ state: null as UpdaterState | null }));
vi.mock("@/lib/updater", () => ({ useUpdaterState: () => fixture.state }));
import { UpdatesRow } from "./AppSettingsRows";

afterEach(() => { setLocale("en"); vi.unstubAllGlobals(); });
function render(state: UpdaterState | null) {
  fixture.state = state;
  vi.stubGlobal("window", { ogb: { updater: { check: vi.fn(), install: vi.fn(), onState: vi.fn() } } });
  return renderToStaticMarkup(createElement(UpdatesRow));
}

it("says nothing about updates on a page the desktop app doesn't answer, such as another server's", () => {
  expect(render(null)).toBe("");
});

it("shows this app's update where the desktop app answers, with no Download step", () => {
  expect(render({ status: "idle" })).toContain("Check for updates");
  const downloading = render({ status: "downloading", version: "0.2.0", percent: 40 });
  expect(downloading).toContain("Downloading 40%");
  expect(downloading).toContain("disabled");
  const ready = render({ status: "downloaded", version: "0.2.0" });
  expect(ready).toContain("灵启途 0.2.0 is ready. Restart the app to apply it.");
  expect(ready).toContain("Restart and install");
  expect(render({ status: "downloaded", version: "0.2.0", installMode: "handoff" })).toContain("灵启途 0.2.0 is ready. Install it in a terminal.");
});

it("tells a Windows desktop that the phase-1 installer may be unsigned, and not a Mac", () => {
  setLocale("zh");
  fixture.state = { status: "idle" };
  vi.stubGlobal("window", { ogb: { platform: "win32", updater: { check: vi.fn(), install: vi.fn(), onState: vi.fn() } } });
  const windows = renderToStaticMarkup(createElement(UpdatesRow));
  expect(windows).toContain("data-windows-unsigned-installer");
  expect(windows).toContain("阶段一的 Windows 安装包可能没有数字签名。Windows 可能提示未知发布者。");
  vi.stubGlobal("window", { ogb: { platform: "darwin", updater: { check: vi.fn(), install: vi.fn(), onState: vi.fn() } } });
  expect(renderToStaticMarkup(createElement(UpdatesRow))).not.toContain("data-windows-unsigned-installer");
});
