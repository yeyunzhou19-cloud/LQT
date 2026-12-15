import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const codeBlock = readFileSync(new URL("./CodeBlock.tsx", import.meta.url), "utf8");
const markdown = readFileSync(new URL("./ChatMarkdown.tsx", import.meta.url), "utf8");

describe("chat rendering freshness contract", () => {
  it("only displays syntax highlighting for the current source key", () => {
    expect(codeBlock).toContain("highlightable && highlight?.key === key ? highlight.html : null");
    expect(codeBlock).toContain("setHighlight({ key, html: cached })");
    expect(codeBlock).toContain("setHighlight({ key, html: out })");
  });

  it("only displays diagrams and errors for the current source and skin epoch", () => {
    expect(markdown).toContain("result?.code === code && result.epoch === skinEpoch");
    expect(markdown).toContain("setResult({ code, epoch: skinEpoch, svg: cached, error: null })");
    expect(markdown).toContain("setResult({ code, epoch: skinEpoch, svg: out.svg, error: null })");
    expect(markdown).toContain("setResult({ code, epoch: skinEpoch, svg: null, error:");
  });
});
