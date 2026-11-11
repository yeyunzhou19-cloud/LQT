import { completeLingqituChat, readLingqituSession } from "@/lib/lingqitu-chat";
import { api } from "./api";
import { optimisticMessageId } from "./optimistic-send";
import type { Action, Message } from "./store";

type SendAction = Extract<Action, { type: "send" }>;

export function isLingqituTurn(action: SendAction): boolean {
  return Boolean(readLingqituSession()) && action.mode !== "goal" && !action.pointed?.length && !action.openPage && !action.followUp && !action.mentions?.length;
}

export function sendLingqituTurn({ action, threadId, sendId, messages, added, failed }: {
  action: SendAction;
  threadId: string;
  sendId: string;
  messages: readonly Message[];
  added: (threadId: string, message: Message) => void;
  failed: (error: unknown) => void;
}): void {
  const prior = messages
    .flatMap((message) => (message.role === "user" || message.role === "bot") && message.kind === "text" && message.text && message.id !== optimisticMessageId(sendId)
      ? [{ role: message.role === "user" ? "user" as const : "assistant" as const, content: message.text }]
      : [])
    .slice(-19);
  void completeLingqituChat([...prior, { role: "user", content: action.text }])
    .then((spoken) => {
      if (!spoken.ok) throw new Error(spoken.message);
      return api(`/api/bots/${action.botId}/lingqitu`, {
        method: "POST",
        body: JSON.stringify({ threadId, sendId, text: action.text, reply: spoken.text }),
      });
    })
    .then((body) => {
      if (body?.message && typeof body.threadId === "string") added(body.threadId, body.message);
      if (body?.reply && typeof body.threadId === "string") added(body.threadId, body.reply);
    })
    .catch(failed);
}
