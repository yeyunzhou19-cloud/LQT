import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { PRESSABLE, installPressFeedback } from "./press-feedback";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const desktopCss = readFileSync(join(root, "src/styles.css"), "utf8");
const appPage = readFileSync(join(root, "site/public/app/index.html"), "utf8");

describe("press feedback contract", () => {
  it("shares one scale, a short press and the panel ease, and keeps a wider control gentler", () => {
    expect(desktopCss).toContain("--ui-press-scale: 0.97;");
    expect(desktopCss).toContain("--ui-press-scale-wide: 0.985;");
    expect(desktopCss).toContain("--ui-press-down: 45ms;");
    expect(desktopCss).toContain("--ui-press-up: 180ms;");
    expect(desktopCss).toContain("--ui-press-ease: cubic-bezier(0.22, 1, 0.36, 1);");
    expect(desktopCss).toContain("scale: var(--ui-press-scale);");
    expect(desktopCss).toContain("scale: var(--ui-press-scale-wide);");
    expect(desktopCss).toContain("transition-duration: var(--ui-press-down);");
    expect(desktopCss).toContain(":is(:active, [data-pressing=\"true\"])");
    for (const part of PRESSABLE.split(", ")) {
      expect(desktopCss, part).toContain(part.replaceAll("'", "\""));
    }
  });

  it("does not press a disabled, busy, or opted-out control, and drops the motion when asked", () => {
    const press = desktopCss.slice(desktopCss.indexOf("Instant press."));
    expect(press).toContain(':not(:disabled):not([aria-disabled="true"]):not([aria-busy="true"]):not([data-press="off"])');
    expect(press).toContain("@media (prefers-reduced-motion: reduce)");
    expect(press).toContain("scale: none;");
    expect(press).toContain(':root[data-reduced-motion="true"]');
  });

  it("uses the same timings on the company web app and leaves the frozen pages alone", () => {
    expect(appPage).toContain("--ui-press-scale: 0.97;");
    expect(appPage).toContain("--ui-press-down: 45ms;");
    expect(appPage).toContain("--ui-press-up: 180ms;");
    expect(appPage).toContain("cubic-bezier(0.22, 1, 0.36, 1)");
    expect(appPage).toContain("button.wide");
    expect(appPage).toContain("@media (prefers-reduced-motion: reduce)");
    expect(appPage).toContain("scale: none;");
    expect(appPage).toContain('aria-busy="true"');
    expect(appPage).toContain("购买尚未开放：这里只展示套餐，不会打开支付宝，也不会自动扣款。");
    for (const file of ["site/index.html", "site/terms/index.html", "site/privacy/index.html"]) {
      const page = readFileSync(join(root, file), "utf8");
      expect(page, file).not.toContain("--ui-press-scale");
      expect(page, file).not.toContain("data-pressing");
    }
  });
});

describe("press feedback events", () => {
  it("marks a control on pointer down and on Enter or Space, then clears it on release", () => {
    const window = new Window();
    const document = window.document;
    document.body.innerHTML = `<button type="button" id="go">Go</button><button type="button" id="stop" disabled>Stop</button><button type="button" id="busy" aria-busy="true">Busy</button><div role="button" id="row" tabindex="0">Row</div><textarea id="field"></textarea>`;
    const stopListening = installPressFeedback(document as unknown as Document);
    const go = document.querySelector("#go")!;
    const row = document.querySelector("#row")!;
    const field = document.querySelector("#field")!;

    go.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    expect(go.getAttribute("data-pressing")).toBe("true");
    document.dispatchEvent(new window.PointerEvent("pointerup", { bubbles: true }));
    expect(go.hasAttribute("data-pressing")).toBe(false);

    go.dispatchEvent(new window.KeyboardEvent("keydown", { key: " ", bubbles: true }));
    expect(go.getAttribute("data-pressing")).toBe("true");
    go.dispatchEvent(new window.KeyboardEvent("keyup", { key: " ", bubbles: true }));
    expect(go.hasAttribute("data-pressing")).toBe(false);

    row.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(row.getAttribute("data-pressing")).toBe("true");
    row.dispatchEvent(new window.FocusEvent("blur"));
    expect(row.hasAttribute("data-pressing")).toBe(false);

    for (const id of ["stop", "busy"]) {
      const node = document.querySelector(`#${id}`)!;
      node.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, button: 0 }));
      expect(node.hasAttribute("data-pressing"), id).toBe(false);
    }
    field.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(field.hasAttribute("data-pressing")).toBe(false);
    expect(document.querySelector("[data-pressing]")).toBeNull();

    stopListening();
    window.close();
  });
});

describe("press feedback cleanup", () => {
  it("clears press feedback when capture, focus, or visibility is lost, and on uninstall", () => {
    const window = new Window();
    const document = window.document;
    document.body.innerHTML = '<button id="go">Go</button>';
    const stopListening = installPressFeedback(document as unknown as Document);
    const go = document.querySelector("#go")!;
    const press = () => {
      go.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, button: 0 }));
      expect(go.getAttribute("data-pressing")).toBe("true");
    };
    press();
    go.dispatchEvent(new window.Event("lostpointercapture", { bubbles: true }));
    expect(go.hasAttribute("data-pressing")).toBe(false);
    press();
    window.dispatchEvent(new window.Event("blur"));
    expect(go.hasAttribute("data-pressing")).toBe(false);
    press();
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    document.dispatchEvent(new window.Event("visibilitychange"));
    expect(go.getAttribute("data-pressing")).toBe("true");
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new window.Event("visibilitychange"));
    expect(go.hasAttribute("data-pressing")).toBe(false);
    press();
    stopListening();
    expect(go.hasAttribute("data-pressing")).toBe(false);
    go.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    expect(go.hasAttribute("data-pressing")).toBe(false);
    window.close();
  });
});
