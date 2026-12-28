/** One company lk666 chat call for a model the caller names.
 *
 * Protocols, from the public catalog and calls checked on 2026-11-28:
 * - anthropic: POST /v1/messages, `x-api-key` and `anthropic-version: 2023-06-01`.
 *   op / sn / hk / fb prefix models use this path. Catalog id `op-5-5`, display
 *   name OP-5.5, is the default. Tools, tool results, image blocks, and
 *   `stream: true` are part of this body.
 * - openai: POST /v1/chat/completions, bearer. tt-prefix models use this path.
 *   Tools, an image_url data URI, and `stream: true` are part of this body.
 * - openai_responses: POST /v1/responses, body `{ model, input }`. The desktop
 *   default path does not use it.
 * - gemini: POST /v1beta/models/{model}:generateContent, `x-goog-api-key`.
 *
 * These hosts have no computer-use route. The site also accepts
 * `Authorization: Bearer` on every protocol, and uses that header when more
 * than one auth header is present. One call goes to the origin
 * `lk666ChatOrigin` selects. `lk666PublicChatOrigins` is the list a later
 * router can walk. */

import { directConfig, lqtDirectKey } from "./model-gateway/registry.mjs";
export { lqtDirectKey };
import { metered } from "./model-gateway/usage.mjs";
import { readChatStream } from "./chat-stream.mjs";
import { LK666_CHAT_ORIGINS, lk666ChatOrigin, lk666Key, redactLk666Secret } from "./lk666.mjs";

export const LK666_DEFAULT_CHAT_MODEL = "op-5-5";
export const LK666_CHAT_UNAVAILABLE = "云端对话暂不可用";

/** Official model API, then the documented backup. A later router may walk this. */
export function lk666PublicChatOrigins() {
  return [...LK666_CHAT_ORIGINS];
}

/** 2026-11-16 public catalog: these ids use anthropic POST /v1/messages. */
const ANTHROPIC_MODELS = new Set([
  "fb-5", "fb-5-1", "fb-5-2",
  "hk-4.5", "hk-5-5",
  "op-4-5", "op-4-6", "op-4-7", "op-4-8", "op-5", "op-5-5",
  "sn-4-6", "sn-5", "sn-5-5",
]);

const PROTOCOLS = new Set(["anthropic", "openai", "openai_responses", "gemini"]);
const ROLES = new Set(["system", "user", "assistant", "tool"]);
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
const MAX_MESSAGES = 200;
const MAX_CHARS = 200_000;
const DEFAULT_MAX_TOKENS = 1024;

const IMAGE_DATA = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/;
const MAX_IMAGE_CHARS = 32_000_000;
const MAX_TOOLS = 128;
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;

const problem = (name) => ({ problem: name });

function chatKey(env) {
  const key = lk666Key(env);
  if (key.length < 8 || key.length > 2000 || /\s/u.test(key)) return "";
  return key;
}

export function lk666ImpliedProtocol(model) {
  if (model === undefined || model === "") return "anthropic";
  if (typeof model !== "string" || !MODEL_ID.test(model.trim())) return "";
  return ANTHROPIC_MODELS.has(model.trim()) ? "anthropic" : "";
}

function modelOf(value) {
  if (value === undefined || value === "") return LK666_DEFAULT_CHAT_MODEL;
  if (typeof value !== "string") return "";
  const model = value.trim();
  return MODEL_ID.test(model) ? model : "";
}

function protocolOf(model, requested) {
  if (requested === undefined || requested === "") return lk666ImpliedProtocol(model);
  return PROTOCOLS.has(requested) ? requested : "";
}

function imagePart(part) {
  if (!part || part.type !== "image_url") return null;
  const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url;
  if (typeof url !== "string") return null;
  const match = IMAGE_DATA.exec(url);
  if (!match || match[2].length > MAX_IMAGE_CHARS) return null;
  return { type: "image", source: { type: "base64", media_type: match[1], data: match[2] } };
}

function contentOf(row) {
  if (typeof row.content === "string") return row.content;
  if (row.content == null) return "";
  if (!Array.isArray(row.content)) return null;
  const parts = [];
  for (const part of row.content) {
    if (part?.type === "text" && typeof part.text === "string") parts.push({ type: "text", text: part.text });
    else if (part?.type === "image_url") {
      if (!imagePart(part)) return null;
      const url = typeof part.image_url === "string" ? part.image_url : part.image_url.url;
      parts.push({ type: "image_url", image_url: { url } });
    } else return null;
  }
  return parts;
}

