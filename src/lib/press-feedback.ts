// Chromium skips :active when mousedown calls preventDefault. The slash menu
// does that so the composer keeps focus, and a key on a role=button div is
// not a native button. The attribute shares the :active rule so both still
// move on the way down.

export const PRESSABLE = [
  "button",
  "[role='button']",
  "[role='menuitem']",
  "[role='menuitemcheckbox']",
  "[role='menuitemradio']",
  "[role='option']",
  "[role='tab']",
  "[role='switch']",
  "summary",
  "a.ui-button",
  "a.ui-pill",
  "a.ui-icon-button",
].join(", ");

const held = new WeakMap<Document, HTMLElement>();

function asElement(node: EventTarget | null): HTMLElement | null {
  if (!node || typeof (node as HTMLElement).closest !== "function") return null;
  return node as HTMLElement;
}

export function pressTarget(node: EventTarget | null): HTMLElement | null {
  const element = asElement(node);
  if (!element) return null;
  const found = element.closest(PRESSABLE);
  if (!found || typeof found.setAttribute !== "function") return null;
  if (found.closest("[data-press='off']")) return null;
  if (found.matches(":disabled, [aria-disabled='true'], [aria-busy='true']")) return null;
  return found as HTMLElement;
}

function clearPress(doc: Document): void {
  const current = held.get(doc);
  current?.removeAttribute("data-pressing");
  held.delete(doc);
}

function holdPress(doc: Document, target: HTMLElement): void {
  const current = held.get(doc);
  if (current && current !== target) current.removeAttribute("data-pressing");
  target.setAttribute("data-pressing", "true");
  held.set(doc, target);
}

export function installPressFeedback(doc: Document): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.repeat || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = pressTarget(event.target);
    if (!target) return;
    holdPress(doc, target);
  };
  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " " && event.key !== "Escape") return;
    clearPress(doc);
  };
  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    const target = pressTarget(event.target);
    if (!target) return;
    holdPress(doc, target);
  };
  const onPointerUp = () => clearPress(doc);
  const onWindowBlur = () => clearPress(doc);
  const onVisibilityChange = () => {
    if (doc.hidden) clearPress(doc);
  };
  const onBlur = (event: FocusEvent) => {
    const current = held.get(doc);
    const target = asElement(event.target);
    if (!current || !target) return;
    if (target === current || current.contains(target)) clearPress(doc);
  };
  doc.addEventListener("keydown", onKeyDown, true);
  doc.addEventListener("keyup", onKeyUp, true);
  doc.addEventListener("pointerdown", onPointerDown, true);
  doc.addEventListener("pointerup", onPointerUp, true);
  doc.addEventListener("pointercancel", onPointerUp, true);
  doc.addEventListener("blur", onBlur, true);
  doc.addEventListener("lostpointercapture", onPointerUp, true);
  doc.addEventListener("visibilitychange", onVisibilityChange);
  doc.defaultView?.addEventListener("blur", onWindowBlur);
  return () => {
    clearPress(doc);
    doc.removeEventListener("keydown", onKeyDown, true);
    doc.removeEventListener("keyup", onKeyUp, true);
    doc.removeEventListener("pointerdown", onPointerDown, true);
    doc.removeEventListener("pointerup", onPointerUp, true);
    doc.removeEventListener("pointercancel", onPointerUp, true);
    doc.removeEventListener("blur", onBlur, true);
    doc.removeEventListener("lostpointercapture", onPointerUp, true);
    doc.removeEventListener("visibilitychange", onVisibilityChange);
    doc.defaultView?.removeEventListener("blur", onWindowBlur);
  };
}
