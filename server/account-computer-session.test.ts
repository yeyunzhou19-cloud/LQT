import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { computerOwnerForBot, resetAccountComputers } from "./account-computer.ts";
import { cloudRoutineQuota, installAccountComputerSync, refreshAccountComputer } from "./account-computer-session.ts";
import { provisionBoat, setComputerBootCheck, setComputerQuotaCheck, sleepBoat } from "./aliyun-computer.ts";
import { createAliyunEcsStub, createLingqituAccountStub } from "./testing/aliyun-ecs-stub.ts";

const TOKEN = "a".repeat(64);
const SECRET = "test-secret";

describe("signed-in account computer", () => {
  let stop = () => {};
  let ecs: Awaited<ReturnType<typeof createAliyunEcsStub>> | undefined;
  let account: Awaited<ReturnType<typeof createLingqituAccountStub>> | undefined;

  afterEach(async () => {
    stop();
    setComputerBootCheck(async () => {});
    setComputerQuotaCheck(() => false);
    await refreshAccountComputer({ token: "" });
    resetAccountComputers();
    vi.unstubAllEnvs();
    await Promise.all([ecs?.close(), account?.close()]);
    ecs = undefined;
    account = undefined;
  });

  it("the desktop server binds bots from the signed-in session and starts through the Aliyun provider", () => {
    const index = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
    const power = readFileSync(new URL("./host/cloud-computer-power.ts", import.meta.url), "utf8");
    expect(index).toContain('from "./aliyun-computer.ts"');
    expect(index).toContain("installAccountComputerSync");
    expect(index).not.toContain('from "./boat.ts"');
    expect(power).toContain('from "../aliyun-computer.ts"');
    expect(power).not.toContain('from "../boat.ts"');
  });

  it("binds every bot to the signed-in account and refuses to boot until turns are above zero", async () => {
    ecs = await createAliyunEcsStub({ accessKeySecret: SECRET });
    account = await createLingqituAccountStub({ token: TOKEN, accountId: "acct_1", turns: 0 });
    for (const [key, value] of Object.entries(ecs.env())) vi.stubEnv(key, value);
    stop = installAccountComputerSync(() => ({ token: TOKEN, botIds: ["bot-a", "bot-b"] }), {
      payOrigin: account.url,
    });
    await refreshAccountComputer();
    expect(computerOwnerForBot("bot-a")).toBe("acct_1");
    expect(computerOwnerForBot("bot-b")).toBe("acct_1");
    expect(computerOwnerForBot("bot-new")).toBe("acct_1");
    expect(await cloudRoutineQuota()).toBe(0);

    await expect(provisionBoat({} as never, "bot-a", "Ada")).rejects.toMatchObject({ code: "quota" });
    expect(ecs.calls).toEqual([]);

    account.turns = 4;
    expect(await cloudRoutineQuota()).toBe(4);
    expect(ecs.calls).toEqual([]);
    const started = await provisionBoat({} as never, "bot-b", "Bo");
    const again = await provisionBoat({} as never, "bot-new", "New");
    expect(started.boxId).toBe(again.boxId);
    expect(ecs.callsTo("RunInstances")).toHaveLength(1);

    await sleepBoat({} as never, "bot-a");
    expect(ecs.callsTo("StopInstance")).toHaveLength(1);
    const woken = await provisionBoat({} as never, "bot-new", "New");
    expect(woken.boxId).toBe(started.boxId);
    expect(ecs.callsTo("StartInstance")).toHaveLength(1);
    expect(ecs.callsTo("RunInstances")).toHaveLength(1);
  });
});
