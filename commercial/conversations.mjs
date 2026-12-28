/** Conversation rows for one Shenzhen account.
 * The pay process stores them in its existing snapshot (`LINGQITU_PAY_STATE`,
 * or `LINGQITU_PAY_DATABASE_URL` when an operator has set that URL). This module
 * does not open a database and does not read a key. */

const MAX_MESSAGES = 80;
const MAX_PER_USER = 40;
export const CONVERSATION_TEXT_MAX = 8000;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function conversationId(value) {
  return typeof value === "string" && ID.test(value) ? value.toLowerCase() : "";
}

/** The new line a hosted chat adds. Only a string is a line; screen or tool parts are not. */
export function latestUserText(body) {
  if (!body || typeof body !== "object") return "";
  if (typeof body.message === "string") return body.message.trim();
  if (!Array.isArray(body.messages)) return "";
  for (let index = body.messages.length - 1; index >= 0; index -= 1) {
    const row = body.messages[index];
    if (row && row.role === "user" && typeof row.content === "string") return row.content.trim();
  }
  return "";
}

function turnsOf(row) {
  return row.messages.flatMap((turn) => {
    if (!turn || (turn.role !== "user" && turn.role !== "assistant") || typeof turn.content !== "string") return [];
    return [{ role: turn.role, content: turn.content }];
  });
}

export function listConversations(table, userId) {
  return [...table.values()]
    .filter((row) => row?.userId === userId)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map(({ id, title, updatedAt }) => ({ id, title, updatedAt }));
}

export function readConversation(table, userId, id) {
  const key = conversationId(id);
  const row = key ? table.get(key) : null;
  if (!row || row.userId !== userId) return null;
  return { id: row.id, title: row.title, updatedAt: row.updatedAt, messages: turnsOf(row) };
}

/** `missing` when an id was sent and it is not this account's row. An empty id starts a new row later. */
export function openConversation(table, userId, id) {
  if (id === undefined || id === null || id === "") return { id: "", messages: [] };
  const row = readConversation(table, userId, id);
  return row ? { id: row.id, messages: row.messages } : { error: "missing" };
}

function trimUser(table, userId, keep) {
  const mine = [...table.values()].filter((row) => row.userId === userId).sort((a, b) => a.updatedAt - b.updatedAt);
  while (mine.length > MAX_PER_USER) {
    const oldest = mine.find((row) => row.id !== keep) ?? mine[0];
    table.delete(oldest.id);
    mine.splice(mine.indexOf(oldest), 1);
  }
}

/** Appends one finished exchange. Returns the row the account can read, or null when it cannot be stored. */
export function appendExchange(table, userId, input) {
  const userText = typeof input?.userText === "string" ? input.userText.trim() : "";
  const assistantText = typeof input?.assistantText === "string" ? (input.exchangeId ? input.assistantText : input.assistantText.trim()) : "";
  if (!userId || !userText || !assistantText.trim()) return null;
  if (userText.length > CONVERSATION_TEXT_MAX || assistantText.length > CONVERSATION_TEXT_MAX) return null;
  const requested = input.conversationId ? conversationId(input.conversationId) : "";
  if (input.conversationId && !requested) return null;
  let row = requested ? table.get(requested) : null;
  if (requested && (!row || row.userId !== userId)) return null;
  const now = Number.isInteger(input.now) ? input.now : Date.now();
  if (!row) {
    row = {
      id: crypto.randomUUID(),
      userId,
      title: [...userText].slice(0, 24).join(""),
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
    table.set(row.id, row);
  }
  row.messages.push({ role: "user", content: userText }, { role: "assistant", content: assistantText, ...(input.exchangeId ? { exchangeId: input.exchangeId } : {}) });
  if (row.messages.length > MAX_MESSAGES) row.messages.splice(0, row.messages.length - MAX_MESSAGES);
  row.updatedAt = now;
  trimUser(table, userId, row.id);
  return readConversation(table, userId, row.id);
}
