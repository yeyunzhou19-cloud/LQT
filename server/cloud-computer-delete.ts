// A cloud-computer delete waits for a nod at every access level. The command runs only after the person allows it.
import { randomUUID } from "node:crypto";
import type { Notification } from "../shared/notification.ts";
import { HELD_NOTE } from "./auto-approve.ts";
import { appendDecision } from "./decision-log.ts";
import { buildNotification } from "./notify.ts";
import { nodDetail } from "./nod-scope.ts";
import { conversationLanguage, serverLine } from "./server-lines.ts";
import type { BotRecord, Store } from "./store.ts";
import { turnWaitedOnPerson } from "./waiting-on-person.ts";

/** Inside the cloud-computer call budget, so a late abort cannot run the delete before this card times out. */
export const CLOUD_DELETE_HOLD_MS = 8 * 60_000;

type Answer = "allow" | "deny" | "timeout";

interface Pending {
  threadId: string;
  botId: string;
  messageId: string;
  summary: string;
  settle: (answer: Answer) => void;
  answered?: Answer;
  timer?: ReturnType<typeof setTimeout>;
}

type DeleteBot = Pick<BotRecord, "id" | "name" | "color" | "avatarUrl" | "notifications">;

export interface CloudDeleteNods {
  confirm(input: {
    bot: DeleteBot;
    threadId: string;
    command: string;
    signal: AbortSignal;
    group: boolean;
    active: () => boolean;
  }): Promise<boolean>;
  resolve(threadId: string, requestId: string, behavior: "allow" | "deny" | "answer"): { claimed: false } | { claimed: true; allowed: boolean; already?: boolean };
  cancel(threadId: string): void;
}

export function createCloudDeleteNods(deps: {
  store: Pick<Store, "appendMessage" | "bot" | "messagesFor" | "patchMessage" | "setActivity" | "setTaskActivity" | "taskByThread">;
  dataDir: string;
  notify: (notification: Notification | null) => void;
  holdMs?: number;
}): CloudDeleteNods {
  const pending = new Map<string, Pending>();
  const settled = new Map<string, { threadId: string; allowed: boolean }>();
  const holdMs = deps.holdMs ?? CLOUD_DELETE_HOLD_MS;

  const take = (requestId: string, answer: Answer): Pending | undefined => {
    const entry = pending.get(requestId);
    if (!entry || entry.answered) return undefined;
    entry.answered = answer;
    if (entry.timer) clearTimeout(entry.timer);
    pending.delete(requestId);
    settled.set(requestId, { threadId: entry.threadId, allowed: answer === "allow" });
    entry.settle(answer);
    return entry;
  };

  const patch = (entry: Pending, card: { answered: string; dismissed?: boolean; expired?: boolean }) => {
    const message = deps.store.messagesFor(entry.threadId).find((item) => item.id === entry.messageId);
    if (!message?.card || message.card.answered || message.card.dismissed) return;
    deps.store.patchMessage(entry.threadId, message.id, { card: { ...message.card, ...card } });
  };

  return {
    resolve(threadId, requestId, behavior) {
      const entry = pending.get(requestId);
      if (!entry || entry.threadId !== threadId) {
        const done = settled.get(requestId);
        if (!done || done.threadId !== threadId) return { claimed: false };
        return { claimed: true, allowed: done.allowed, already: true };
      }
      if (entry.answered) return { claimed: true, allowed: entry.answered === "allow", already: true };
      const allowed = behavior === "allow";
      patch(entry, { answered: allowed ? "allow" : "deny" });
      const bot = deps.store.bot(entry.botId);
      appendDecision(deps.dataDir, {
        threadId, requestId, botId: entry.botId, botName: bot?.name,
        tool: "exec", summary: entry.summary,
        decision: allowed ? "user-approved" : "user-denied", source: "user",
      });
      take(requestId, allowed ? "allow" : "deny");
      return { claimed: true, allowed };
    },
    cancel(threadId) {
      for (const [requestId, entry] of pending) {
        if (entry.threadId !== threadId || entry.answered) continue;
        patch(entry, { answered: "unavailable", dismissed: true });
        take(requestId, "deny");
      }
    },
    async confirm(input) {
      if (input.signal.aborted || !input.active()) return false;
      const requestId = randomUUID();
      let settle!: (answer: Answer) => void;
      const answer = new Promise<Answer>((resolve) => { settle = resolve; });
      const summary = nodDetail(undefined, input.command);
      const entry: Pending = {
        threadId: input.threadId,
        botId: input.bot.id,
        messageId: "",
        summary,
        settle,
      };
      const message = deps.store.appendMessage(input.threadId, {
        role: "bot",
        kind: "options",
        ...(input.group ? { from: { botId: input.bot.id, name: input.bot.name, color: input.bot.color } } : {}),
        card: {
          title: serverLine(conversationLanguage(input.threadId), "server.approval.needed"),
          subtitle: summary,
          options: ["Allow", "Deny"],
          requestId,
          requestType: "permission",
          tool: "exec",
          held: HELD_NOTE["approval.held.nod"],
          heldCode: "approval.held.nod",
        },
      });
      entry.messageId = message.id;
      entry.timer = setTimeout(() => {
        patch(entry, { answered: "unavailable", dismissed: true, expired: true });
        take(requestId, "timeout");
      }, holdMs);
      entry.timer.unref?.();
      pending.set(requestId, entry);
      appendDecision(deps.dataDir, {
        threadId: input.threadId, requestId, botId: input.bot.id, botName: input.bot.name,
        tool: "exec", summary, decision: "card-shown", source: "nod-required",
      });
      if (input.group) deps.store.setActivity(input.bot.id, "waiting-on-you");
      else if (deps.store.taskByThread(input.bot.id, input.threadId)?.busy) deps.store.setTaskActivity(input.bot.id, input.threadId, "waiting-on-you");
      deps.notify(buildNotification("approval", input.bot, input.threadId, summary, { avatarUrl: input.bot.avatarUrl }));
      const onAbort = () => {
        patch(entry, { answered: "unavailable", dismissed: true });
        take(requestId, "deny");
      };
      if (input.signal.aborted) onAbort();
      else input.signal.addEventListener("abort", onAbort, { once: true });
      const verdict = await answer;
      input.signal.removeEventListener("abort", onAbort);
      if (verdict !== "allow" || input.signal.aborted || !input.active()) return false;
      const waiting = deps.store.bot(input.bot.id);
      if (input.group) {
        if (turnWaitedOnPerson(waiting)) deps.store.setActivity(input.bot.id, "working");
      } else if (turnWaitedOnPerson(deps.store.taskByThread(input.bot.id, input.threadId))) {
        deps.store.setTaskActivity(input.bot.id, input.threadId, "working");
      }
      return true;
    },
  };
}
