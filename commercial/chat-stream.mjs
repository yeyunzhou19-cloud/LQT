/** Incremental upstream SSE reader. Only public text deltas are exposed.
 * Keep a possible credential prefix private until it can safely be released. */
export async function readChatStream(body, { protocol, secret = "", onDelta, onEvent, signal }) {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let raw = "", pending = "", withheld = "", terminal = false;
  let frame = [], eventName = "";
  const tools = new Map();
  function validateTools() {
    for (const tool of tools.values()) {
      if (!tool.closed) throw new Error("incomplete tool call");
      if (tool.json) {
        const parsed = JSON.parse(tool.json);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid tool input");
      }
    }
  }
  const limit = 8_000_000;
  const check = () => { if (signal?.aborted) throw new Error("stream cancelled"); };
  function emit(chunk, flush = false) {
    withheld += chunk;
    let safe = "";
    if (secret) {
      let at;
      while ((at = withheld.indexOf(secret)) !== -1) {
        safe += withheld.slice(0, at) + "[redacted]";
        withheld = withheld.slice(at + secret.length);
      }
    }
    let hold = 0;
    if (!flush && secret) {
      for (let n = Math.min(secret.length - 1, withheld.length); n > 0; n--) {
        if (secret.startsWith(withheld.slice(-n))) { hold = n; break; }
      }
    }
    safe += withheld.slice(0, withheld.length - hold);
    withheld = withheld.slice(withheld.length - hold);
    if (safe) { check(); onDelta(safe); }
  }
  function dispatch() {
    const data = frame.join("\n").trim();
    const name = eventName;
    frame = [];
    eventName = "";
    if (name === "error") throw new Error("upstream stream error");
    if (!data) return;
    if (data === "[DONE]") {
      if (protocol !== "openai") throw new Error("unexpected stream terminator");
      terminal = true;
      return;
    }
    const event = JSON.parse(data);
    if (!event || typeof event !== "object" || event.error || event.type === "error") throw new Error("upstream stream error");
    onEvent?.(event);
    // Normalize multi-line frames for the existing final reply/tool parser.
    raw += "data: " + JSON.stringify(event) + "\n\n";
    if (raw.length > limit) throw new Error("stream too large");
    if (protocol === "anthropic") {
      if (event.type === "content_block_start" && event.content_block?.type === "tool_use") {
        if (tools.has(event.index)) throw new Error("duplicate tool block");
        tools.set(event.index, { json: "", closed: false });
      }
      if (event.type === "content_block_delta" && event.delta?.type === "input_json_delta") {
        const tool = tools.get(event.index);
        if (!tool || tool.closed || typeof event.delta.partial_json !== "string") throw new Error("invalid tool delta");
        tool.json += event.delta.partial_json;
      }
      if (event.type === "content_block_stop" && tools.has(event.index)) tools.get(event.index).closed = true;
      if (event.type === "message_stop") { validateTools(); terminal = true; }
      if (event.type === "content_block_delta" && event.delta?.type === "text_delta" && typeof event.delta.text === "string") emit(event.delta.text);
    } else {
      const chunk = event.choices?.[0]?.delta?.content;
      if (typeof chunk === "string") emit(chunk);
    }
  }
  function line(value) {
    if (value.endsWith("\r")) value = value.slice(0, -1);
    if (!value) { dispatch(); return; }
    if (value.startsWith(":")) return;
    const colon = value.indexOf(":");
    const field = colon < 0 ? value : value.slice(0, colon);
    let data = colon < 0 ? "" : value.slice(colon + 1);
    if (data.startsWith(" ")) data = data.slice(1);
    if (field === "data") frame.push(data);
    else if (field === "event") eventName = data;
  }
  let received = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    check();
    while (!terminal) {
      const { done, value } = await reader.read();
      check();
      const chunk = done ? decoder.decode() : decoder.decode(value, { stream: true });
      received += chunk.length;
      if (received > limit) throw new Error("stream too large");
      pending += chunk;
      let end;
      while (!terminal && (end = pending.indexOf("\n")) !== -1) {
        const next = pending.slice(0, end);
        pending = pending.slice(end + 1);
        line(next);
      }
      if (done) {
        if (!terminal) throw new Error("stream ended before completion");
        break;
      }
    }
    check();
    emit("", true);
    return raw;
  } finally {
    signal?.removeEventListener("abort", abort);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
