// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ finish: (_value: unknown) => {}, delta: (_text: string) => {} }));
vi.mock("@/lib/lingqitu-chat", () => ({
  readLingqituSession: () => "4".repeat(64),
  loadLingqituArchive: async () => null,
  completeLingqituChat: (_turns: unknown, _conversation: string, options: { onDelta(text: string): void }) => {
    fixture.delta = options.onDelta;
    return new Promise(resolve => { fixture.finish = resolve; });
  },
}));
vi.mock("@/lib/chat-payment-gate", () => ({ hostedChatBlocked: () => false }));
import { LingqituModelNote } from "./LingqituAccount";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("keeps Markdown blocks when a streamed reply settles", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(LingqituModelNote)));
    const input = container.querySelector("input")!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "Show the result");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    const text = "First paragraph.\n\nSecond paragraph.\n\n```txt\nline one\nline two\n```";
    await act(async () => fixture.delta(text));
    const markdown = () => container.querySelector(".chat-md");
    expect(markdown()?.querySelectorAll("p")).toHaveLength(2);
    expect(markdown()?.querySelector("pre")?.textContent).toContain("line one\nline two");
    await act(async () => fixture.finish({ ok: true, text, conversationId: "" }));
    expect(container.querySelectorAll(".chat-md")).toHaveLength(1);
    expect(markdown()?.querySelectorAll("p")).toHaveLength(2);
    expect(markdown()?.querySelector("pre")?.textContent).toContain("line one\nline two");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
