/** One company-hosted converse for a core-agent task.
 * The key is `LINGQITU_LK666_KEY`, or `LK666_API_KEY` when that is empty.
 * The call goes through the lk666 router and does not choose a US host.
 * A missing key does not fetch. Reply text is not execution evidence. */

import { routeLk666Chat } from "./lk666-route.mjs";
import { lk666Key, redactLk666Secret } from "./lk666.mjs";
import { selectMemoryContext } from "./memory.mjs";

const FIELD = 2000;
const MEMORY_LIMIT = 40;
const MEMORY_MAX_CHARS = 4000;

function clip(value) {
  if (typeof value !== "string") return "";
  const text = value.trim();
  if (!text) return "";
  return [...text].slice(0, FIELD).join("");
}

export function memoryPrompt(memories, { query = "", limit = MEMORY_LIMIT, maxChars = MEMORY_MAX_CHARS } = {}) {
  const picked = selectMemoryContext(memories, { query, limit, maxChars });
  return picked.map((row) => clip(row?.content)).filter(Boolean).join("\n");
}

function promptOf({ brief, doneWhen, memories }) {
  const parts = [];
  const task = clip(brief);
  const done = clip(doneWhen);
  if (task) parts.push(`任务说明：${task}`);
  if (done) parts.push(`完成条件：${done}`);
  const recalled = memoryPrompt(memories, { query: `${task} ${done}`.trim() });
  if (recalled) parts.push(`相关记忆（仅作参考）：\n${recalled}`);
  return parts.join("\n\n");
}

export function companyConverse(env = process.env, fetchImpl = fetch) {
  const call = async ({ brief, doneWhen, memories, signal } = {}) => {
    if (!lk666Key(env)) return { unavailable: true };
    const content = promptOf({ brief, doneWhen, memories });
    if (!content) return null;
    const result = await routeLk666Chat({ messages: [{ role: "user", content }] }, env, fetchImpl, signal);
    const spoken = redactLk666Secret(result?.ok === true && typeof result.text === "string" ? result.text.trim() : "", lk666Key(env));
    if (typeof spoken !== "string" || !spoken.trim()) return null;
    return { text: spoken };
  };
  call.ready = () => Boolean(lk666Key(env));
  return call;
}
