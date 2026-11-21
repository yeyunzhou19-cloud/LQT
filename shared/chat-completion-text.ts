/** Chat-completions text, the same delta the OpenAI runtime reads (`choices[].delta.content`).
 * The hosted 灵启途 path also accepts a non-stream `message.content`, which is what
 * The hosted chat returns the same shape from the domestic origin. No model name is read or sent here. */

export function chatCompletionText(content: unknown): string {
  return typeof content === "string" ? content : "";
}

export function takeChatCompletionDelta(block: string): string {
  const data = block
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .join("\n");
  if (!data || data === "[DONE]") return "";
  try {
    const row = JSON.parse(data) as {
      choices?: { delta?: { content?: unknown }; message?: { content?: unknown } }[];
      error?: unknown;
      ok?: unknown;
      message?: unknown;
    };
    const choice = row.choices?.[0];
    return chatCompletionText(choice?.delta?.content) || chatCompletionText(choice?.message?.content);
  } catch {
    return "";
  }
}

const VENDOR = /openai|anthropic|claude|gpt-|deepseek|aliyun|grok|qwen/i;
const BALANCE = /insufficient_quota|insufficient_balance|billing|exceeded your current quota|credit balance/i;

/** Upstream balance and vendor wording stay the public network error. */
export function publicHostError(message: string): string {
  const text = message.trim();
  if (!text || VENDOR.test(text) || BALANCE.test(text)) return "网络错误，稍后重试";
  return text;
}

export function messageFromBody(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const record = body as { ok?: unknown; message?: unknown; error?: unknown };
  if (record.ok === false && typeof record.message === "string") return publicHostError(record.message);
  if (typeof record.error === "string") return publicHostError(record.error);
  if (record.error && typeof record.error === "object" && typeof (record.error as { message?: unknown }).message === "string") {
    return publicHostError((record.error as { message: string }).message);
  }
  return "";
}

export async function readChatCompletion(response: Response): Promise<{ text: string; error: string }> {
  const type = response.headers.get("content-type") ?? "";
  if (!response.ok || type.includes("application/json")) {
    let body: unknown = null;
    try { body = await response.json(); } catch { body = null; }
    const spoken = chatCompletionText((body as { choices?: { message?: { content?: unknown } }[] } | null)?.choices?.[0]?.message?.content);
    if (response.ok && spoken.trim()) return { text: spoken.trim(), error: "" };
    return { text: "", error: messageFromBody(body) || "网络错误，稍后重试" };
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const spoken = takeChatCompletionDelta(await response.text());
    return spoken.trim() ? { text: spoken.trim(), error: "" } : { text: "", error: "网络错误，稍后重试" };
  }
  const decoder = new TextDecoder();
  let buffer = "";
  let spoken = "";
  for (;;) {
    const step = await reader.read();
    buffer += decoder.decode(step.value ?? new Uint8Array(), { stream: !step.done });
    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop() ?? "";
    for (const part of parts) spoken += takeChatCompletionDelta(part);
    if (step.done) break;
  }
  if (buffer.trim()) spoken += takeChatCompletionDelta(buffer);
  return spoken.trim() ? { text: spoken.trim(), error: "" } : { text: "", error: "网络错误，稍后重试" };
}