function toolCallOf(call) {
  const name = call?.function?.name;
  const id = call?.id;
  const args = call?.function?.arguments;
  if (typeof id !== "string" || !id || id.length > 256) return null;
  if (typeof name !== "string" || !TOOL_NAME.test(name)) return null;
  if (typeof args !== "string" || args.length > 256_000) return null;
  try {
    const parsed = JSON.parse(args);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  } catch { return null; }
  return { id, type: "function", function: { name, arguments: args } };
}

function messagesOf(input) {
  const rows = input?.messages;
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_MESSAGES) return null;
  const messages = [];
  let chars = 0;
  let images = 0;
  for (const row of rows) {
    if (!row || typeof row.role !== "string" || !ROLES.has(row.role)) return null;
    const content = contentOf(row);
    if (content == null) return null;
    const text = typeof content === "string" ? content : content.filter((part) => part.type === "text").map((part) => part.text).join("");
    const picture = typeof content === "string" ? 0 : content.filter((part) => part.type === "image_url").reduce((sum, part) => sum + part.image_url.url.length, 0);
    chars += text.length;
    images += picture;
    if (chars > MAX_CHARS || images > MAX_IMAGE_CHARS) return null;
    const calls = [];
    if (Array.isArray(row.tool_calls)) {
      for (const call of row.tool_calls) {
        const next = toolCallOf(call);
        if (!next) return null;
        calls.push(next);
      }
    }
    if (row.role === "tool") {
      if (typeof row.tool_call_id !== "string" || !row.tool_call_id || !text.trim() && picture === 0) return null;
    } else if (!text.trim() && picture === 0 && !calls.length) return null;
    const message = { role: row.role, content };
    if (calls.length) message.tool_calls = calls;
    if (row.role === "tool") message.tool_call_id = row.tool_call_id;
    messages.push(message);
  }
  return messages.some((row) => row.role === "user" || row.role === "tool") ? messages : null;
}

function asBlocks(content) {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  return content.flatMap((part) => {
    if (part.type === "image_url") {
      const image = imagePart(part);
      return image ? [image] : [];
    }
    return part.text ? [{ type: "text", text: part.text }] : [];
  });
}

function plainText(blocks) {
  return blocks.length === 1 && blocks[0].type === "text" ? blocks[0].text : null;
}

function mergeContent(previous, next) {
  const left = typeof previous === "string" ? [{ type: "text", text: previous }] : previous;
  const right = typeof next === "string" ? [{ type: "text", text: next }] : next;
  return [...left, ...right];
}

function anthropicDialogue(messages) {
  const system = messages.filter((row) => row.role === "system").map((row) => (typeof row.content === "string" ? row.content : "")).filter(Boolean).join("\n\n");
  const dialogue = [];
  const push = (role, content) => {
    if (content == null || content === "" || (Array.isArray(content) && !content.length)) return;
    const last = dialogue.at(-1);
    if (last?.role === role) last.content = mergeContent(last.content, content);
    else dialogue.push({ role, content });
  };
  let started = false;
  for (const row of messages) {
    if (row.role === "system") continue;
    if (!started) {
      if (row.role !== "user") continue;
      started = true;
    }
    if (row.role === "tool") {
      const blocks = asBlocks(row.content);
      const content = plainText(blocks) ?? blocks;
      push("user", [{ type: "tool_result", tool_use_id: row.tool_call_id, content }]);
      continue;
    }
    if (row.role === "assistant" && row.tool_calls?.length) {
      const blocks = asBlocks(row.content);
      for (const call of row.tool_calls) {
        const input = JSON.parse(call.function.arguments);
        blocks.push({ type: "tool_use", id: call.id, name: call.function.name, input });
      }
      push("assistant", blocks);
      continue;
    }
    const blocks = asBlocks(row.content);
    push(row.role === "assistant" ? "assistant" : "user", plainText(blocks) ?? blocks);
  }
  if (!dialogue.length || dialogue[0].role !== "user") return null;
  return { system, messages: dialogue };
}

