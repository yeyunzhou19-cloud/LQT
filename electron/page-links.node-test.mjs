import assert from "node:assert/strict";
import test from "node:test";
import { createPageLinks } from "./page-links.mjs";
import { packageUrlFromCommandLine, packageUrlFromDeepLink, paySuccessFromCommandLine, paySuccessFromDeepLink } from "./package-link.mjs";

function harness(ready = false) {
  const sent = [];
  let reveals = 0;
  const state = { ready };
  const links = createPageLinks({
    send: (win, channel, value) => {
      if (!state.ready) return false;
      sent.push([win, channel, value]);
      return true;
    },
    reveal: () => { reveals += 1; },
    window: () => "main",
    links: [
      { channel: "package:install", fromArgs: packageUrlFromCommandLine, fromUrl: packageUrlFromDeepLink },
      { channel: "pay:success", fromArgs: paySuccessFromCommandLine, fromUrl: (raw) => paySuccessFromDeepLink(raw)?.orderId ?? null },
    ],
  });
  return { links, sent, state, reveals: () => reveals };
}

test("a link waits until the page takes it, then is sent once", () => {
  const h = harness();
  assert.equal(h.links.fromUrl("lingqitu://pay/success?orderId=o123"), true);
  assert.equal(h.reveals(), 1);
  assert.deepEqual(h.sent, []);
  h.state.ready = true;
  h.links.deliver("other");
  h.links.deliver();
  assert.deepEqual(h.sent, [["other", "pay:success", "o123"]]);
});

test("a pay link without an order still reaches the page, and unknown links are left alone", () => {
  const h = harness(true);
  assert.equal(h.links.fromUrl("lingqitu://pay/success"), true);
  assert.deepEqual(h.sent, [["main", "pay:success", ""]]);
  assert.equal(h.links.fromUrl("https://example.com"), false);
  assert.equal(h.links.fromUrl("lingqitu://pay/success?orderId=o1", "package:install"), false);
  assert.equal(h.reveals(), 1);
});

test("a second launch's arguments queue each link without revealing", () => {
  const h = harness();
  h.links.fromArgs(["app", "lingqitu://pay/success?orderId=o9"]);
  h.links.fromArgs(["app", "lingqitu://pay/success?orderId=o10"]);
  assert.equal(h.reveals(), 0);
  h.state.ready = true;
  h.links.deliver();
  assert.deepEqual(h.sent, [["main", "pay:success", "o10"]]);
});
