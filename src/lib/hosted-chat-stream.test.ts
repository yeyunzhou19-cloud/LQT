import { expect, it } from "vitest";
import { readHostedChatStream } from "./hosted-chat-stream";

const encoder = new TextEncoder();
const frame = (event: string, data: unknown) => "event: " + event + "\r\ndata: " + JSON.stringify(data) + "\r\n\r\n";
const result = { ok: true, choices: [{ message: { content: "你好" } }] };

it("delivers fragmented UTF-8 before the final result", async () => {
  let source!: ReadableStreamDefaultController<Uint8Array>;
  let ready!: () => void;
  const first = new Promise<void>((resolve) => { ready = resolve; });
  const body = new ReadableStream<Uint8Array>({ start(controller) { source = controller; } });
  const deltas: string[] = [];
  const pending = readHostedChatStream(body, (value) => { deltas.push(value); ready(); });
  for (const byte of encoder.encode(frame("delta", { text: "你好" }))) source.enqueue(Uint8Array.of(byte));
  await first;
  expect(deltas).toEqual(["你好"]);
  source.enqueue(encoder.encode(frame("result", { status: 200, body: result })));
  await expect(pending).resolves.toEqual(result);
});

it("rejects a connection closed before settlement", async () => {
  const body = new Response(frame("delta", { text: "partial" })).body!;
  await expect(readHostedChatStream(body, () => {})).rejects.toThrow(/without result/);
});

it("cancels a pending read without publishing further deltas", async () => {
  const controller = new AbortController();
  const body = new ReadableStream<Uint8Array>({});
  const deltas: string[] = [];
  const pending = readHostedChatStream(body, (value) => deltas.push(value), controller.signal);
  controller.abort();
  await expect(pending).rejects.toThrow(/cancelled/);
  expect(deltas).toEqual([]);
});

it("returns an explicit unsuccessful settlement without treating text as success", async () => {
  const failure = { ok: false, message: "unavailable" };
  const body = new Response(frame("delta", { text: "partial" }) + frame("result", { status: 502, body: failure })).body!;
  await expect(readHostedChatStream(body, () => {})).resolves.toEqual(failure);
});
