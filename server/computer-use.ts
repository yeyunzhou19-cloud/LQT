/** One screen step. The model that looks at the picture decides this; the computer's existing tools perform it. */

export const COMPUTER_USE_MAX_STEPS = 8;

export const PASSWORD_TYPING_REFUSAL =
  "This field is a password box. Do not type into it. Use fill_login in the browser; you only hear whether that worked.";

export type ComputerAction =
  | { type: "click"; x: number; y: number; button?: "left" | "middle" | "right" }
  | { type: "move"; x: number; y: number }
  | { type: "scroll"; x: number; y: number; direction: "up" | "down" | "left" | "right"; amount?: number }
  | { type: "type_text"; text: string }
  | { type: "key_press"; key: string }
  | { type: "done"; summary: string }
  | { type: "fill_login" };

const BUTTONS = new Set(["left", "middle", "right"]);
const DIRECTIONS = new Set(["up", "down", "left", "right"]);
const KEY = /^[A-Za-z0-9_+]+$/;

function point(value: unknown): number | null {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 32767 ? value as number : null;
}

/** A model reply, or an error string. A type into a password box becomes fill_login and is not a keystroke. */
export function parseComputerAction(value: unknown): ComputerAction | { error: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { error: "The screen decision was not an action." };
  const row = value as Record<string, unknown>;
  if (row.password === true && (row.type === "type_text" || row.type === "key_press")) return { type: "fill_login" };
  switch (row.type) {
    case "done":
      return { type: "done", summary: typeof row.summary === "string" ? row.summary.slice(0, 500) : "" };
    case "fill_login":
      return { type: "fill_login" };
    case "click":
    case "move": {
      const x = point(row.x);
      const y = point(row.y);
      if (x === null || y === null) return { error: "The screen decision had no point on the desktop." };
      if (row.type === "move") return { type: "move", x, y };
      const button = row.button === undefined ? "left" : row.button;
      if (typeof button !== "string" || !BUTTONS.has(button)) return { error: "The screen decision had no mouse button." };
      return { type: "click", x, y, button: button as "left" | "middle" | "right" };
    }
    case "scroll": {
      const x = point(row.x);
      const y = point(row.y);
      if (x === null || y === null || typeof row.direction !== "string" || !DIRECTIONS.has(row.direction)) {
        return { error: "The screen decision had no scroll." };
      }
      const amount = row.amount === undefined ? 3 : row.amount;
      if (!Number.isInteger(amount) || (amount as number) < 1 || (amount as number) > 30) return { error: "The screen decision had no scroll." };
      return { type: "scroll", x, y, direction: row.direction as "up" | "down" | "left" | "right", amount: amount as number };
    }
    case "type_text":
      if (typeof row.text !== "string" || !row.text || row.text.length > 4000) return { error: "The screen decision had no text to type." };
      return { type: "type_text", text: row.text };
    case "key_press":
      if (typeof row.key !== "string" || !KEY.test(row.key) || row.key.length > 100) return { error: "The screen decision had no key." };
      return { type: "key_press", key: row.key };
    default:
      return { error: "The screen decision was not an action this computer can perform." };
  }
}

/** The existing computer tool this action is. fill_login and done are not keystrokes. */
export function computerActionTool(action: ComputerAction): { name: string; args: Record<string, unknown> } | null {
  switch (action.type) {
    case "click":
      return { name: "click", args: { x: action.x, y: action.y, button: action.button ?? "left" } };
    case "move":
      return { name: "move", args: { x: action.x, y: action.y } };
    case "scroll":
      return { name: "scroll", args: { x: action.x, y: action.y, direction: action.direction, amount: action.amount ?? 3 } };
    case "type_text":
      return { name: "type_text", args: { text: action.text } };
    case "key_press":
      return { name: "key_press", args: { key: action.key } };
    default:
      return null;
  }
}

export interface ComputerUseStep {
  instruction: string;
  image: string;
  step: number;
}

type ComputerUseDecider = (step: ComputerUseStep) => Promise<unknown>;

let decider: ComputerUseDecider | null = null;

export function setComputerUseDecider(next: ComputerUseDecider | null): void {
  decider = next;
}

export function computerUseDecider(): ComputerUseDecider | null {
  return decider;
}

export async function runComputerUse(input: {
  instruction: string;
  maxSteps?: number;
  decide: (step: ComputerUseStep) => Promise<unknown>;
  act: (name: string, args: Record<string, unknown>) => Promise<{ ok: boolean; text: string }>;
  observe: () => Promise<{ image: string }>;
}): Promise<{ ok: boolean; text: string; steps: number }> {
  const maxSteps = input.maxSteps ?? COMPUTER_USE_MAX_STEPS;
  const instruction = input.instruction.trim();
  if (!instruction) return { ok: false, text: "There was nothing to do on the screen.", steps: 0 };
  let steps = 0;
  let image = "";
  while (steps < maxSteps) {
    const seen = await input.observe();
    image = seen.image;
    if (!image) return { ok: false, text: "The screen could not be read, so nothing was clicked or typed.", steps };
    const action = parseComputerAction(await input.decide({ instruction, image, step: steps }));
    steps += 1;
    if ("error" in action) return { ok: false, text: action.error, steps };
    if (action.type === "fill_login") return { ok: false, text: PASSWORD_TYPING_REFUSAL, steps };
    if (action.type === "done") return { ok: true, text: action.summary || "Done.", steps };
    const tool = computerActionTool(action);
    if (!tool) return { ok: false, text: "The screen decision was not an action this computer can perform.", steps };
    const result = await input.act(tool.name, tool.args);
    if (!result.ok) return { ok: false, text: result.text, steps };
  }
  return { ok: false, text: `Stopped after ${maxSteps} steps on the screen. Nothing further was clicked or typed.`, steps };
}
