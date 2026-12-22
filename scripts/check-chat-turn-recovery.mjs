import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createChatContext, chatSessionKey } from "../server/drivers/chat-turn-context.ts";
import { chatCheckpoint } from "../server/drivers/chat-turn-checkpoint.ts";
import { createChatModelAdapter } from "../server/drivers/chat-model-adapter.ts";
import { createModelRoutes, ModelRouteRefused } from "../server/drivers/openai-responses.ts";

test("context replays notes only for the same bot", () => {
  const assemble = createChatContext("i", false, () => undefined);
  const input = { botId: "a", threadId: "t", systemStable: "base", systemVolatile: "private-A", text: "hello" };
  assemble(input);
  const next = { ...input, text: "next", systemVolatile: "", transcript: [{ role: "user", text: "hello" }] };
  assert.match(assemble(next)[1].content, /private-A/);
  assert.doesNotMatch(JSON.stringify(assemble({ ...next, botId: "b" })), /private-A/);
  assert.notEqual(chatSessionKey("i", input), chatSessionKey("j", input));
});

test("unconfirmed calls survive reopening and cannot clear on finish alone", t => {
  const root = mkdtempSync(join(tmpdir(), "chat-recovery-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const open = () => chatCheckpoint(root, "a");
  const first = open();
  assert.equal(first.recovering, false);
  first.begin();
  assert.equal(first.recovering, true);
  first.finish();
  assert.equal(chatCheckpoint(root, "b").recovering, false);
  const resumed = open();
  assert.equal(resumed.recovering, true);
  resumed.finish();
  assert.equal(open().recovering, true);
  resumed.begin();
  resumed.observed();
  resumed.finish();
  assert.equal(open().recovering, false);
});

for (const partial of [true, false]) test("route refusal with partial output = " + partial, async () => {
  const options = { apiUrl: "https://api.openai.com/v1", driverKind: "fake" };
  const calls = [];
  const complete = createChatModelAdapter(options, async (route, messages, model, stream, signal, delta) => {
    calls.push(route);
    if (calls.length === 1) {
      if (partial) delta("partial", "assistant_text");
      throw new ModelRouteRefused("tools-need-responses", "fixture");
    }
    return { text: "ok" };
  }, createModelRoutes(options.apiUrl));
  const run = complete([], "fixture", true, undefined, () => {}, [{}]);
  if (partial) await assert.rejects(run, ModelRouteRefused);
  else assert.equal((await run).text, "ok");
  assert.deepEqual(calls, partial ? ["chat"] : ["chat", "responses"]);
});
