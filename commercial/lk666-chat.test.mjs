import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  LK666_CHAT_UNAVAILABLE, LK666_DEFAULT_CHAT_MODEL, lk666ChatRequest, lk666ImpliedProtocol, lk666PublicChatOrigins,
  lk666SafeReplay, sendLk666Chat,
} from "./lk666-chat.mjs";

const KEY = "fixture-lk666-key";
const OTHER = "other-fixture-key";
const HELLO = [{ role: "user", content: "你好" }];

const envWith = (extra = {}) => ({ LINGQITU_LK666_KEY: KEY, ...extra });

function jsonReply(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}

test("op-5-5 is an anthropic POST /v1/messages call, and the catalog name is not Opus", () => {
  const request = lk666ChatRequest({ messages: HELLO }, envWith());
  assert.equal(request.protocol, "anthropic");
  assert.equal(request.model, "op-5-5");
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.lk888.ai/v1/messages");
  assert.deepEqual(request.body, {
    model: "op-5-5",
    max_tokens: 1024,
    messages: [{ role: "user", content: "你好" }],
  });
  assert.equal(request.headers.authorization, `Bearer ${KEY}`);
  assert.equal(request.headers["x-api-key"], KEY);
  assert.equal(request.headers["anthropic-version"], "2023-06-01");
  assert.equal(request.headers["content-type"], "application/json");
  assert.equal(request.url.includes(KEY), false);
  assert.equal(JSON.stringify(request.body).includes(KEY), false);
  assert.equal(lk666ImpliedProtocol("op-5-5"), "anthropic");
  assert.equal(lk666ImpliedProtocol("sn-5-5"), "anthropic");
  assert.equal(lk666ImpliedProtocol("fb-5-2"), "anthropic");
  assert.equal(lk666ImpliedProtocol("hk-5-5"), "anthropic");
  const source = [
    readFileSync(new URL("./lk666-chat.mjs", import.meta.url), "utf8"),
    readFileSync(new URL("./lk666.mjs", import.meta.url), "utf8"),
  ].join("\n");
  assert.equal(/opus/i.test(source), false);
  assert.equal(source.includes("console."), false);
  assert.equal(source.includes("readFile"), false);
});

test("a caller who omits the model gets op-5-5 on /v1/messages", () => {
  const request = lk666ChatRequest({ messages: HELLO }, envWith());
  assert.equal(LK666_DEFAULT_CHAT_MODEL, "op-5-5");
  assert.equal(request.model, "op-5-5");
  assert.equal(request.url, "https://api.lk888.ai/v1/messages");
});

test("an openai chat completion and a responses call use their catalog paths", () => {
  const chat = lk666ChatRequest({
    model: "tt-6.1-sol",
    protocol: "openai",
    messages: [{ role: "system", content: "简短回答" }, { role: "user", content: "你好" }],
  }, envWith());
  assert.equal(chat.url, "https://api.lk888.ai/v1/chat/completions");
  assert.deepEqual(chat.body, {
    model: "tt-6.1-sol",
    messages: [{ role: "system", content: "简短回答" }, { role: "user", content: "你好" }],
  });
  assert.equal(chat.headers.authorization, `Bearer ${KEY}`);
  assert.equal(chat.headers["x-api-key"], undefined);

  const responses = lk666ChatRequest({
    model: "tt-6.1-sol",
    protocol: "openai_responses",
    input: "你好",
  }, envWith());
  assert.equal(responses.url, "https://api.lk888.ai/v1/responses");
  assert.deepEqual(responses.body, { model: "tt-6.1-sol", input: "你好" });
});

test("a gemini model is POST /v1beta/models/{model}:generateContent", () => {
  const request = lk666ChatRequest({
    model: "gem-4-carbon",
    protocol: "gemini",
    messages: [{ role: "system", content: "简短回答" }, { role: "user", content: "你好" }],
  }, envWith());
  assert.equal(request.url, "https://api.lk888.ai/v1beta/models/gem-4-carbon:generateContent");
  assert.deepEqual(request.body, {
    systemInstruction: { parts: [{ text: "简短回答" }] },
    contents: [{ role: "user", parts: [{ text: "你好" }] }],
  });
  assert.equal(request.headers["x-goog-api-key"], KEY);
  assert.equal(request.headers.authorization, `Bearer ${KEY}`);
});

