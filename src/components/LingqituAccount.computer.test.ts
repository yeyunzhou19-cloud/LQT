import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { setLocale } from "@/lib/i18n";
import { accountComputerFrom, LingqituComputerStatus } from "./LingqituAccount";

describe("domestic account computer", () => {
  it("shows one shared Linux computer in Chinese", () => {
    setLocale("zh");
    expect(accountComputerFrom({ computer: { id: "cmp_1", state: "awake" } })).toEqual({ id: "cmp_1", state: "awake" });
    expect(accountComputerFrom({ computer: { id: "cmp_1" } })?.state).toBe("asleep");
    expect(accountComputerFrom(null)).toBeNull();
    const html = renderToStaticMarkup(createElement(LingqituComputerStatus, { computer: { id: "cmp_1", state: "asleep" } }));
    expect(html).toContain("这个账号只有一台云电脑");
    expect(html).toContain("现在休眠");
    expect(html).toContain("系统是 Linux，带浏览器");
    expect(html).toContain('data-lingqitu-computer="cmp_1"');
    expect(html).toContain('data-lingqitu-computer-state="asleep"');
  });
});
