import assert from "node:assert/strict";
import test from "node:test";
import { domesticComputerAction, domesticHarnessCall, harnessRouteInput } from "./lk666-desktop.mjs";

const KEY = "fixture-lk666-key";
const HELLO = [{ role: "user", content: "你好" }];
const envWith = (extra = {}) => ({ LINGQITU_LK666_KEY: KEY, ...extra });

function jsonReply(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}

test("auto-route names no model, and a manual OP-5.5 pick does", async () => {
  assert.equal(harnessRouteInput({ messages: HELLO, stream: true }).model, undefined);
  assert.equal(harnessRouteInput({ model: "lingqitu-us", messages: HELLO }).model, undefined);
  assert.equal(harnessRouteInput({ model: "op-5-5", messages: HELLO }).model, "op-5-5");
  assert.equal(harnessRouteInput({ model: " sn-5-5 ", messages: HELLO }).model, "sn-5-5");
  assert.equal(harnessRouteInput({ model: "fb-5-2", messages: HELLO }).model, "fb-5-2");
  assert.equal(harnessRouteInput({ model: "hk-5-5", messages: HELLO }).model, "hk-5-5");
  assert.equal(harnessRouteInput({ model: "gpt-6.1-sol", messages: HELLO }).problem, "model");

  const seen = [];
  const auto = await domesticHarnessCall({ messages: HELLO, stream: true }, envWith(), async (url, init) => {
    seen.push({ url: String(url), body: JSON.parse(init.body) });
    return jsonReply({ content: [{ type: "text", text: "好" }] });
  });
  assert.equal(auto.ok, true);
  assert.equal(auto.contentType, "text/event-stream");
  assert.equal(auto.body.includes("op-5-5"), false);
  assert.equal(auto.body.includes("好"), true);
  assert.equal(seen[0].url, "https://api.lk888.ai/v1/messages");
  assert.equal(seen[0].body.model, "op-5-5");
  assert.equal(seen[0].body.stream, true);
  assert.equal(seen[0].body.max_tokens, 8192);

  const manual = await domesticHarnessCall({ model: "op-5-5", messages: HELLO, stream: true }, envWith(), async () => jsonReply({
    content: [{ type: "text", text: "好" }],
  }));
  assert.equal(manual.body.includes("\"model\":\"op-5-5\""), true);
  const other = await domesticHarnessCall({ model: "hk-5-5", messages: HELLO }, envWith(), async () => jsonReply({
    content: [{ type: "text", text: "好" }],
  }));
  assert.equal(other.body.includes("\"model\":\"hk-5-5\""), true);
  assert.equal(other.body.includes("op-5-5"), false);
  assert.equal(other.body.includes("sn-5-5"), false);
});

test("a leading assistant greeting is left off the domestic call", async () => {
  let sent;
  const result = await domesticHarnessCall({
    messages: [
      { role: "system", content: "你是灵启途。" },
      { role: "assistant", content: "Hi, I'm Probe." },
      { role: "user", content: "帮我看看今天有什么要做的" },
    ],
    stream: true,
  }, envWith(), async (url, init) => {
    sent = JSON.parse(init.body);
    assert.equal(String(url), "https://api.lk888.ai/v1/messages");
    return jsonReply({ content: [{ type: "text", text: "好" }] });
  });
  assert.equal(result.ok, true);
  assert.equal(sent.messages[0].role, "user");
  assert.equal(sent.messages[0].content, "帮我看看今天有什么要做的");
  assert.equal(JSON.stringify(sent).includes("Hi, I'm Probe."), false);
  assert.equal(sent.system, "你是灵启途。");
});

test("a 402 fails over inside the two domestic hosts and never calls the US path", async () => {
  const urls = [];
  let n = 0;
  const result = await domesticHarnessCall({ messages: HELLO, stream: true }, envWith(), async (url) => {
    urls.push(String(url));
    n += 1;
    if (n < 3) return jsonReply({ error: { message: "Insufficient balance" } }, 402);
    return jsonReply({ content: [{ type: "text", text: "好" }] });
  });
  assert.equal(result.ok, true);
  assert.deepEqual(urls, [
    "https://api.lk888.ai/v1/messages",
    "https://api.lk888.ai/v1/messages",
    "https://api.lk888.ai/v1/messages",
  ]);
  assert.equal(urls.some((url) => /openai|vgyryo|responses|computer-use/i.test(url)), false);
  assert.equal(result.body.includes("op-5-5"), false);
  assert.equal(result.body.includes("sn-5-5"), false);
  assert.equal(result.body.includes("fb-5-2"), false);
});

