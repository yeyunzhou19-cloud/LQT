/** One look at a screen. The US runtime asks the configured model what to do next and returns that action.
 * It does not click or type. The desktop performs the action with the computer tools it already has.
 * The reply names no upstream model. The picture is not stored. */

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

const INSTRUCTIONS = [
  "You see one desktop screenshot and one instruction. Reply with the single next action, as the schema.",
  "Set password to true when the focused control is a password box, and do not put the password in text.",
  "Use fill_login instead of typing when the next action would enter a password.",
  "Use done when the instruction is finished.",
].join(" ");

function plain(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** The Responses request for one decision. Null when the picture or the instruction cannot be sent. */
export function computerUseRequest(env, body) {
  const instruction = typeof body?.instruction === "string" ? body.instruction.trim() : "";
  const image = typeof body?.image === "string" ? body.image.trim() : "";
  if (!instruction || instruction.length > MAX_INSTRUCTION_CHARS) return null;
  if (!image || image.length > MAX_IMAGE_CHARS || image.includes(",")) return null;
  const width = Number.isInteger(body.width) ? body.width : 1280;
  const height = Number.isInteger(body.height) ? body.height : 720;
  return {
    model: env.OPENAI_MODEL,
    store: false,
    instructions: INSTRUCTIONS,
    input: [{
      role: "user",
      content: [
        { type: "input_text", text: `Desktop ${width}x${height}. ${instruction}` },
        { type: "input_image", image_url: `data:image/jpeg;base64,${image}` },
      ],
    }],
    text: { format: { type: "json_schema", name: "computer_action", strict: false, schema: ACTION_SCHEMA } },
  };
}

function textOf(reply) {
  const output = Array.isArray(reply?.output) ? reply.output : [];
  for (const item of output) {
    const content = Array.isArray(item?.content) ? item.content : [];
    for (const part of content) {
      if (part?.type === "output_text" && typeof part.text === "string") return part.text;
    }
  }
  return typeof reply?.output_text === "string" ? reply.output_text : "";
}

/** The action object from a Responses reply, or null when it is not one. */
export function computerUseAction(reply) {
  const text = textOf(reply).trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    return plain(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
