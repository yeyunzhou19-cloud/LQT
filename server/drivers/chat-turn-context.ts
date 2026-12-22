import type { SendTurnInput } from "../contracts.ts";
import type { OpenAIChatMessage } from "./openai-chat.ts";
import { createHash } from "node:crypto";
import { promptHalves, volatileContextNote, withContextNote } from "./prompt-split.ts";

interface DeliveredUserMessage {
  text: string;
  sent: string;
  volatile?: string;
  after: string;
}

const MAX_REPLAY_EXTRA_BYTES = 24_000;
export const MAX_DELIVERED_THREADS = 256;

const fingerprint = (text: string) => createHash("sha256").update(text).digest("base64url");

function replayDelivered(
  transcript: ReadonlyArray<{ role: "user" | "assistant"; text: string }>,
  records: readonly DeliveredUserMessage[],
): { content: Map<number, string>; matched: DeliveredUserMessage[]; volatile: string | undefined } {
  const found: Array<{ index: number; record: DeliveredUserMessage }> = [];
  let next = records.length - 1;
  for (let index = transcript.length - 1; index >= 0 && next >= 0; index--) {
    const message = transcript[index]!;
    if (message.role !== "user" || !message.text) continue;
    const after = index > 0 ? fingerprint(transcript[index - 1]!.text) : undefined;
    for (let at = next; at >= 0; at--) {
      const record = records[at]!;
      if (record.text !== message.text && !record.text.endsWith("\n\n" + message.text)) continue;
      if (after !== undefined && record.after !== after) continue;
      found.unshift({ index, record });
      next = at - 1;
      break;
    }
  }
  const content = new Map<number, string>();
  let volatile: string | undefined;
  let budget = MAX_REPLAY_EXTRA_BYTES;
  for (const { index, record } of found) {
    const extra = Buffer.byteLength(record.sent) - Buffer.byteLength(transcript[index]!.text);
    if (extra > budget) break;
    budget -= extra;
    content.set(index, record.sent);
    if (record.volatile !== undefined) volatile = record.volatile;
  }
  return { content, matched: found.map(({ record }) => record), volatile };
}
const TEXT_ONLY_ATTACHMENT_NOTE = "[The person attached image(s), but this model cannot see images. Say so if the request depends on them.]";

export function chatSessionKey(instance: string, turn: Pick<SendTurnInput, "threadId" | "botId">): string {
  return JSON.stringify([instance, turn.botId ?? null, turn.threadId]);
}

export function createChatContext(instance: string, computerUse: boolean, images: (turn: SendTurnInput) => OpenAIChatMessage["content"] | undefined) {
  const delivered = new Map<string, DeliveredUserMessage[]>();
  return (turn: SendTurnInput): OpenAIChatMessage[] => {
    const key = chatSessionKey(instance, turn);
    const halves = promptHalves(turn);
    const transcript = turn.transcript ?? [];
    const replay = replayDelivered(transcript, delivered.get(key) ?? []);
    const volatile = halves.volatile.trim();
    const note = halves.stable === null || (!turn.mentionTurn && replay.volatile === volatile) ? ""
      : volatileContextNote(volatile, Boolean(replay.volatile));
    const userTurn = note ? { ...turn, text: withContextNote(note, turn.text) } : turn;
    const imageContent = images(userTurn);
    const textOnly = (text: string) => !computerUse || imageContent !== undefined || !turn.images?.length ? text
      : `${text}\n\n${TEXT_ONLY_ATTACHMENT_NOTE}`;
    const content = imageContent ?? textOnly(userTurn.text);
    const kept = turn.recalled ? turn.text.replace(`${turn.recalled}\n\n`, "") : turn.text;
    const record = {
      text: kept,
      sent: textOnly(withContextNote(note, kept)),
      ...(note ? { volatile } : {}),
      after: transcript.length ? fingerprint(transcript.at(-1)!.text) : "",
    };
    delivered.delete(key);
    delivered.set(key, [...replay.matched, record]);
    if (delivered.size > MAX_DELIVERED_THREADS) delivered.delete(delivered.keys().next().value!);
    const system = halves.stable ?? turn.system;
    return [
      ...(system ? [{ role: "system" as const, content: system }] : []),
      ...transcript.map((message, index) => ({
        role: message.role,
        content: replay.content.get(index) ?? message.text,
      })),
      { role: "user", content },
    ];
  };
}
