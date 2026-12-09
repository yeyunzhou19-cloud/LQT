/** Request and reply shapes for OpenAI's Responses API, which is the only model API the US runtime calls.
 * https://platform.openai.com/docs/api-reference/responses
 * The harness speaks Responses directly. Desktop builds that speak Chat Completions, and the web chat, are translated
 * here onto Responses and back. */

/** What every reply names as its model, so the upstream model name never leaves this process. */
export const HOSTED_MODEL = "lingqitu-us";
export const GENERIC_ERROR = "网络错误，稍后重试";

const HOSTED_TOOL_NAMES = ["web_search", "file_search", "image_generation"];
const DEFAULT_HOSTED_TOOLS = ["web_search", "image_generation"];
const MAX_INPUT_ITEMS = 2000;
const RESPONSES_FIELDS = new Set([
  "input", "instructions", "tool_choice", "parallel_tool_calls", "stream", "max_output_tokens", "temperature", "top_p",
  "reasoning", "text", "truncation",
]);
/** `item_reference` points at a stored item; nothing is stored, and no caller may reach another caller's items. */
const REFUSED_INPUT_TYPES = new Set(["item_reference"]);
/** Upstream failures whose own words help the caller act (shorten, wait); any other failure is reported generically. */
const RELAYED_FAILURE_CODES = new Set(["context_length_exceeded", "rate_limit_exceeded", "invalid_prompt"]);

const plainObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const list = (text) => String(text ?? "").split(",").map((part) => part.trim()).filter(Boolean);

/** The built-in tools this host adds to a turn's model call, from LINGQITU_US_TOOLS (comma separated; empty turns them
 * all off; unset means web_search and image_generation, plus file_search when vector stores are set) and
 * LINGQITU_US_VECTOR_STORES (comma separated vector store ids that file_search reads). `problem` names a bad setting. */
export function hostedToolSettings(env) {
  const stores = list(env.LINGQITU_US_VECTOR_STORES);
  const names = env.LINGQITU_US_TOOLS === undefined
    ? [...DEFAULT_HOSTED_TOOLS, ...(stores.length ? ["file_search"] : [])]
    : list(env.LINGQITU_US_TOOLS);
  const unknown = names.some((name) => !HOSTED_TOOL_NAMES.includes(name));
  const searchWithoutStores = names.includes("file_search") && !stores.length;
  const tools = [...new Set(names)].filter((name) => HOSTED_TOOL_NAMES.includes(name)).map((name) => name === "file_search"
    ? { type: "file_search", vector_store_ids: stores }
    : { type: name });
  return { tools, problem: unknown || searchWithoutStores ? "LINGQITU_US_TOOLS" : null };
}

/** Image results cannot travel back over Chat Completions, so a route that answers in that shape leaves them out. */
export const textOnlyTools = (tools) => tools.filter((tool) => tool.type !== "image_generation");

function upstreamBody(env, fields, tools) {
  return {
    model: env.OPENAI_MODEL,
    ...fields,
    ...(tools.length ? { tools } : {}),
    store: false,
    include: ["reasoning.encrypted_content"],
  };
}

/** The harness's Responses request with the fixed model, no storage, and only its own function tools plus `hosted`;
 * null when it is not a usable request. The harness may name the hosted model; it may not choose another. */
export function hostedResponsesBody(body, env, hosted) {
  if (!plainObject(body) || ("model" in body && body.model !== HOSTED_MODEL)) return null;
  const { input } = body;
  const items = typeof input === "string" ? (input ? [input] : []) : Array.isArray(input) ? input : [];
  if (!items.length || items.length > MAX_INPUT_ITEMS) return null;
  if (Array.isArray(input) && !input.every((item) => plainObject(item) && !REFUSED_INPUT_TYPES.has(item.type))) return null;
  const callerTools = body.tools ?? [];
  if (!Array.isArray(callerTools) || !callerTools.every((tool) => plainObject(tool) && tool.type === "function" && typeof tool.name === "string")) return null;
  const fields = {};
  for (const [field, value] of Object.entries(body)) if (RESPONSES_FIELDS.has(field)) fields[field] = value;
  if (fields.stream !== true) delete fields.stream;
  return upstreamBody(env, fields, [...callerTools, ...hosted]);
}

export function responsesTokens(usage) {
  return { prompt_tokens: Number(usage?.input_tokens) || 0, completion_tokens: Number(usage?.output_tokens) || 0 };
}