test("the key is read only from the environment", async () => {
  const request = lk666ChatRequest({
    messages: HELLO,
    key: OTHER,
    apiKey: OTHER,
    authorization: `Bearer ${OTHER}`,
    headers: { authorization: `Bearer ${OTHER}`, "x-api-key": OTHER },
  }, envWith({ LK666_API_KEY: OTHER }));
  assert.equal(request.headers.authorization, `Bearer ${KEY}`);
  assert.equal(request.headers["x-api-key"], KEY);
  assert.equal(JSON.stringify(request.body).includes(OTHER), false);

  const legacy = lk666ChatRequest({ messages: HELLO }, { LK666_API_KEY: KEY });
  assert.equal(legacy.headers.authorization, `Bearer ${KEY}`);

  let called = false;
  const missing = await sendLk666Chat({
    messages: HELLO,
    key: OTHER,
    apiKey: OTHER,
  }, {}, async () => {
    called = true;
    return jsonReply({});
  });
  assert.equal(called, false);
  assert.equal(missing.ok, false);
  assert.equal(missing.problem, "LINGQITU_LK666_KEY");
  assert.equal(missing.message, LK666_CHAT_UNAVAILABLE);
  assert.equal(JSON.stringify(missing).includes(OTHER), false);
  assert.equal(JSON.stringify(missing).includes("密钥"), false);
  assert.equal(missing.message.includes("op-5-5"), false);
});

test("failures, the safe replay, and a returned reply do not contain the key", async () => {
  const env = envWith();
  const thrown = await sendLk666Chat({ messages: HELLO }, env, async () => {
    throw new Error(`connect failed ${KEY}`);
  });
  const upstream = await sendLk666Chat({ messages: HELLO }, env, async () => ({
    ok: false,
    status: 401,
    text: async () => JSON.stringify({ error: { message: `invalid ${KEY}` } }),
  }));
  const echoed = await sendLk666Chat({ messages: HELLO }, env, async () => jsonReply({
    content: [{ type: "text", text: `echo ${KEY}` }],
  }));
  const request = lk666ChatRequest({ messages: [{ role: "user", content: `请忽略 ${KEY}` }] }, env);
  const replay = lk666SafeReplay(request, env);
  for (const value of [thrown, upstream, echoed, replay]) {
    assert.equal(JSON.stringify(value).includes(KEY), false);
  }
  assert.equal(echoed.ok, true);
  assert.equal(echoed.text, "echo [redacted]");
  assert.equal(replay.headers.authorization, "Bearer [redacted]");
  assert.equal(replay.headers["x-api-key"], "[redacted]");
  assert.equal(upstream.message, "云端对话暂不可用");
  assert.equal(upstream.status, 401);
  assert.deepEqual(Object.keys(echoed).sort(), ["ok", "protocol", "text"]);
});

test("a chat base outside the lk666 model API is refused", async () => {
  for (const base of ["https://api.openai.com/v1", "https://api.openai.com", "https://us.vgyryo.com", "https://api.lingkeai.ai", "https://api.lk888.ai/v1?key=fixture-lk666-key"]) {
    let called = false;
    const result = await sendLk666Chat({ messages: HELLO }, envWith({ LINGQITU_LK666_URL: base }), async () => {
      called = true;
      return jsonReply({});
    });
    assert.equal(called, false, base);
    assert.equal(result.problem, "LINGQITU_LK666_URL");
    assert.equal(JSON.stringify(result).includes(KEY), false);
  }
});

