import { isOutboundTool } from "../shared/outbound.ts";

/** The three things that wait for a nod. A Shenzhen record stores one of these and nothing else about the action. */
export type NodCategory = "spend" | "outbound" | "delete";

const SPEND = new Set(["PAY", "CHARGE", "BUY", "PURCHASE", "TRANSFER", "PAYOUT", "REFUND", "PAYMENT"]);
const DELETE_TOOL = /(?:^|_)(?:delete|remove|unlink|rmdir|trash)(?:_|$)/i;
const DELETE_COMMAND = /\b(?:rm|unlink|rmdir|del|erase|Remove-Item|Clear-RecycleBin)\b/;

function tokens(name: string): string[] {
  return name
    .replace(/^mcp__[^_]+__/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
}

/** Spend, an outbound send, or a delete. Null for everything else. */
export function nodCategory(tool: string, detail = ""): NodCategory | null {
  const words = tokens(tool);
  if (words.some((word) => SPEND.has(word))) return "spend";
  if (isOutboundTool(tool)) return "outbound";
  const bare = tool.replace(/^mcp__[^_]+__/, "");
  if (DELETE_TOOL.test(bare) || DELETE_COMMAND.test(detail)) return "delete";
  return null;
}

/** The command text a nod decision may read. It is not what Shenzhen stores. */
export function nodDetail(summary: unknown, command: unknown): string {
  const parts: string[] = [];
  if (typeof summary === "string") parts.push(summary);
  if (typeof command === "string") parts.push(command);
  else if (command && typeof command === "object" && "command" in command && typeof (command as { command?: unknown }).command === "string") {
    parts.push((command as { command: string }).command);
  }
  return parts.join("\n").slice(0, 4000);
}
