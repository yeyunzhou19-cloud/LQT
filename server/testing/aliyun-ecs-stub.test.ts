import { describe, expect, it } from "vitest";
import { createAliyunEcsStub, createLingqituAccountStub } from "./aliyun-ecs-stub.ts";

describe("ECS test fixture isolation", () => {
  it("restores initial state and cancels held requests on reset", async () => {
    const stub = await createAliyunEcsStub();
    try {
      const call = (action: string, params: Record<string, string> = {}) =>
        fetch(stub.url + "/?" + new URLSearchParams({ Action: action, ...params }), {
          signal: AbortSignal.timeout(4000),
        });
      expect((await call("RunInstances", { InstanceName: "first" })).ok).toBe(true);
      stub.hideInstance("first");
      stub.failAction("DescribeInstances", { code: "InjectedFailure" });
      const gate = stub.gateAction("RunInstances");
      const pending = call("RunInstances", { InstanceName: "held" });
      await gate.entered;
      stub.reset();
      expect((await pending).status).toBe(503);
      expect(stub.instances.size).toBe(0);
      expect(stub.calls).toEqual([]);
      expect((await call("DescribeInstances")).ok).toBe(true);
      expect((await call("RunInstances", { InstanceName: "first" })).ok).toBe(true);
      expect(stub.instances.get("first")?.InstanceId).toBe("i-stub-1");
      const listed = await (await call("DescribeInstances")).json();
      expect(listed).toMatchObject({ Instances: { Instance: [{ InstanceName: "first" }] } });
    } finally {
      await stub.close();
    }
  });

  it("rejects duplicate gates and ignores releases from retired gates", async () => {
    const stub = await createAliyunEcsStub();
    try {
      const old = stub.gateAction("RunInstances");
      expect(() => stub.gateAction("RunInstances")).toThrow(/active gate/);
      old.release();
      const gate = stub.gateAction("RunInstances");
      old.release();
      const pending = fetch(stub.url + "/?Action=RunInstances&InstanceName=held", {
        signal: AbortSignal.timeout(4000),
      });
      await gate.entered;
      expect(stub.instances.size).toBe(0);
      gate.release();
      expect((await pending).ok).toBe(true);
      expect(stub.instances.size).toBe(1);
    } finally {
      await stub.close();
    }
  });

  it("closes with a held mutation without applying it", async () => {
    const stub = await createAliyunEcsStub();
    try {
      const gate = stub.gateAction("RunInstances");
      const pending = fetch(stub.url + "/?Action=RunInstances&InstanceName=held", {
        signal: AbortSignal.timeout(4000),
      }).then((response) => response.status, () => null);
      await gate.entered;
      await stub.close();
      const status = await pending;
      expect(status === null || status === 503).toBe(true);
      expect(stub.instances.size).toBe(0);
    } finally {
      await stub.close();
    }
  });
});

describe("account test fixture isolation", () => {
  it("authenticates extra routes and restores initial account state", async () => {
    const token = "a".repeat(64);
    const stub = await createLingqituAccountStub({ token, accountId: "original", turns: 8 });
    try {
      let invoked = 0;
      stub.route("POST", "/api/test-extra", () => {
        invoked += 1;
        return { body: { ok: true } };
      });
      const post = (value?: string) => fetch(stub.url + "/api/test-extra", {
        method: "POST",
        headers: value ? { authorization: "Bearer " + value } : {},
        signal: AbortSignal.timeout(4000),
      });
      expect((await post()).status).toBe(401);
      expect((await post("b".repeat(64))).status).toBe(401);
      expect(invoked).toBe(0);
      expect((await post(token)).status).toBe(200);
      expect(invoked).toBe(1);
      stub.accountId = "changed";
      stub.turns = 0;
      stub.reset();
      expect(stub.calls).toEqual([]);
      expect(stub.accountId).toBe("original");
      expect(stub.turns).toBe(8);
      expect((await post(token)).status).toBe(404);
    } finally {
      await stub.close();
    }
  });
});