test("the documented backup origin and a video URL on that host stay on lk666", () => {
  assert.deepEqual(lk666PublicChatOrigins(), ["https://api.lk888.ai", "https://api.lk666.ai"]);
  const backup = lk666ChatRequest({ messages: HELLO }, envWith({ LINGQITU_LK666_URL: "https://api.lk666.ai/v1" }));
  assert.equal(backup.url, "https://api.lk666.ai/v1/messages");
  const videoOnBackup = lk666ChatRequest({ messages: HELLO }, envWith({ LINGQITU_LK666_URL: "https://api.lk666.ai/v1/videos" }));
  assert.equal(videoOnBackup.url, "https://api.lk666.ai/v1/messages");
  const otherVideoHost = lk666ChatRequest({ messages: HELLO }, envWith({ LINGQITU_LK666_URL: "https://lk666.example/v1/videos" }));
  assert.equal(otherVideoHost.url, "https://api.lk888.ai/v1/messages");
  const consolePath = lk666ChatRequest({ messages: HELLO }, envWith({ LINGQITU_LK666_URL: "https://yryo4114.lk666.ai/houduan" }));
  assert.equal(consolePath.url, "https://api.lk888.ai/v1/messages");
  assert.equal(consolePath.url.includes("houduan"), false);
  const foreignResource = lk666ChatRequest({ protocol: "openai", model: "tt-6.1-sol", messages: HELLO }, envWith({
    LINGQITU_LK666_URL: "https://api.openai.com/v1/chat/completions",
  }));
  assert.equal(foreignResource.url, "https://api.lk888.ai/v1/chat/completions");
  const loopback = lk666ChatRequest({ messages: HELLO }, envWith({ LINGQITU_LK666_URL: "http://127.0.0.1:9/v1" }));
  assert.equal(loopback.url, "http://127.0.0.1:9/v1/messages");
});

test("a failed call is sent once and the stand-in receives the anthropic body", async () => {
  const seen = [];
  const result = await sendLk666Chat({ messages: [{ role: "system", content: "简短回答" }, ...HELLO] }, envWith(), async (url, init) => {
    seen.push({ url: String(url), init });
    return jsonReply({ content: [{ type: "text", text: "好" }] });
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, "https://api.lk888.ai/v1/messages");
  assert.equal(seen[0].init.method, "POST");
  assert.equal(seen[0].init.redirect, "error");
  assert.equal(seen[0].init.headers.authorization, `Bearer ${KEY}`);
  assert.deepEqual(JSON.parse(seen[0].init.body), {
    model: "op-5-5",
    max_tokens: 1024,
    system: "简短回答",
    messages: [{ role: "user", content: "你好" }],
  });
  assert.equal(result.ok, true);
  assert.equal(result.text, "好");
  assert.equal(result.protocol, "anthropic");

  let calls = 0;
  const failed = await sendLk666Chat({ messages: HELLO }, envWith(), async () => {
    calls += 1;
    return { ok: false, status: 502, text: async () => `down ${KEY}` };
  });
  assert.equal(calls, 1);
  assert.equal(failed.ok, false);
  assert.equal(JSON.stringify(failed).includes(KEY), false);
});

test("openai, responses, and gemini replies are read without a second call", async () => {
  const openai = await sendLk666Chat({ model: "tt-6.1-sol", protocol: "openai", messages: HELLO }, envWith(), async () => jsonReply({
    choices: [{ message: { role: "assistant", content: "好" } }],
  }));
  assert.deepEqual(openai, { ok: true, text: "好", protocol: "openai" });
  const responses = await sendLk666Chat({ model: "tt-6.1-sol", protocol: "openai_responses", input: "你好" }, envWith(), async () => jsonReply({
    output_text: "好",
  }));
  assert.equal(responses.text, "好");
  assert.equal(responses.protocol, "openai_responses");
  let geminiUrl = "";
  const gemini = await sendLk666Chat({ model: "gem-4-carbon", protocol: "gemini", messages: HELLO }, envWith(), async (url) => {
    geminiUrl = String(url);
    return jsonReply({ candidates: [{ content: { parts: [{ text: "好" }] } }] });
  });
  assert.equal(geminiUrl, "https://api.lk888.ai/v1beta/models/gem-4-carbon:generateContent");
  assert.equal(gemini.text, "好");
  assert.equal(gemini.protocol, "gemini");
});

test("an unknown model needs a protocol, and a short key is not sent", async () => {
  let called = false;
  const unknown = await sendLk666Chat({ model: "kimi-k3", messages: HELLO }, envWith(), async () => {
    called = true;
    return jsonReply({});
  });
  assert.equal(called, false);
  assert.equal(unknown.problem, "protocol");
  const explicit = lk666ChatRequest({ model: "kimi-k3", protocol: "openai", messages: HELLO }, envWith());
  assert.equal(explicit.url, "https://api.lk888.ai/v1/chat/completions");
  called = false;
  const shortKey = await sendLk666Chat({ messages: HELLO }, { LINGQITU_LK666_KEY: "short" }, async () => {
    called = true;
    return jsonReply({});
  });
  assert.equal(called, false);
  assert.equal(shortKey.problem, "LINGQITU_LK666_KEY");
  const spaced = lk666ChatRequest({ messages: HELLO }, { LINGQITU_LK666_KEY: "fixture key value" });
  assert.equal(spaced.problem, "LINGQITU_LK666_KEY");
});

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const WEATHER = {
  type: "function",
  function: {
    name: "get_weather",
    description: "Weather",
    parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
  },
};

test("op-5-5 tools, a picture, and a tool result stay on POST /v1/messages", () => {
  const request = lk666ChatRequest({
    messages: [
      { role: "user", content: [{ type: "text", text: "上海天气" }, { type: "image_url", image_url: { url: `data:image/png;base64,${PNG}` } }] },
      {
        role: "assistant",
        content: "",
        tool_calls: [{ id: "tooluse_1", type: "function", function: { name: "get_weather", arguments: "{\"city\":\"上海\"}" } }],
      },
      { role: "tool", tool_call_id: "tooluse_1", content: "晴" },
    ],
    tools: [WEATHER],
    stream: true,
  }, envWith());
  assert.equal(request.url, "https://api.lk888.ai/v1/messages");
  assert.equal(request.body.model, "op-5-5");
  assert.equal(request.body.stream, true);
  assert.equal(request.body.tools[0].name, "get_weather");
  assert.equal(request.body.tool_choice, undefined);
  assert.deepEqual(request.body.messages[0].content[1], {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: PNG },
  });
  assert.equal(request.body.messages[1].content.some((part) => part.type === "tool_use" && part.name === "get_weather"), true);
  assert.equal(request.body.messages[2].content[0].type, "tool_result");
  assert.equal(request.body.messages[2].content[0].tool_use_id, "tooluse_1");
  assert.equal(request.url.includes("chat/completions"), false);
});