function schemaOf(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : { type: "object", properties: {} };
}

function toolsOf(input, protocol) {
  if (input?.tools === undefined) return undefined;
  if (!Array.isArray(input.tools) || input.tools.length > MAX_TOOLS) return null;
  if (!input.tools.length) return undefined;
  const tools = [];
  for (const tool of input.tools) {
    const named = tool?.type === "function" ? tool.function : tool;
    const name = typeof named?.name === "string" ? named.name : "";
    if (!TOOL_NAME.test(name)) return null;
    const description = typeof named?.description === "string" ? named.description : "";
    const schema = schemaOf(named?.input_schema ?? named?.parameters);
    if (protocol === "anthropic") tools.push({ name, ...(description ? { description } : {}), input_schema: schema });
    else if (protocol === "openai") tools.push({ type: "function", function: { name, ...(description ? { description } : {}), parameters: schema } });
    else return null;
  }
  return tools;
}

function toolChoiceOf(input, protocol) {
  const choice = input?.toolChoice !== undefined ? input.toolChoice : input?.tool_choice;
  if (choice === undefined) return undefined;
  if (protocol === "anthropic") {
    if (choice === "auto" || choice === "none") return { type: choice };
    if (choice === "required") return { type: "any" };
    if (choice?.type === "function" && typeof choice.function?.name === "string" && TOOL_NAME.test(choice.function.name)) {
      return { type: "tool", name: choice.function.name };
    }
    if (choice?.type === "auto" || choice?.type === "any") return { type: choice.type };
    if (choice?.type === "tool" && typeof choice.name === "string" && TOOL_NAME.test(choice.name)) return { type: "tool", name: choice.name };
    return null;
  }
  if (protocol === "openai") {
    if (choice === "auto" || choice === "none" || choice === "required") return choice;
    if (choice?.type === "function" && typeof choice.function?.name === "string") return { type: "function", function: { name: choice.function.name } };
    return null;
  }
  return null;
}

function anthropicBody(model, messages, maxTokens, tools, toolChoice, stream) {
  const dialogue = anthropicDialogue(messages);
  if (!dialogue) return null;
  return {
    model,
    max_tokens: maxTokens,
    ...(dialogue.system ? { system: dialogue.system } : {}),
    messages: dialogue.messages,
    ...(tools ? { tools } : {}),
    ...(toolChoice ? { tool_choice: toolChoice } : {}),
    ...(stream ? { stream: true } : {}),
  };
}

function responsesBody(model, input, messages) {
  if (typeof input === "string") {
    if (!input.trim() || input.length > MAX_CHARS) return null;
    return { model, input };
  }
  if (!messages) return null;
  return { model, input: messages };
}

function geminiBody(messages) {
  if (messages.some((row) => typeof row.content !== "string")) return null;
  const system = messages.filter((row) => row.role === "system").map((row) => row.content).join("\n\n");
  const contents = messages.filter((row) => row.role !== "system").map((row) => ({
    role: row.role === "assistant" ? "model" : "user",
    parts: [{ text: row.content }],
  }));
  if (!contents.length) return null;
  return {
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    contents,
  };
}

function maxTokensOf(value) {
  if (value === undefined) return DEFAULT_MAX_TOKENS;
  if (!Number.isInteger(value) || value < 1 || value > 128_000) return 0;
  return value;
}

function chatEndpoint(origin, pathname) {
  const url = new URL(origin);
  url.pathname = pathname;
  url.search = "";
  url.hash = "";
  return url.href;
}

function headersFor(protocol, key) {
  const headers = { "content-type": "application/json", authorization: `Bearer ${key}` };
  if (protocol === "anthropic") {
    headers["x-api-key"] = key;
    headers["anthropic-version"] = "2023-06-01";
  } else if (protocol === "gemini") {
    headers["x-goog-api-key"] = key;
  }
  return headers;
}

function extrasOf(input, protocol) {
  const tools = toolsOf(input, protocol);
  if (tools === null) return null;
  const toolChoice = toolChoiceOf(input, protocol);
  if (toolChoice === null) return null;
  const required = toolChoice?.type === "function" ? toolChoice.function.name : toolChoice?.name;
  if (required !== undefined && !tools?.some(tool => (tool.function?.name ?? tool.name) === required)) return null;
  return { tools, toolChoice, stream: input?.stream === true };
}

