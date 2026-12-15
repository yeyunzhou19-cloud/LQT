import { createServer } from "node:http";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-lingqitu.ts";
import { createAliyunEcsStub, createLingqituAccountStub } from "./testing/aliyun-ecs-stub.ts";

it("keeps the selected API model for direct, group and scheduled Boat turns and preserves human control", async () => {
  const requests: any[] = [];
  const commands: string[] = [];
  const ecs = await createAliyunEcsStub({
    onCommand: (command) => {
      commands.push(command);
      return { stdout: `captured${Buffer.from("/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD8qqKKKAP/2Q==").toString("utf8")}` };
    },
  });
  const account = await createLingqituAccountStub();
  const upstream = createServer(async (req, res) => {
    const path = new URL(req.url ?? "/", "http://fixture").pathname;
    let raw = ""; for await (const part of req) raw += part;
    const body = raw ? JSON.parse(raw) : {};
    res.setHeader("content-type", "application/json");
    if (path === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "chosen-vision-model" }, { id: "other-default" }] }));
    if (path === "/v1/chat/completions") {
      requests.push(body);
      const completed = body.messages.some((message: any) => message.role === "tool");
      const tool = body.tools?.find((entry: any) => entry.function.name === "computer_screenshot");
      return res.end(JSON.stringify({ choices: [{ message: completed
        ? { role: "assistant", content: "Fixture completed." }
        : { role: "assistant", content: null, tool_calls: [{ id: "capture", type: "function", function: { name: tool?.function.name ?? "missing_computer", arguments: "{}" } }] },
      finish_reason: completed ? "stop" : "tool_calls" }] }));
    }
    res.end("{}");
  });
  await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const address = upstream.address();
  if (!address || typeof address === "string") throw new Error("fixture failed to bind");
  const origin = `http://127.0.0.1:${address.port}`;
  const fixture = await launchVerificationServer({ ...process.env, ...ecs.env, LINGQITU_ACCOUNT_URL: account.url, LINGQITU_AGENTS_TOOL_BRIDGE: "0" }).catch(async error => {
    await ecs.close(); await account.close();
    upstream.closeAllConnections(); await new Promise<void>(resolve => upstream.close(() => resolve())); throw error;
  });
  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(fixture.info.url + path, { method, headers: { "content-type": "application/json", origin: fixture.info.url }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const result = await response.json() as any;
    expect(response.ok, JSON.stringify(result)).toBe(true);
    return result;
  };
  const control = (args: string[]) => runControlOmb([...args, "--url", fixture.info.url]) as Promise<any>;
  try {
    await api("POST", "/api/lingqitu/session", { token: account.token });
    await api("PATCH", "/api/config", { openaiCompat: { key: "synthetic-model-key", url: origin + "/v1", model: "other-default" } });
    const { bot } = await control(["new-bot", "--name", "Boat API fixture"]);
    await control(["set-model", "--bot", bot.id, "--instance", "openaiCompat", "--model", "chosen-vision-model"]);
    // On Ask, so each computer call stops on its card.
    await api("PATCH", `/api/bots/${bot.id}`, { computer: "cloud", browser: false, approvalMode: "ask" });
    let group: any;
    for (const scenario of ["direct", "held", "group"]) {
      if (scenario === "group") ({ group } = await api("POST", "/api/groups", { name: "Boat fixture room", memberIds: [bot.id], setup: { bulletin: "", defaultResponder: { kind: "member", botId: bot.id } } }));
      const before = requests.length;
      const destination = scenario === "group" ? ["--channel", group.id, "--task", group.threadId] : ["--bot", bot.id, "--task", bot.activeTaskId];
      await control([scenario === "group" ? "send-channel" : "send", ...destination, "--text", "Inspect the assigned cloud desktop."]);
      const waiting = await control(["wait", ...destination, "--timeout", "20"]);
      expect(waiting.status, JSON.stringify({ scenario, waiting })).toBe("needs-user");
      const current = await api("GET", "/api/bots");
      const conversation = scenario === "group" ? current.groups.find((item: any) => item.id === group.id) : current.bots.find((item: any) => item.id === bot.id);
      const card = conversation.messages.find((message: any) => message.card?.requestId && !message.card.answered)?.card;
      expect(card?.requestId).toBeTruthy();
      const commandsBefore = commands.length;
      if (scenario === "held") await api("POST", `/api/bots/${bot.id}/computer/control`, { action: "take" });
      await api("POST", `/api/threads/${scenario === "group" ? group.threadId : bot.activeTaskId}/respond`, { requestId: card.requestId, behavior: "allow" });
      if (scenario === "held") {
        await new Promise(resolve => setTimeout(resolve, 1_000));
        expect(commands).toHaveLength(commandsBefore);
        await api("POST", `/api/bots/${bot.id}/computer/control`, { action: "release" });
      }
      const settled = await control(["wait", ...destination, "--timeout", "20"]);
      expect(settled.status).toBe(scenario === "held" ? "failed" : "settled");
      // This fake is on loopback, so it counts as a local model: a failed call gets up to two rounds to correct it.
      expect(requests.slice(before)).toHaveLength(scenario === "held" ? 4 : 2);
      expect(requests.slice(before).every(request => request.model === "chosen-vision-model")).toBe(true);
      const followup = requests[before + 1].messages;
      if (scenario === "held") {
        expect(followup.at(-1).content).toContain("The person has handed this computer back. This call was NOT performed");
      } else {
        expect(followup.at(-1).content[1].type).toBe("image_url");
      }
    }
    const beforeRoutine = requests.length;
    const { routine } = await api("POST", "/api/routines", { name: "Cloud fixture", botId: bot.id,
      prompt: "Inspect the assigned cloud desktop.", runOn: "cloud", enabled: false,
      schedule: { type: "interval", everyMinutes: 60, anchorAt: Date.now() + 3_600_000 } });
    const readiness = ecs.gate("DescribeInstances");
    const { run } = await api("POST", `/api/routines/${routine.id}/run`, {});
    let routineThread = "";
    await expect.poll(async () => {
      routineThread = (await api("GET", "/api/routines")).runs.find((entry: any) => entry.id === run.id)?.threadId ?? "";
      return routineThread;
    }, { timeout: 15_000 }).not.toBe("");
    await readiness.entered;
    const destination = ["--bot", bot.id, "--task", routineThread];
    const preparing = (await api("GET", "/api/bots")).bots.find((item: any) => item.id === bot.id)
      .tasks.find((task: any) => task.threadId === routineThread);
    expect(preparing).toMatchObject({ busy: true, activity: "working" });
    expect((await control(["wait", ...destination, "--timeout", "1"])).status).toBe("timed-out");
    ecs.clearGate("DescribeInstances");
    readiness.release();
    const waiting = await control(["wait", ...destination, "--timeout", "20"]);
    expect(waiting.status, JSON.stringify(waiting)).toBe("needs-user");
    const routineMessages = await api("GET", `/api/threads/${routineThread}/messages?limit=30`);
    const card = routineMessages.messages.find((message: any) => message.card?.requestId && !message.card.answered)?.card;
    expect(card?.requestId).toBeTruthy();
    await api("POST", `/api/threads/${routineThread}/respond`, { requestId: card.requestId, behavior: "allow" });
    expect((await control(["wait", ...destination, "--timeout", "20"])).status).toBe("settled");
    expect(requests.slice(beforeRoutine)).toHaveLength(2);
    expect(requests.slice(beforeRoutine).every(request => request.model === "chosen-vision-model")).toBe(true);
    expect(commands.some(command => command.includes(".model.jpg"))).toBe(true);
    const cancelledReadiness = ecs.gate("DescribeInstances");
    const beforeCancel = requests.length;
    const { run: cancelled } = await api("POST", `/api/routines/${routine.id}/run`, {});
    let cancelledThread = "";
    await expect.poll(async () => {
      cancelledThread = (await api("GET", "/api/routines")).runs.find((entry: any) => entry.id === cancelled.id)?.threadId ?? "";
      return cancelledThread;
    }, { timeout: 15_000 }).not.toBe("");
    await cancelledReadiness.entered;
    expect((await api("POST", `/api/routine-runs/${cancelled.id}/cancel`, {})).run.status).toBe("cancelled");
    ecs.clearGate("DescribeInstances");
    cancelledReadiness.release();
    const stopped = await control(["wait", "--bot", bot.id, "--task", cancelledThread, "--timeout", "20"]);
    expect(stopped.status).toBe("settled");
    expect(requests).toHaveLength(beforeCancel);
    const cancelledMessages = await api("GET", `/api/threads/${cancelledThread}/messages?limit=30`);
    expect(cancelledMessages.messages.some((message: any) => message.card?.requestId)).toBe(false);
    const expectBlockedRun = async (reason: RegExp, retried?: "provider") => {
      const before = requests.length;
      const { run: blocked } = await api("POST", `/api/routines/${routine.id}/run`, {});
      const latest = async () => (await api("GET", "/api/routines")).runs.find((entry: any) => entry.id === blocked.id);
      // A passing failure starts the run once more after a short wait, and the second failure keeps the same reason.
      if (retried) await expect.poll(latest, { timeout: 15_000 }).toMatchObject({ status: "queued", retried, attention: expect.stringMatching(reason) });
      await expect.poll(async () => {
        const run = await latest();
        return run?.status === "failed" ? run.error : "";
      }, { timeout: retried ? 45_000 : 15_000 }).toMatch(retried ? new RegExp(`^Failed after one automatic retry: .*${reason.source}`, reason.flags) : reason);
      expect(requests).toHaveLength(before);
    };
    await api("PATCH", "/api/config", { openaiCompat: { key: "", url: origin + "/v1", model: "other-default" } });
    await expectBlockedRun(/target bot's model is not ready/i);
    await api("PATCH", "/api/config", { openaiCompat: { key: "synthetic-model-key", url: origin + "/v1", model: "other-default" } });
    ecs.fault("DescribeInstances", { status: 503, code: "ServiceUnavailable", message: "Fixture ECS unavailable" });
    // A Boat that answers 503 is a temporary outage, not something only the owner can fix.
    await expectBlockedRun(/cloud computer could not be checked/i, "provider");
  } finally {
    ecs.clearGate("DescribeInstances");
    await fixture.close(); await ecs.close(); await account.close(); upstream.closeAllConnections();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
}, 90_000);