/** A reply object as the caller may see it: the hosted model name, and none of this host's tool settings. */
export function publicResponse(response) {
  if (!plainObject(response)) return response;
  const { tools: _hostTools, ...rest } = response;
  return { ...rest, model: HOSTED_MODEL };
}

function publicFailure(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  const relayed = RELAYED_FAILURE_CODES.has(code) && typeof error?.message === "string";
  return { ...(code ? { code } : {}), message: relayed ? error.message : GENERIC_ERROR };
}

/** One upstream stream event made safe to relay, and what it says about the call. */
export function relayResponsesEvent(event) {
  if (!plainObject(event)) return { event };
  if (event.type === "error") return { event: { type: "error", ...publicFailure(event) }, failed: true };
  if (!plainObject(event.response)) return { event };
  const response = publicResponse(event.response);
  if (event.type === "response.failed") response.error = publicFailure(event.response.error);
  return {
    event: { ...event, response },
    ...(event.response.usage ? { usage: responsesTokens(event.response.usage) } : {}),
    finished: event.type === "response.completed" || event.type === "response.incomplete",
    failed: event.type === "response.failed",
  };
}

/** Reads `data:` lines across chunk boundaries and hands each parsed event to `onEvent`, which returns the text to send
 * on; a line that is not JSON is sent on unchanged. */
export async function* sseLines(body, onEvent) {
  const decoder = new TextDecoder();
  let pending = "";
  const line = (text) => {
    const data = /^data: (.*?)(\r?\n)?$/.exec(text);
    if (!data || data[1] === "[DONE]") return onEvent(null, text);
    let event;
    try { event = JSON.parse(data[1]); } catch { return onEvent(null, text); }
    return onEvent(event, text, data[2] ?? "");
  };
  for await (const chunk of body) {
    pending += decoder.decode(chunk, { stream: true });
    let end;
    while ((end = pending.indexOf("\n")) >= 0) {
      const out = line(pending.slice(0, end + 1));
      if (out) yield out;
      pending = pending.slice(end + 1);
    }
  }
  pending += decoder.decode();
  if (pending) {
    const out = line(pending);
    if (out) yield out;
  }
}

function inputContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((part) => {
    if (part?.type === "text" && typeof part.text === "string") return [{ type: "input_text", text: part.text }];
    if (part?.type === "image_url") {
      const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url;
      return typeof url === "string" ? [{ type: "input_image", image_url: url, detail: part.image_url?.detail ?? "auto" }] : [];
    }
    return [];
  });
}

const textOf = (content) => typeof content === "string" ? content
  : Array.isArray(content) ? content.map((part) => typeof part?.text === "string" ? part.text : "").join("") : "";

const CHAT_ROLES = new Set(["system", "developer", "user", "assistant", "tool"]);
const MAX_CHAT_MESSAGES = 1000;

/** A Chat Completions request from an older desktop build, as a Responses request; null when it is not a chat. */
export function chatAsResponsesBody(body, env, hosted) {
  if (!plainObject(body) || "model" in body) return null;
  const { messages } = body;
  if (!Array.isArray(messages) || !messages.length || messages.length > MAX_CHAT_MESSAGES) return null;
  if (!messages.every((row) => plainObject(row) && CHAT_ROLES.has(row.role))) return null;
  const instructions = messages.filter((row) => row.role === "system").map((row) => textOf(row.content)).filter(Boolean).join("\n\n");
  const input = messages.flatMap((row) => {
    if (row.role === "system") return [];
    if (row.role === "tool") return [{ type: "function_call_output", call_id: String(row.tool_call_id ?? ""), output: textOf(row.content) }];
    const said = row.role === "assistant" ? textOf(row.content) : inputContent(row.content);
    const calls = row.role === "assistant" && Array.isArray(row.tool_calls) ? row.tool_calls : [];
    return [
      ...(said && said.length ? [{ role: row.role, content: said }] : []),
      ...calls.map((call) => ({ type: "function_call", call_id: String(call?.id ?? ""), name: String(call?.function?.name ?? ""), arguments: String(call?.function?.arguments ?? "") })),
    ];
  });
  if (!input.length) return null;
  const tools = Array.isArray(body.tools) ? body.tools.flatMap((tool) => tool?.type === "function" && typeof tool.function?.name === "string"
    ? [{ type: "function", name: tool.function.name, description: tool.function.description, parameters: tool.function.parameters, strict: tool.function.strict === true }]
    : []) : [];
  const fields = { input, ...(instructions ? { instructions } : {}) };
  if (body.stream === true) fields.stream = true;
  if (typeof body.tool_choice === "string") fields.tool_choice = body.tool_choice;
  else if (typeof body.tool_choice?.function?.name === "string") fields.tool_choice = { type: "function", name: body.tool_choice.function.name };
  if (typeof body.parallel_tool_calls === "boolean") fields.parallel_tool_calls = body.parallel_tool_calls;
  const limit = body.max_completion_tokens ?? body.max_tokens;
  if (Number.isInteger(limit) && limit > 0) fields.max_output_tokens = limit;
  for (const field of ["temperature", "top_p"]) if (typeof body[field] === "number") fields[field] = body[field];
  if (typeof body.reasoning_effort === "string") fields.reasoning = { effort: body.reasoning_effort };
  const format = body.response_format;
  if (format?.type === "json_object") fields.text = { format: { type: "json_object" } };
  else if (format?.type === "json_schema" && plainObject(format.json_schema)) fields.text = { format: { type: "json_schema", ...format.json_schema } };
  return upstreamBody(env, fields, [...tools, ...hosted]);
}

