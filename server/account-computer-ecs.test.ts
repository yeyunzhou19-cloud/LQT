import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installAccountComputerSync, refreshAccountComputer } from "./account-computer-session.ts";
import { provisionBoat, setComputerBootCheck, setComputerTransport } from "./aliyun-computer.ts";
import { createAliyunEcsStub, createLingqituAccountStub, type AliyunEcsStub, type LingqituAccountStub } from "./testing/aliyun-ecs-stub.ts";

const token = "a".repeat(64);
const start = (bot = "alpha") => provisionBoat({} as never, bot, bot);
let ecs: AliyunEcsStub;
let account: LingqituAccountStub;
let session: string;
let boardUnavailable: boolean;
let stop: () => void;

function localFetch(origin: string): typeof fetch {
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (boardUnavailable && url.pathname === "/api/board") return Promise.resolve(new Response(null, { status: 503 }));
    if (url.origin !== origin) throw new Error("Unexpected fixture origin");
    return fetch(input, { ...init, redirect: "error" });
  };
}

beforeEach(async () => {
  ecs = await createAliyunEcsStub({ accessKeySecret: "fixture-secret" });
  account = await createLingqituAccountStub({ token, turns: 4 });
  for (const [key, value] of Object.entries(ecs.env())) vi.stubEnv(key, value);
  setComputerTransport(localFetch(ecs.url));
  session = token;
  boardUnavailable = false;
  stop = installAccountComputerSync(() => ({ token: session, botIds: ["alpha", "beta"] }), {
    payOrigin: account.url,
    fetch: localFetch(account.url),
  });
  await refreshAccountComputer();
});

afterEach(async () => {
  stop();
  setComputerBootCheck(async () => {});
  await refreshAccountComputer({ token: "" });
  setComputerTransport(fetch);
  vi.unstubAllEnvs();
  await Promise.all([account.close(), ecs.close()]);
});

it("checks the session and remaining turns before every start", async () => {
  const first = await start();
  const count = ecs.calls.length;
  account.turns = 0;
  await expect(start()).rejects.toMatchObject({ code: "quota" });
  account.turns = 4;
  boardUnavailable = true;
  await expect(start()).rejects.toMatchObject({ code: "quota" });
  boardUnavailable = false;
  session = "b".repeat(64);
  await expect(start()).rejects.toMatchObject({ code: "quota" });
  session = "";
  await expect(start()).rejects.toMatchObject({ code: "quota" });
  expect(ecs.calls).toHaveLength(count);
  session = token;
  expect((await start("beta")).boxId).toBe(first.boxId);
});

it("shares one creation across concurrent bots on the same account", async () => {
  const [a, b] = await Promise.all([start(), start("beta")]);
  expect(ecs.callsTo("RunInstances")).toHaveLength(1);
  expect(a.boxId).toBe(b.boxId);
});

it("does not share a pending start with a caller whose quota has expired", async () => {
  const gate = ecs.gateAction("RunInstances");
  const first = start();
  try {
    await Promise.race([gate.entered, first]);
    account.turns = 0;
    await expect(start("beta")).rejects.toMatchObject({ code: "quota" });
  } finally {
    gate.release();
    await first;
  }
  expect(ecs.callsTo("RunInstances")).toHaveLength(1);
});

it("clears failed starts so a later request can retry", async () => {
  ecs.failAction("RunInstances", { status: 503 });
  await expect(start()).rejects.toMatchObject({ code: "provider", status: 503 });
  ecs.failAction("RunInstances", null);
  expect((await start()).state).toBe("idle");
  expect(ecs.callsTo("RunInstances")).toHaveLength(2);
});

it("keeps a different account independent during a pending start", async () => {
  const originalAccount = account.accountId;
  const original = await start();
  account.accountId = "acct_other";
  const gate = ecs.gateAction("RunInstances");
  const other = start();
  try {
    await Promise.race([gate.entered, other]);
    account.accountId = originalAccount;
    expect((await start()).boxId).toBe(original.boxId);
  } finally {
    gate.release();
    await other;
  }
  expect((await other).boxId).not.toBe(original.boxId);
  expect(ecs.callsTo("RunInstances")).toHaveLength(2);
});