function bodyFor(protocol, model, input, messages) {
  const extras = protocol === "anthropic" || protocol === "openai" ? extrasOf(input, protocol) : { tools: undefined, toolChoice: undefined, stream: false };
  if (!extras) return null;
  if (protocol === "anthropic") {
    const maxTokens = maxTokensOf(input?.maxTokens);
    if (!maxTokens || !messages) return null;
    return { path: "/v1/messages", body: anthropicBody(model, messages, maxTokens, extras.tools, extras.toolChoice, extras.stream) };
  }
  if (protocol === "openai") {
    if (!messages) return null;
    return {
      path: "/v1/chat/completions",
      body: {
        model,
        messages,
        ...(extras.tools ? { tools: extras.tools } : {}),
        ...(extras.toolChoice !== undefined ? { tool_choice: extras.toolChoice } : {}),
        ...(extras.stream ? { stream: true } : {}),
      },
    };
  }
  if (protocol === "openai_responses") {
    const body = responsesBody(model, input?.input, messages);
    return body ? { path: "/v1/responses", body } : null;
  }
  if (protocol === "gemini") {
    if (!messages) return null;
    const body = geminiBody(messages);
    return body ? { path: `/v1beta/models/${encodeURIComponent(model)}:generateContent`, body } : null;
  }
  return null;
}

/** The request that would be sent. `problem` is set instead of calling. */
export function lk666ChatRequest(input, env = process.env) {
  const model = modelOf(input?.model);
  if (!model) return problem("model");
  const protocol = protocolOf(model, input?.protocol);
  if (!protocol) return problem("protocol");
  const key = chatKey(env);
  if (!key) return problem("LINGQITU_LK666_KEY");
  const origin = lk666ChatOrigin(env);
  if (origin.problem) return problem(origin.problem);
  const messages = messagesOf(input);
  if (!messages && !(protocol === "openai_responses" && typeof input?.input === "string")) return problem("messages");
  const built = bodyFor(protocol, model, input, messages);
  if (!built?.body) return problem(protocol === "anthropic" && maxTokensOf(input?.maxTokens) === 0 ? "maxTokens" : "messages");
  return {
    url: chatEndpoint(origin.origin, built.path),
    method: "POST",
    headers: headersFor(protocol, key),
    body: built.body,
    protocol,
    model,
  };
}

/** A copy safe to put in a fixture or a log. Auth headers are redacted. */
export function lk666SafeReplay(request, env = process.env) {
  if (!request || request.problem) return { problem: request?.problem ?? "request" };
  const headers = { ...request.headers };
  if ("authorization" in headers) headers.authorization = "Bearer [redacted]";
  if ("x-api-key" in headers) headers["x-api-key"] = "[redacted]";
  if ("x-goog-api-key" in headers) headers["x-goog-api-key"] = "[redacted]";
  return redactLk666Secret({
    url: request.url,
    method: request.method,
    headers,
    body: request.body,
    protocol: request.protocol,
    model: request.model,
  }, chatKey(env));
}

function unavailable(name, status) {
  return {
    ok: false,
    problem: name,
    ...(Number.isInteger(status) ? { status } : {}),
    message: LK666_CHAT_UNAVAILABLE,
  };
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => typeof part?.text === "string" ? part.text : "").join("");
}

function callRow(id, name, args) {
  if (typeof id !== "string" || !id || typeof name !== "string" || !TOOL_NAME.test(name)) return null;
  const argumentsText = typeof args === "string" ? args : JSON.stringify(args ?? {});
  if (argumentsText.length > 256_000) return null;
  return { id, name, arguments: argumentsText };
}