test("a screen step sends the screenshot as an image and a computer_action tool", async () => {
  const urls = [];
  const action = await domesticComputerAction({
    instruction: "打开浏览器",
    image: "aaaa",
    step: 1,
    width: 800,
    height: 600,
  }, envWith(), async (url, init) => {
    urls.push(String(url));
    const body = JSON.parse(init.body);
    assert.equal(body.model, "op-5-5");
    assert.equal(body.tool_choice, undefined);
    assert.equal(body.tools[0].name, "computer_action");
    assert.equal(body.messages[0].content[1].type, "image");
    assert.equal(body.messages[0].content[1].source.media_type, "image/jpeg");
    assert.equal(body.messages[0].content[1].source.data, "aaaa");
    assert.equal(JSON.stringify(body).includes("/v1/computer-use"), false);
    return jsonReply({
      content: [{ type: "tool_use", id: "tooluse_1", name: "computer_action", input: { type: "click", x: 3, y: 4, password: false } }],
    });
  });
  assert.deepEqual(action, { type: "click", x: 3, y: 4, password: false });
  assert.deepEqual(urls, ["https://api.lk888.ai/v1/messages"]);
  assert.equal(urls.some((url) => url.includes("computer-use") || url.includes("openai") || url.includes("vgyryo")), false);
});

test("a screen step accepts JSON text when the model does not call the tool", async () => {
  const action = await domesticComputerAction({ instruction: "完成了", image: "bbbb", step: 2 }, envWith(), async () => jsonReply({
    content: [{ type: "text", text: "{\"type\":\"done\",\"summary\":\"完成\",\"password\":false}" }],
  }));
  assert.deepEqual(action, { type: "done", summary: "完成", password: false });
});

test("harness publishes text before completion and delivers tools only after completion", async () => {
  let upstream;
  let first;
  const started = new Promise((resolve) => { first = resolve; });
  const body = new ReadableStream({ start(controller) { upstream = controller; } });
  const encoder = new TextEncoder();
  const send = (value) => upstream.enqueue(encoder.encode("data: " + JSON.stringify(value) + "\n\n"));
  const frames = [];
  const pending = domesticHarnessCall({
    messages: HELLO, stream: true,
    tools: [{ type: "function", function: { name: "inspect", parameters: { type: "object" } } }],
  }, envWith(), async () => new Response(body, { headers: { "content-type": "text/event-stream" } }), undefined, (frame) => {
    frames.push(frame);
    first();
  });
  send({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "你好" } });
  await started;
  assert.equal(frames.length, 1);
  assert.ok(frames[0].includes("你好"));
  assert.ok(!frames[0].includes("tool_calls"));
  send({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "test_tool", name: "inspect", input: {} } });
  send({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"name":' } });
  send({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '"fixture"}' } });
  send({ type: "content_block_stop", index: 1 });
  send({ type: "message_stop" });
  const result = await pending;
  assert.equal(result.ok, true);
  assert.ok(!result.body.includes("你好"));
  assert.ok(result.body.includes("tool_calls"));
  assert.ok(result.body.includes("fixture"));
  assert.ok(result.body.includes("[DONE]"));
});

test("harness never marks an incomplete streamed reply as finished", async () => {
  let calls = 0;
  const frames = [];
  const result = await domesticHarnessCall({ messages: HELLO, stream: true }, envWith(), async () => {
    calls++;
    return new Response("data: " + JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "partial" } }) + "\n\n", { headers: { "content-type": "text/event-stream" } });
  }, undefined, (frame) => frames.push(frame));
  assert.equal(calls, 1);
  assert.equal(result.ok, false);
  assert.equal(frames.length, 1);
  assert.ok(!frames[0].includes("[DONE]"));
});
