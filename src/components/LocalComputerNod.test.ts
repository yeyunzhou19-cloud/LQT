import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it } from "vitest";
import { loadLocale, setLocale } from "@/lib/i18n";
import { LOCAL_SCREENSHOT_NOTICE } from "../../shared/local-execution";
import { answerLocalComputerNod, localComputerNodGiven, requestLocalComputerNod } from "@/lib/local-computer-nod";
import { LocalComputerNod } from "./LocalComputerNod";

const KEY = "lingqitu.localComputerNod";

afterEach(() => {
  answerLocalComputerNod(false);
  try { localStorage.removeItem(KEY); } catch { /* node has no store until a test sets one */ }
  setLocale("en");
});

it("asks in Chinese before this computer can be used, and a refusal leaves it off", async () => {
  await loadLocale("zh");
  const pending = requestLocalComputerNod();
  const html = renderToStaticMarkup(createElement(LocalComputerNod));
  expect(html).toContain("操作这台电脑");
  expect(html).toContain(LOCAL_SCREENSHOT_NOTICE);
  expect(html).toContain("允许操作这台电脑");
  expect(html).toContain("暂不");
  answerLocalComputerNod(false);
  await expect(pending).resolves.toBe(false);
  expect(localComputerNodGiven()).toBe(false);
  expect(renderToStaticMarkup(createElement(LocalComputerNod))).toBe("");
});
