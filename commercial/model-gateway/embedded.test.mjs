import assert from "node:assert/strict";
import test from "node:test";
import { companyConverse } from "../hosted-converse.mjs";
import { routeLk666Chat } from "../lk666-route.mjs";

const env = { LQT_DEEPSEEK_API_KEY: "isolated-test-key" };
const messages = [{ role: "user", content: "hello" }];

test("one LQT server secret suffices for a hosted task", async () => {
  const call = companyConverse(env, async (url, options) => {
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    assert.equal(options.headers.authorization, "Bearer isolated-test-key");
    assert.equal(options.redirect, "error");
    const body = JSON.parse(options.body);
    assert.equal(body.model, "deepseek-flash");
    assert.equal(body.max_tokens, 2048);
    assert.match(body.messages[0].content, /hello/);
    return Response.json({ choices: [{ message: { content: "done isolated-test-key" } }] });
  });
  assert.equal(call.ready(), true);
  assert.deepEqual(await call({ brief: "hello" }), { text: "done [redacted]" });
});

test("explicit model and streamed messages use the selected protocol", async () => {
  const result = await routeLk666Chat({ messages, protocol: "anthropic", model: "deepseek-v4-pro", stream: true }, env,
    async (url, options) => {
      assert.equal(url, "https://api.deepseek.com/anthropic/v1/messages");
      assert.equal(options.headers["x-api-key"], env.LQT_DEEPSEEK_API_KEY);
      assert.equal(JSON.parse(options.body).stream, true);
      return new Response('data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n');
    });
  assert.equal(result.text, "ok");
  assert.equal(result.model, "deepseek-v4-pro");
});

test("never silently switch a requested model or retry at an old provider", async () => {
  const both = { ...env, LINGQITU_LK666_KEY: "legacy-test-key" };
  let calls = 0;
  const send = async () => { calls++; return new Response("private", { status: 503 }); };
  for (const extra of [{ model: "other" }, { maxTokens: 4097 }, { protocol: "unknown" }]) {
    assert.equal((await routeLk666Chat({ messages, ...extra }, both, send)).ok, false);
  }
  assert.equal(calls, 0);
  const result = await routeLk666Chat({ messages }, both, send);
  assert.equal(calls, 1);
  assert.equal(result.ok, false);
  assert.doesNotMatch(JSON.stringify(result), /private|test-key/);
  assert.equal(companyConverse({ ...both, LQT_DEEPSEEK_API_KEY: " " }, send).ready(), false);
});
