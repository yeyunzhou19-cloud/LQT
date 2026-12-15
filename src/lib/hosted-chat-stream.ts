/** Read the hosted chat event stream. Only a final result completes a turn. */
export async function readHostedChatStream(
  body: ReadableStream<Uint8Array>,
  onDelta: (text: string) => void,
  signal?: AbortSignal,
): Promise<unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "", name = "", data: string[] = [], received = 0;
  let completed = false, result: unknown;
  const check = () => { if (signal?.aborted) throw new Error("chat cancelled"); };
  const abort = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener("abort", abort, { once: true });
  const dispatch = () => {
    const event = name;
    const payload = data.join("\n");
    name = "";
    data = [];
    if (!payload) return;
    const value: unknown = JSON.parse(payload);
    if (!value || typeof value !== "object") throw new Error("invalid chat event");
    const row = value as Record<string, unknown>;
    if (event === "delta") {
      if (typeof row.text !== "string") throw new Error("invalid chat delta");
      check();
      onDelta(row.text);
    } else if (event === "result") {
      if (!Number.isInteger(row.status) || !row.body || typeof row.body !== "object") throw new Error("invalid chat result");
      result = row.body;
      completed = true;
    } else throw new Error("unexpected chat event");
  };
  try {
    check();
    while (!completed) {
      const { done, value } = await reader.read();
      check();
      const chunk = done ? decoder.decode() : decoder.decode(value, { stream: true });
      received += chunk.length;
      if (received > 16_000_000) throw new Error("chat response too large");
      pending += chunk;
      let newline: number;
      while (!completed && (newline = pending.indexOf("\n")) !== -1) {
        let line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (!line) dispatch();
        else if (line.startsWith("event:")) name = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
      if (done && !completed) throw new Error("chat stream ended without result");
    }
    check();
    return result;
  } finally {
    signal?.removeEventListener("abort", abort);
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
