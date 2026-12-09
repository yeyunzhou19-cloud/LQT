import assert from "node:assert/strict";
import test from "node:test";

import { companyConverse } from "./hosted-converse.mjs";

const KEY = "fixture-lk666-key";

function reply(text) {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ content: [{ type: "text", text }] }),
  };
}

test("a missing company key does not fetch and reports converse unavailable", async () => {
  let called = 0;
  const call = companyConverse({}, async () => { called += 1; return reply("不会发出"); });
  assert.equal(call.ready(), false);
  assert.deepEqual(await call({ brief: "列出事项", doneWhen: "有来源", memories: [{ content: "每周一交周报" }] }), { unavailable: true });
  assert.equal(called, 0);
  assert.equal(companyConverse({ LINGQITU_LK666_KEY: "   ", LK666_API_KEY: "" }).ready(), false);
});

test("LK666_API_KEY is used only when LINGQITU_LK666_KEY is empty, and the prompt stays on lk666", async () => {
  assert.equal(companyConverse({ LK666_API_KEY: KEY }).ready(), true);
  assert.equal(companyConverse({ LINGQITU_LK666_KEY: KEY, LK666_API_KEY: "other-key" }).ready(), true);
  const seen = [];
  const call = companyConverse({ LINGQITU_LK666_KEY: KEY }, async (url, init) => {
    seen.push({ url: String(url), init });
    return reply(`记下了 ${KEY}`);
  });
  const result = await call({
    brief: "列出事项",
    doneWhen: "有来源",
    memories: [{ content: "每周一交周报" }, { content: "" }],
  });
  assert.equal(result.text.includes(KEY), false);
  assert.match(result.text, /记下了/);
  assert.equal(seen.length, 1);
  const host = new URL(seen[0].url).hostname;
  assert.equal(host === "api.lk888.ai" || host === "api.lk666.ai", true);
  assert.equal(host.includes("openai"), false);
  const body = JSON.parse(seen[0].init.body);
  const packed = JSON.stringify(body);
  assert.match(packed, /列出事项/);
  assert.match(packed, /有来源/);
  assert.match(packed, /每周一交周报/);
  assert.equal(packed.includes(KEY), false);
  assert.equal(seen[0].init.headers.authorization, `Bearer ${KEY}`);
});

test("an empty model reply is not turned into evidence", async () => {
  const call = companyConverse({ LINGQITU_LK666_KEY: KEY }, async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ content: [{ type: "tool_use", id: "call_1", name: "done", input: {} }] }),
  }));
  assert.equal(await call({ brief: "列出事项", doneWhen: "有来源", memories: [] }), null);
});
