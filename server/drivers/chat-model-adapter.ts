import type { TextGenerationOptions } from "../contracts.ts";
import type { Completion, OpenAIChatMessage } from "./openai-chat.ts";
import type { ChatToolDefinition } from "./chat-mcp-tools.ts";
import { ChatProtocolError } from "./openai-chat-protocol.ts";
import { type createModelRoutes, ModelRouteRefused, noRouteLeft, type ModelRoute } from "./openai-responses.ts";

type RouteCall = (
    route: ModelRoute,
    messages: OpenAIChatMessage[],
    model: string,
    stream: boolean,
    signal?: AbortSignal,
    onDelta?: (delta: string, kind: "assistant_text" | "reasoning_text") => void,
    tools?: ChatToolDefinition[],
    onUsage?: TextGenerationOptions["onUsage"],
) => Promise<Completion>;

export function createChatModelAdapter(options: { apiUrl: string; responsesOnly?: boolean; driverKind: string }, completeOn: RouteCall, routes: ReturnType<typeof createModelRoutes>) {

  return async (
    messages: OpenAIChatMessage[],
    model: string,
    stream: boolean,
    signal?: AbortSignal,
    onDelta?: (delta: string, kind: "assistant_text" | "reasoning_text") => void,
    tools: ChatToolDefinition[] = [],
    onUsage?: TextGenerationOptions["onUsage"],
  ): Promise<Completion> => {
    for (;;) {
      let replied = false;
      try {
        return await completeOn(routes.routeFor(model, tools.length > 0), messages, model, stream, signal, onDelta && ((text, kind) => {
          replied = true;
          onDelta(text, kind);
        }), tools, onUsage);
      } catch (error) {
        if (!(error instanceof ModelRouteRefused) || replied || signal?.aborted) throw error;
        if (!routes.advance(model, error.refusal)) throw new ChatProtocolError(noRouteLeft(error.message));
        console.warn(`${options.driverKind}: ${model} answered ${error.refusal}; now on ${routes.routeFor(model, true)}`);
      }
    }
  };
}
