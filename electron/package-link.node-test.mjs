import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { packageUrlFromCommandLine, packageUrlFromDeepLink, paySuccessFromCommandLine, paySuccessFromDeepLink } from "./package-link.mjs";

describe("BotMRR package deep links", () => {
  it("accepts a public GitHub package URL", () => {
    const target = "https://raw.githubusercontent.com/acme/bots/main/reddit-lead-miner.md";
    assert.equal(packageUrlFromDeepLink(`lingqitu://install?url=${encodeURIComponent(target)}`), target);
    assert.equal(packageUrlFromCommandLine(["lingqitu", "--flag", `lingqitu://install?url=${encodeURIComponent(target)}`]), target);
  });

  it("rejects other commands, hosts, protocols, credentials, and unsupported file types", () => {
    assert.equal(packageUrlFromDeepLink("lingqitu://settings"), null);
    assert.equal(packageUrlFromDeepLink("lingqitu://install?url=https://evil.example/bot.json"), null);
    assert.equal(packageUrlFromDeepLink("lingqitu://install?url=http://raw.githubusercontent.com/a/b/main/bot.json"), null);
    assert.equal(packageUrlFromDeepLink("lingqitu://install?url=https://user@example.com/bot.json"), null);
    assert.equal(packageUrlFromDeepLink("lingqitu://install?url=https://github.com/acme/bot/run.sh"), null);
    assert.equal(packageUrlFromDeepLink("lingqitu://install?url=https://x.ai/bot/d8OshqLZvtcKDcNluPuyo"), null);
    assert.equal(paySuccessFromDeepLink("lingqitu://pay/success"), true);
    assert.equal(paySuccessFromCommandLine(["lingqitu", "lingqitu://pay/success"]), true);
    assert.equal(paySuccessFromDeepLink("lingqitu://pay/success?order=1"), false);
    assert.equal(packageUrlFromDeepLink("lingqitu://pay/success"), null);
  });
});