function replyParts(protocol, row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return { text: "", toolCalls: [] };
  if (protocol === "anthropic") {
    const content = Array.isArray(row.content) ? row.content : [];
    const text = content.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("") || textOf(row.content);
    const toolCalls = content.flatMap((part) => {
      if (part?.type !== "tool_use") return [];
      const call = callRow(part.id, part.name, part.input ?? {});
      return call ? [call] : [];
    });
    return { text, toolCalls };
  }
  if (protocol === "openai") {
    const message = row.choices?.[0]?.message;
    const calls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
    return {
      text: textOf(message?.content),
      toolCalls: calls.flatMap((call) => {
        const next = callRow(call?.id, call?.function?.name, call?.function?.arguments ?? "");
        return next ? [next] : [];
      }),
    };
  }
  if (protocol === "openai_responses") {
    if (typeof row.output_text === "string" && row.output_text) return { text: row.output_text, toolCalls: [] };
    const output = Array.isArray(row.output) ? row.output : [];
    return { text: output.map((item) => textOf(item?.content)).filter(Boolean).join(""), toolCalls: [] };
  }
  if (protocol === "gemini") {
    const parts = row.candidates?.[0]?.content?.parts;
    return { text: Array.isArray(parts) ? parts.map((part) => typeof part?.text === "string" ? part.text : "").join("") : "", toolCalls: [] };
  }
  return { text: "", toolCalls: [] };
}

function sseEvents(raw) {
  const events = [];
  for (const line of raw.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    try { events.push(JSON.parse(data)); } catch { /* a keep-alive line is not a reply */ }
  }
  return events;
}

function streamParts(protocol, raw) {
  const events = sseEvents(raw);
  if (protocol === "openai") {
    let text = "";
    const calls = new Map();
    for (const event of events) {
      const delta = event?.choices?.[0]?.delta;
      if (typeof delta?.content === "string") text += delta.content;
      const rows = Array.isArray(delta?.tool_calls) ? delta.tool_calls : [];
      for (const row of rows) {
        const index = Number.isInteger(row?.index) ? row.index : calls.size;
        const call = calls.get(index) ?? { id: "", name: "", arguments: "" };
        if (typeof row?.id === "string") call.id = row.id;
        if (typeof row?.function?.name === "string") call.name += row.function.name;
        if (typeof row?.function?.arguments === "string") call.arguments += row.function.arguments;
        calls.set(index, call);
      }
    }
    return { text, toolCalls: [...calls.values()].flatMap((call) => { const next = callRow(call.id, call.name, call.arguments); return next ? [next] : []; }) };
  }
  let text = "";
  const blocks = new Map();
  for (const event of events) {
    if (event?.type === "content_block_start" && event.content_block) blocks.set(event.index, { ...event.content_block, inputJson: "" });
    if (event?.type === "content_block_delta") {
      const block = blocks.get(event.index);
      if (event.delta?.type === "text_delta" && typeof event.delta.text === "string") text += event.delta.text;
      if (event.delta?.type === "input_json_delta" && typeof event.delta.partial_json === "string" && block) block.inputJson += event.delta.partial_json;
    }
  }
  let invalidTool = false;
  const toolCalls = [...blocks.values()].flatMap((block) => {
    if (block.type !== "tool_use") return [];
    let input = block.input ?? {};
    if (block.inputJson) {
      try { input = JSON.parse(block.inputJson); } catch { input = null; }
      if (!input || typeof input !== "object" || Array.isArray(input)) { invalidTool = true; return []; }
    }
    const call = callRow(block.id, block.name, input);
    return call ? [call] : [];
  });
  return invalidTool ? { text: "", toolCalls: [] } : { text, toolCalls };
}

function answered(parts) {
  return Boolean((typeof parts.text === "string" && parts.text.trim()) || parts.toolCalls.length);
}

/** Posts one chat call. `fetchImpl` is the network; tests pass a stand-in.
 * A redirect is an error so the company key is not repeated at another host.
 * `stream: true` is parsed from SSE. A JSON body is still accepted. */
export async function sendLk666Chat(input, env = process.env, fetchImpl = fetch, signal, onDelta) {
  return sendPrepared(lk666ChatRequest(input, env), chatKey(env), fetchImpl, signal, onDelta);
}

