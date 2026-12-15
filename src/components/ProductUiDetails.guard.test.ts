import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = (name: string) => readFileSync(new URL("./" + name, import.meta.url), "utf8");

describe("product UI detail contracts", () => {
  it("constrains sidebar menus in narrow windows", () => {
    expect(source("SidebarPopoverMenu.tsx")).toContain("minWidth: `min(");
    expect(source("SidebarPopoverMenu.tsx")).toContain("max-h-[calc(100vh-2rem)] overflow-y-auto");
    expect(source("SidebarBotMenu.tsx")).toContain("min-w-[min(198px,calc(100vw-16px))]");
    expect(source("SidebarBotMenu.tsx")).toContain("min-w-[min(180px,calc(100vw-16px))]");
    expect(source("Sidebar.tsx")).toContain("Math.max(8, Math.min(shown.x, window.innerWidth - 240))");
  });
  it("protects department instruction edits while saving", () => {
    const map = source("TeamMapPage.tsx");
    expect(map).toContain("savingRef.current || loading || bytes > maxBytes || !dirty");
    expect(map).toContain("readOnly={saving}");
    expect(map).toContain("savingRef.current = true");
    expect(map).toContain("savingRef.current = false");
  });
  it("exposes account computer connection failures and retry", () => {
    const panel = source("ComputerPanel.tsx");
    const screen = panel.slice(panel.indexOf("function AccountComputerScreen"), panel.indexOf("export function ComputerPanel"));
    expect(screen).toContain("setFailed(!frame)");
    expect(screen).toContain("if (live) setFailed(true)");
    expect(screen).toContain('t("computer.preview.retry")');
    expect(screen).toContain("setAttempt((value) => value + 1)");
  });
  it("keeps settings focus and scrolling inside the dialog", () => {
    const settings = source("SettingsModal.tsx");
    expect(settings).toContain("!dialog.contains(active) || active === dialog");
    expect(settings).toContain("(event.shiftKey ? last : first).focus()");
    expect(settings).toContain('ref={scrollRef} className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto');
  });
  it("guards authentication against overlapping requests and edits", () => {
    const account = source("LingqituAccount.tsx");
    expect(account).toContain("const requestInFlight = useRef(false)");
    expect(account).toContain("const locked = busy || sending");
    expect(account).toContain("if (requestInFlight.current) return");
    expect(account).toContain("disabled={locked} aria-busy={busy}");
    expect(account).toContain("<StageTabs stage={stage} onPick={goTo} disabled={locked} />");
  });
  it("supports keyboard selection of themes", () => {
    const theme = source("ThemeRow.tsx");
    expect(theme).toContain("tabIndex={choice === theme.choice");
    expect(theme).toContain('event.key === "ArrowDown"');
    expect(theme).toContain('event.key === "Home"');
    expect(theme).toContain('event.key === "End"');
    expect(theme).toContain("applySkinChoice(THEMES[next]!.choice)");
    expect(theme).toContain("buttons?.[next]?.focus()");
  });
});
