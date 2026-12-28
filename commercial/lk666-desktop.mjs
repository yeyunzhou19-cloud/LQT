/** Desktop harness calls on the company domestic model API.
 *
 * The harness still speaks OpenAI chat completions. This module turns that
 * body into the lk666 router input and turns the reply back into a chat
 * completion. Auto-route omits the model. A paid manual pick is one of
 * `op-5-5`, `sn-5-5`, `fb-5-2`, or `hk-5-5`. `op-5-5` (display name OP-5.5)
 * uses POST /v1/messages.
 *
 * These hosts have no computer-use route. A screenshot is an image plus a
 * `computer_action` tool. The desktop performs the action. Failover stays
 * inside `routeLk666Chat`. */

import { selectableModels } from "./model-gateway/registry.mjs";
import { companyCatalogId } from "./company-catalog.mjs";
import { LK666_CHAT_UNAVAILABLE, lqtDirectKey } from "./lk666-chat.mjs";
import { routeLk666Chat } from "./lk666-route.mjs";

const AUTO = new Set(["", "lingqitu-us"]);
const HARNESS_MAX_TOKENS = 8192;
const MAX_IMAGE_CHARS = 8_000_000;
const MAX_INSTRUCTION_CHARS = 2000;

const ACTION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    type: { type: "string", enum: ["click", "move", "scroll", "type_text", "key_press", "done", "fill_login"] },
    x: { type: "integer" },
    y: { type: "integer" },
    button: { type: "string", enum: ["left", "middle", "right"] },
    direction: { type: "string", enum: ["up", "down", "left", "right"] },
    amount: { type: "integer" },
    text: { type: "string" },
    key: { type: "string" },
    summary: { type: "string" },
    password: { type: "boolean" },
  },
  required: ["type", "password"],
};

const COMPUTER_TOOL = {
  type: "function",
  function: {
    name: "computer_action",
    description: "The single next desktop action.",
    parameters: ACTION_SCHEMA,
  },
};

const COMPUTER_RULES = [
  "You see one desktop screenshot and one instruction.",
  "Reply with one computer_action tool call, or with that action as JSON.",
  "Set password to true when the focused control is a password box, and do not put the password in text.",
  "Use fill_login instead of typing when the next action would enter a password.",
  "Use done when the instruction is finished.",
].join(" ");

function failure(status) {
  return {
    ok: false,
    status: status || 502,
    contentType: "application/json",
    body: JSON.stringify({ error: { message: LK666_CHAT_UNAVAILABLE } }),
  };
}

/** The router input for one harness chat body. Auto-route names no model. */
export function harnessRouteInput(body, env = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { problem: "messages" };
  const model = typeof body.model === "string" ? body.model.trim() : "";
  const manual = selectableModels(env)?.find(row => row.id === model)?.id || companyCatalogId(model);
  if (model && !AUTO.has(model) && !manual) return { problem: "model" };
  if (!Array.isArray(body.messages) || !body.messages.length) return { problem: "messages" };
  const input = { messages: body.messages, maxTokens: HARNESS_MAX_TOKENS };
  if (manual) input.model = manual;
  if (Array.isArray(body.tools) && body.tools.length) input.tools = body.tools;
  if (body.stream === true) input.stream = true;
  return input;
}

function harnessCompletion(result, { stream, model, published = "" }) {
  const toolCalls = Array.isArray(result.toolCalls) ? result.toolCalls : [];
  const message = {
    role: "assistant",
    content: typeof result.text === "string" ? result.text : "",
    ...(toolCalls.length ? {
      tool_calls: toolCalls.map((call) => ({
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: call.arguments },
      })),
    } : {}),
  };
  const finish = toolCalls.length ? "tool_calls" : "stop";
  const named = model ? { model } : {};
  if (!stream) {
    return {
      contentType: "application/json",
      body: JSON.stringify({ ...named, choices: [{ index: 0, message, finish_reason: finish }] }),
    };
  }
  const delta = {};
  const remainder = message.content.slice(published.length);
  if (remainder) delta.content = remainder;
  if (toolCalls.length) {
    delta.tool_calls = toolCalls.map((call, index) => ({
      index,
      id: call.id,
      type: "function",
      function: { name: call.name, arguments: call.arguments },
    }));
  }
  if (!Object.keys(delta).length) delta.content = "";
  const frames = [
    { ...named, choices: [{ index: 0, delta }] },
    { choices: [{ index: 0, delta: {}, finish_reason: finish }] },
  ];
  return {
    contentType: "text/event-stream",
    body: `${frames.map((frame) => `data: ${JSON.stringify(frame)}`).join("\n")}\ndata: [DONE]\n`,
  };
}

/** One harness chat call. The reply is a chat completion the runtime already parses. */
export async function domesticHarnessCall(body, env = process.env, fetchImpl = fetch, signal, onFrame, botId) {
  const input = harnessRouteInput(body, env);
  if (input.problem) return failure(400);
  input.purpose = "desktop";
  input.botId = botId;
  if (lqtDirectKey(env, input) !== null) {
    input.maxTokens = Math.min(input.maxTokens, 4096);
    if (body.tool_choice !== undefined) input.toolChoice = body.tool_choice;
  }
  const model = input.model;
  let published = "";
  const live = input.stream === true && typeof onFrame === "function";
  const result = await routeLk666Chat(input, env, fetchImpl, signal, live ? (text) => {
    published += text;
    onFrame(`data: ${JSON.stringify({ ...(model ? { model } : {}), choices: [{ index: 0, delta: { content: text } }] })}\n\n`);
  } : undefined);
  if (result?.ok !== true) return failure(Number.isInteger(result?.status) ? result.status : 502);
  if (live && !(result.text ?? "").startsWith(published)) return failure(502);
  return { ok: true, status: 200, ...harnessCompletion(result, { stream: body?.stream === true, model, published }) };
}

function actionOf(result) {
  const call = Array.isArray(result?.toolCalls) ? result.toolCalls.find((row) => row?.name === "computer_action") : undefined;
  if (call && typeof call.arguments === "string") {
    try {
      const parsed = JSON.parse(call.arguments);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch { /* a text reply can still be the action */ }
  }
  const text = typeof result?.text === "string" ? result.text.trim() : "";
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** One screenshot decision. The picture is a jpeg data URI on the domestic messages path. */
export async function domesticComputerAction(step, env = process.env, fetchImpl = fetch, signal, botId) {
  const instruction = typeof step?.instruction === "string" ? step.instruction.trim() : "";
  const image = typeof step?.image === "string" ? step.image.trim() : "";
  if (!instruction || instruction.length > MAX_INSTRUCTION_CHARS) return null;
  if (!image || image.length > MAX_IMAGE_CHARS || image.includes(",")) return null;
  const width = Number.isInteger(step.width) ? step.width : 1280;
  const height = Number.isInteger(step.height) ? step.height : 720;
  const result = await routeLk666Chat({
    messages: [{
      role: "user",
      content: [
        { type: "text", text: `${COMPUTER_RULES} Desktop ${width}x${height}. ${instruction}` },
        { type: "image_url", image_url: { url: `data:image/jpeg;base64,${image}` } },
      ],
    }],
    purpose: "screen", botId,
    tools: [COMPUTER_TOOL],
    maxTokens: 1024,
  }, env, fetchImpl, signal);
  if (result?.ok !== true) return null;
  return actionOf(result);
}