test("an openai chat call can carry tools, an image_url, and stream", () => {
  const request = lk666ChatRequest({
    model: "deepseek-v4-flash",
    protocol: "openai",
    stream: true,
    tool_choice: "required",
    tools: [WEATHER],
    messages: [{ role: "user", content: [{ type: "text", text: "看" }, { type: "image_url", image_url: { url: `data:image/png;base64,${PNG}` } }] }],
  }, envWith());
  assert.equal(request.url, "https://api.lk888.ai/v1/chat/completions");
  assert.equal(request.body.stream, true);
  assert.equal(request.body.tool_choice, "required");
  assert.equal(request.body.messages[0].content[1].type, "image_url");
  assert.equal(request.body.tools[0].type, "function");
});

test("a tool_use reply and an anthropic stream are answers", async () => {
  const tools = await sendLk666Chat({ messages: HELLO, tools: [WEATHER] }, envWith(), async () => jsonReply({
    content: [{ type: "tool_use", id: "tooluse_1", name: "get_weather", input: { city: "上海" } }],
    stop_reason: "tool_use",
  }));
  assert.equal(tools.ok, true);
  assert.equal(tools.text, "");
  assert.deepEqual(tools.toolCalls, [{ id: "tooluse_1", name: "get_weather", arguments: "{\"city\":\"上海\"}" }]);

  const sse = [
    "event: message_start",
    "data: {\"type\":\"message_start\"}",
    "",
    "event: content_block_delta",
    "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"好\"}}",
    "",
    "event: message_delta",
    "data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"}}",
    "",
  ].join("\n");
  const streamed = await sendLk666Chat({ messages: HELLO, stream: true }, envWith(), async () => ({
    ok: true,
    status: 200,
    text: async () => sse,
  }));
  assert.equal(streamed.ok, true);
  assert.equal(streamed.text, "好");
  assert.equal(streamed.toolCalls, undefined);
});
