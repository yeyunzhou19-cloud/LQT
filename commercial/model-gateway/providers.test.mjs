import assert from "node:assert/strict";
import test from "node:test";
import { companyConverse } from "../hosted-converse.mjs";
import { routeLk666Chat } from "../lk666-route.mjs";

const messages = [{ role: "user", content: "hello" }];
const base = {
  LQT_OPENAI_API_KEY: "fixture-openai-key",
  LQT_ANTHROPIC_API_KEY: "fixture-anthropic-key",
  LQT_DEEPSEEK_API_KEY: "fixture-deepseek-key",
  LINGQITU_LK666_KEY: "fixture-legacy-key",
};

for (const provider of ["openai", "anthropic"]) {
  const claude = provider === "anthropic";
  const model = claude ? "claude-test" : "gpt-test";
  const keyName = claude ? "LQT_ANTHROPIC_API_KEY" : "LQT_OPENAI_API_KEY";
  const env = { ...base, LQT_DIRECT_PROVIDER: provider, LQT_DIRECT_APPROVED: provider, LQT_DIRECT_MODEL: model };
  const url = claude ? "https://api.anthropic.com/v1/messages" : "https://api.openai.com/v1/chat/completions";

  test(provider + " confines credentials, model and destination to the backend", async () => {
    const requests = [];
    const send = async (target, options) => {
      requests.push({ target, options });
      const text = "done " + env[keyName];
      return Response.json(claude ? { content: [{ type: "text", text }] } : { choices: [{ message: { content: text } }] });
    };
    const call = companyConverse(env, send);
    assert.equal(call.ready(), true);
    assert.deepEqual(await call({ brief: "hello" }), { text: "done [redacted]" });
    const result = await routeLk666Chat({ messages, maxTokens: 321, key: "client-key", url: "https://invalid.example" }, env, send);
    assert.equal(result.model, model);
    assert.equal(result.text, "done [redacted]");
    assert.equal(requests.length, 2);
    for (const [i, { target, options }] of requests.entries()) {
      assert.equal(target, url);
      assert.equal(options.redirect, "error");
      assert.deepEqual(options.headers, {
        "content-type": "application/json",
        ...(claude ? { "x-api-key": env[keyName], "anthropic-version": "2023-06-01" } : { authorization: "Bearer " + env[keyName] }),
      });
      const body = JSON.parse(options.body);
      assert.equal(body.model, model);
      assert.equal(body[claude ? "max_tokens" : "max_completion_tokens"], i ? 321 : 2048);
      assert.equal(body[claude ? "max_completion_tokens" : "max_tokens"], undefined);
      assert.doesNotMatch(options.body, /fixture-|client-key|invalid.example/);
    }
  });

  test(provider + " rejects misconfiguration and never retries elsewhere", async () => {
    const calls = [];
    const send = async target => { calls.push(target); return new Response("private", { status: 429 }); };
    for (const change of [{ LQT_DIRECT_APPROVED: undefined }, { LQT_DIRECT_MODEL: "other" },
      { LQT_DIRECT_PROVIDER: undefined }, { LQT_DIRECT_PROVIDER: "unknown" }, { [keyName]: "" }]) {
      const invalid = { ...env, ...change };
      assert.equal(companyConverse(invalid, send).ready(), false);
      assert.equal((await routeLk666Chat({ messages }, invalid, send)).ok, false);
    }
    for (const change of [{ model: "deepseek-flash" }, { protocol: claude ? "openai" : "anthropic" }]) {
      assert.equal((await routeLk666Chat({ messages, ...change }, env, send)).ok, false);
    }
    assert.deepEqual(calls, []);
    const result = await routeLk666Chat({ messages }, env, send);
    assert.equal(result.status, 429);
    assert.doesNotMatch(JSON.stringify(result), /private|fixture-/);
    assert.deepEqual(calls, [url]);
  });
}