export async function sendLqtDirect(input, env, fetchImpl, signal, onDelta) {
  const key = lqtDirectKey(env, input);
  if (!key) return unavailable("direct_config");
  const config = directConfig(env, input, true);
  const deepseek = config.provider === "deepseek";
  const model = input?.model || config.model;
  if (model !== config.model) return unavailable("model");
  const protocol = input?.protocol || (deepseek ? "openai" : config.provider);
  if (deepseek ? !["openai", "anthropic"].includes(protocol) : protocol !== config.provider) return unavailable("protocol");
  const maxTokens = input?.maxTokens === undefined ? 2048 : maxTokensOf(input.maxTokens);
  if (!maxTokens || maxTokens > 4096) return unavailable("maxTokens");
  const messages = messagesOf(input);
  const images = messages?.some(row => Array.isArray(row.content) && row.content.some(part => part.type === "image_url"));
  const caps = config.capabilities;
  if (input.response_format !== undefined || input.responseFormat !== undefined || input.temperature !== undefined
      || (images && (deepseek || caps?.images !== true)) || (input.tools?.length && caps?.tools === false)
      || (input.stream && caps?.streaming === false)) return unavailable("unsupported_capability");
  const built = bodyFor(protocol, model, { ...input, maxTokens }, messages);
  if (!built?.body) return unavailable("messages");
  const headers = headersFor(protocol, key);
  const body = built.body;
  let url;
  if (config.provider === "openai") {
    url = "https://api.openai.com/v1/chat/completions";
    body.max_completion_tokens = maxTokens;
    if (body.stream) body.stream_options = { include_usage: true };
  } else if (config.provider === "anthropic") {
    url = "https://api.anthropic.com/v1/messages";
    delete headers.authorization;
  } else {
    url = protocol === "openai"
      ? "https://api.deepseek.com/chat/completions"
      : "https://api.deepseek.com/anthropic/v1/messages";
    body.max_tokens = maxTokens;
  }
  if (Buffer.byteLength(JSON.stringify(body)) > 524288) return unavailable("messages");
  const result = await metered(config, protocol, env, signal, (observe, received) =>
    sendPrepared({ url, method: "POST", headers, body, protocol }, key, fetchImpl, signal, onDelta, observe, received));
  return result.ok ? { ...result, model, provider: config.provider } : result;
}

async function sendPrepared(request, key, fetchImpl, signal, onDelta, observe, received) {
  if (request.problem) return unavailable(request.problem);
  if (signal?.aborted) return unavailable("cancelled");
  let response;
  const timeout = AbortSignal.timeout(120_000);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    response = await fetchImpl(request.url, {
      method: request.method,
      headers: request.headers,
      body: JSON.stringify(request.body),
      redirect: "error",
      signal: stop,
    });
  } catch {
    return unavailable("network");
  }
  received?.(response?.headers);
  if (!response || response.ok !== true) return unavailable("upstream", response?.status);
  let raw;
  const incremental = request.body?.stream === true && typeof onDelta === "function" && response.body?.getReader && /^text\/event-stream(?:\s*;|\s*$)/i.test(response.headers?.get("content-type") ?? "");
  try {
    raw = incremental ? await readChatStream(response.body, { protocol: request.protocol, secret: key, onDelta, onEvent: observe, signal: stop }) : typeof response.text === "function" ? await response.text() : "";
  } catch { return unavailable("upstream", response.status); }
  if (stop.aborted || typeof raw !== "string" || raw.length > 8_000_000) return unavailable("upstream", response.status);
  const streamed = request.body?.stream === true && /^(?:event:|data:)/.test(raw.trim());
  let parts;
  if (streamed) {
    try { if (observe && !incremental) sseEvents(raw).forEach(observe); }
    catch { return unavailable("upstream"); }
    parts = streamParts(request.protocol, raw);
  }
  else {
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return unavailable("upstream", response.status); }
    try { observe?.(parsed); } catch { return unavailable("upstream"); }
    parts = replyParts(request.protocol, parsed);
  }
  for (const call of parts?.toolCalls ?? []) {
    try {
      const args = JSON.parse(call.arguments);
      if (!args || typeof args !== "object" || Array.isArray(args)) return unavailable("tool_arguments");
    } catch { return unavailable("tool_arguments"); }
  }
  const safe = redactLk666Secret(parts, key);
  if (!safe || typeof safe !== "object" || !answered(safe)) return unavailable("reply", response.status);
  return {
    ok: true,
    text: typeof safe.text === "string" ? safe.text : "",
    protocol: request.protocol,
    ...(Array.isArray(safe.toolCalls) && safe.toolCalls.length ? { toolCalls: safe.toolCalls } : {}),
  };
}