function outputText(item) {
  return Array.isArray(item?.content) ? item.content.map((part) => part?.type === "output_text" && typeof part.text === "string" ? part.text : "").join("") : "";
}

function chatToolCall(item, index) {
  return { index, id: String(item.call_id ?? ""), type: "function", function: { name: String(item.name ?? ""), arguments: String(item.arguments ?? "") } };
}

function finishReason(response, calls) {
  if (calls) return "tool_calls";
  return response?.status === "incomplete" && response?.incomplete_details?.reason === "max_output_tokens" ? "length" : "stop";
}

function chatUsage(usage) {
  const tokens = responsesTokens(usage);
  return { ...tokens, total_tokens: tokens.prompt_tokens + tokens.completion_tokens };
}

/** The text of a finished Responses reply, every message joined. */
export function replyText(response) {
  const output = Array.isArray(response?.output) ? response.output : [];
  return output.filter((item) => item?.type === "message").map(outputText).filter(Boolean).join("\n\n");
}

/** A finished Responses reply as a Chat Completions reply. */
export function responseAsChat(response) {
  const output = Array.isArray(response?.output) ? response.output : [];
  const calls = output.filter((item) => item?.type === "function_call").map((item, index) => {
    const { index: _index, ...call } = chatToolCall(item, index);
    return call;
  });
  const text = replyText(response);
  return {
    id: String(response?.id ?? ""),
    object: "chat.completion",
    created: Number(response?.created_at) || Math.floor(Date.now() / 1000),
    model: HOSTED_MODEL,
    choices: [{
      index: 0,
      message: { role: "assistant", content: text || (calls.length ? null : ""), ...(calls.length ? { tool_calls: calls } : {}) },
      finish_reason: finishReason(response, calls.length),
    }],
    usage: chatUsage(response?.usage),
  };
}

/** Turns a Responses event stream into Chat Completions chunks. Feed it each event; it returns the SSE text to send. */
export function chatStreamTranslator() {
  let id = "";
  let created = Math.floor(Date.now() / 1000);
  let calls = 0;
  const chunk = (choice, extra = {}) => `data: ${JSON.stringify({
    id, object: "chat.completion.chunk", created, model: HOSTED_MODEL, choices: choice ? [{ index: 0, ...choice }] : [], ...extra,
  })}\n\n`;
  return (event) => {
    switch (event?.type) {
      case "response.created":
        id = String(event.response?.id ?? "");
        created = Number(event.response?.created_at) || created;
        return chunk({ delta: { role: "assistant", content: "" }, finish_reason: null });
      case "response.output_text.delta":
        return typeof event.delta === "string" && event.delta ? chunk({ delta: { content: event.delta }, finish_reason: null }) : "";
      case "response.output_item.done":
        return event.item?.type === "function_call" ? chunk({ delta: { tool_calls: [chatToolCall(event.item, calls++)] }, finish_reason: null }) : "";
      case "response.completed":
      case "response.incomplete":
        return chunk({ delta: {}, finish_reason: finishReason(event.response, calls) }) + chunk(null, { usage: chatUsage(event.response?.usage) }) + "data: [DONE]\n\n";
      case "response.failed":
        return `data: ${JSON.stringify({ error: publicFailure(event.response?.error) })}\n\n`;
      case "error":
        return `data: ${JSON.stringify({ error: publicFailure(event) })}\n\n`;
      default:
        return "";
    }
  };
}
