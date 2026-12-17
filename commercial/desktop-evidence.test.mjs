import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { setCoreRuntimePort, setHostedCall, setRuntimeRoot, setRuntimeToolHost } from "./orchestration.mjs";
import { credit, handlePay, handlePayRequest, loadPayState } from "./pay/server.mjs";
import * as coreDispatch from "../server/core-dispatch.ts";
import {
  bindDesktopRuntimeTask,
  boundDesktopTask,
  companyTaskTurnAllowed,
  evidenceFromObservation,
  flushDesktopTurn,
  noteRuntimeEvent,
  noteRuntimeFiles,
  observedToolFiles,
  reportRuntimeEvidence,
  resetDesktopEvidence,
} from "./desktop-evidence.mjs";

const ORIGIN = "http://127.0.0.1:9";
const AWAIT = "等待已配对桌面回写执行证据。";
const DESKTOP_ONLY = "只有已配对桌面可以回写执行证据。";

function signUp(email, clock) {
  clock.now += 2 * 60 * 60 * 1000;
  const asked = handlePay("POST", "/api/auth/email-code", { email, purpose: "register" }, "", clock.now, { mail: true });
  const code = asked.mail?.text.match(/验证码：(\d{6})/)?.[1] ?? "";
  return handlePay("POST", "/api/auth/register", { email, password: "long-enough", code, agreed: true }, "", clock.now);
}

function tool(itemId, ok, name) {
  return { itemId, ok, name };
}

test("counts come from tool rows, and a raw number or a secret path is not evidence", () => {
  assert.equal(evidenceFromObservation({ okToolCalls: 4, commands: 2, filesChanged: ["notes/a.txt"] }), null);
  assert.equal(evidenceFromObservation({ tools: [tool("s", false, "bash")] }), null);
  assert.deepEqual(evidenceFromObservation({
    tools: [tool("s", true, "bash"), tool("s", false, "bash")],
    commands: 5,
    files: ["notes/a.txt", "/etc/passwd", "../secret", "api-key.txt", "notes\\week.txt"],
  }), { toolCalls: 1, okToolCalls: 1, commands: 1, filesChanged: ["notes/a.txt"], tools: [tool("s", true, "bash")] });
  const linked = evidenceFromObservation({
    tools: [{ itemId: "s", ok: true, name: "bash", criterionId: "files", stdout: "no" }],
    files: ["notes/a.txt"],
  });
  assert.equal(JSON.stringify(linked).includes("criterionId"), false);
  assert.equal(JSON.stringify(linked).includes("stdout"), false);
  assert.equal(companyTaskTurnAllowed("work"), true);
  assert.equal(companyTaskTurnAllowed("run"), true);
  assert.equal(companyTaskTurnAllowed("search"), true);
  assert.equal(companyTaskTurnAllowed("delete"), false);
  assert.equal(companyTaskTurnAllowed("converse"), false);
  assert.equal(companyTaskTurnAllowed("read"), false);
  assert.equal(bindDesktopRuntimeTask("nod", { taskId: crypto.randomUUID(), action: "delete" }), false);
  assert.equal(bindDesktopRuntimeTask("nod", { taskId: crypto.randomUUID(), action: "spend" }), false);
  assert.equal(bindDesktopRuntimeTask("nod", { taskId: crypto.randomUUID(), action: "send" }), false);
});

test("file paths come from write and edit arguments, not from a command or a reply", () => {
  assert.deepEqual(observedToolFiles("notes_write", { file_path: "notes/week.txt", content: "the model said notes/invented.txt" }), ["notes/week.txt"]);
  assert.deepEqual(observedToolFiles("mcp__files__edit", {
    changes: [{ path: "notes/from-edit.txt" }, { path: "/etc/passwd" }],
  }), ["notes/from-edit.txt", "/etc/passwd"]);
  assert.deepEqual(observedToolFiles("bash", { command: "cat notes/from-the-command.txt", file_path: "notes/not-from-a-shell.txt" }), []);
  assert.deepEqual(observedToolFiles("notes_read", { file_path: "notes/week.txt" }), []);
  assert.deepEqual(observedToolFiles("files_write", { name: "write", arguments: { file_path: "notes/nested.txt" } }), ["notes/nested.txt"]);
  assert.deepEqual(evidenceFromObservation({
    tools: [tool("w", true, "notes_write")],
    files: [
      ...observedToolFiles("notes_write", { file_path: "notes/week.txt" }),
      ...observedToolFiles("notes_write", { file_path: "/etc/passwd" }),
      ...observedToolFiles("mcp__files__edit", { changes: [{ path: "notes/from-edit.txt" }, { path: "../secret" }, { path: "api-key.txt" }] }),
      ...observedToolFiles("bash", { command: "cat notes/from-the-command.txt" }),
    ],
  }), { toolCalls: 1, okToolCalls: 1, commands: 0, filesChanged: ["notes/week.txt", "notes/from-edit.txt"], tools: [tool("w", true, "notes_write")] });
});

test("a nod, converse, or read turn is not written back", async () => {
  for (const action of ["spend", "send", "delete", "pay", "outbound", "publish", "remove", "converse", "read"]) {
    resetDesktopEvidence();
    const threadId = `skip-${action}`;
    assert.equal(bindDesktopRuntimeTask(threadId, { taskId: crypto.randomUUID(), action }), false);
    noteRuntimeEvent(threadId, { type: "turn.started" });
    noteRuntimeEvent(threadId, { type: "item.started", itemType: "tool", itemId: "c1", title: "write" });
    noteRuntimeEvent(threadId, { type: "item.completed", itemType: "tool", itemId: "c1", ok: true });
    noteRuntimeFiles(threadId, ["notes/week.txt"]);
    let called = 0;
    const result = await flushDesktopTurn(threadId, {
      token: "a".repeat(43),
      payOrigin: ORIGIN,
      fetchImpl: async () => {
        called += 1;
        return new Response("{}", { status: 200 });
      },
    });
    assert.equal(result.sent, false);
    assert.equal(result.reason, "nod");
    assert.equal(called, 0);
  }
});

test("the pay process does not invent execution evidence", () => {
  const source = readFileSync(new URL("./pay/server.mjs", import.meta.url), "utf8");
  assert.equal(source.includes("setRuntimeToolHost"), false);
  assert.match(source, /const PAYMENTS_OPEN = false/);
});

test("a refused or unreachable write is not sent again", async () => {
  const observation = { tools: [tool("c1", true, "write")] };

  async function once(status, body, attempts, again) {
    resetDesktopEvidence();
    let n = 0;
    const token = "a".repeat(43);
    const input = {
      token,
      payOrigin: ORIGIN,
      taskId: crypto.randomUUID(),
      action: "work",
      observation,
      fetchImpl: async () => {
        n += 1;
        if (body === "throw") throw new Error("down");
        return new Response(JSON.stringify(body), { status });
      },
    };
    const first = await reportRuntimeEvidence(input);
    assert.equal(n, attempts);
    const second = await reportRuntimeEvidence(again ? { ...input, observation: again } : input);
    assert.equal(n, attempts);
    assert.equal(JSON.stringify(first).includes(token), false);
    assert.equal(JSON.stringify(second).includes(token), false);
    return first;
  }

  const other = { tools: [tool("c2", true, "write")] };
  const denied = await once(401, { message: DESKTOP_ONLY }, 1, other);
  assert.equal(denied.reason, "refuse");
  assert.equal(denied.status, 401);
  const web = await once(403, { message: DESKTOP_ONLY }, 1, other);
  assert.equal(web.status, 403);
  assert.equal(web.message, DESKTOP_ONLY);
  const finished = await once(409, { message: "这一步现在不能做。" }, 1, other);
  assert.equal(finished.status, 409);
  assert.equal(finished.message, "这一步现在不能做。");
  const down = await once(0, "throw", 3);
  assert.equal(down.reason, "network");
  assert.equal(down.message, "网络错误，稍后重试");
  const unavailable = await once(503, {}, 3);
  assert.equal(unavailable.reason, "network");

  resetDesktopEvidence();
  let posts = 0;
  const thinInput = {
    token: "b".repeat(43),
    payOrigin: ORIGIN,
    taskId: crypto.randomUUID(),
    action: "work",
    fetchImpl: async (_url, init) => {
      posts += 1;
      const reported = JSON.parse(init.body);
      const performed = reported.okToolCalls > 1;
      return new Response(JSON.stringify({
        performed,
        message: performed ? "这一步已经完成。" : "执行证据不足，这一步不能完成。",
      }), { status: 200 });
    },
  };
  const thin = await reportRuntimeEvidence({ ...thinInput, observation });
  assert.equal(thin.reason, "thin");
  assert.equal(posts, 1);
  await reportRuntimeEvidence({ ...thinInput, observation });
  assert.equal(posts, 1);
  const richer = await reportRuntimeEvidence({ ...thinInput, observation: { tools: [tool("c1", true, "write"), tool("c2", true, "bash")] } });
  assert.equal(richer.ok, true);
  assert.equal(posts, 2);
});

test("a nod, a web session, and another host are not written", async () => {
  resetDesktopEvidence();
  let n = 0;
  const fetchImpl = async () => {
    n += 1;
    return new Response("{}", { status: 200 });
  };
  const taskId = crypto.randomUUID();
  const observation = { tools: [tool("c1", true, "write")] };
  const nod = await reportRuntimeEvidence({ token: "c".repeat(43), payOrigin: ORIGIN, fetchImpl, taskId, action: "spend", observation });
  assert.equal(nod.sent, false);
  assert.equal(nod.message, "这一步要单独点头。");
  const web = await reportRuntimeEvidence({ token: "ab".repeat(32), payOrigin: ORIGIN, fetchImpl, taskId, action: "work", observation });
  assert.equal(web.sent, false);
  assert.equal(web.message, DESKTOP_ONLY);
  const elsewhere = await reportRuntimeEvidence({ token: "c".repeat(43), payOrigin: "https://evil.example", fetchImpl, taskId, action: "work", observation });
  assert.equal(elsewhere.sent, false);
  assert.equal(n, 0);
  const empty = await reportRuntimeEvidence({ token: "c".repeat(43), payOrigin: ORIGIN, fetchImpl, taskId, action: "work", observation: { okToolCalls: 3, commands: 1 } });
  assert.equal(empty.sent, false);
  assert.equal(empty.reason, "empty");
  assert.equal(n, 0);
});

test("one write is in flight for a task", async () => {
  resetDesktopEvidence();
  let n = 0;
  let release;
  const gate = new Promise((done) => { release = done; });
  const token = "d".repeat(43);
  const input = {
    token,
    payOrigin: ORIGIN,
    fetchImpl: async () => {
      n += 1;
      await gate;
      return new Response(JSON.stringify({ performed: true, message: "这一步已经完成。" }), { status: 200 });
    },
    taskId: crypto.randomUUID(),
    action: "work",
    observation: { tools: [tool("c1", true, "write")] },
  };
  const pending = Promise.all([reportRuntimeEvidence(input), reportRuntimeEvidence(input)]);
  await new Promise((done) => setImmediate(done));
  release();
  const [first, second] = await pending;
  assert.equal(n, 1);
  assert.equal(first.ok || second.ok, true);
  assert.equal(JSON.stringify([first, second]).includes(token), false);
});

test("a paired desktop writes a real observation back, and nothing else completes the task", async () => {
  const root = mkdtempSync(join(tmpdir(), "desktop-evidence-"));
  const clock = { now: Date.now() };
  setRuntimeRoot(root);
  setCoreRuntimePort(coreDispatch);
  setHostedCall(null);
  setRuntimeToolHost(null);
  resetDesktopEvidence();
  loadPayState(join(root, "missing.json"));
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const target = new URL(String(url));
    const headers = init.headers ?? {};
    const body = typeof init.body === "string" && init.body ? JSON.parse(init.body) : {};
    calls.push({ method: init.method, path: target.pathname, authorization: headers.authorization, body });
    const result = await handlePayRequest(init.method || "GET", target.pathname, body, headers.authorization || "", clock.now);
    return new Response(JSON.stringify(result.body ?? {}), { status: result.status, headers: { "content-type": "application/json" } });
  };
  try {
    const owner = signUp("desktop-evidence@b.c", clock);
    const auth = `Bearer ${owner.body.token}`;
    const made = handlePay("POST", "/api/core-agent/goals", {
      title: "整理周报",
      description: "把这周做过的事收成一篇",
      successCriteria: "每件事都能对上",
      tasks: [{ title: "收集材料", brief: "列出事项", doneWhen: "有来源" }],
    }, auth, clock.now);
    const goal = made.body.goal;
    const first = goal.tasks[0];
    const second = handlePay("POST", `/api/core-agent/goals/${goal.id}/tasks`, {
      title: "整理记录", brief: "按清单归类", doneWhen: "每类都有材料",
    }, auth, clock.now).body.task;
    const paired = handlePay("POST", "/api/cloud/desktops", {}, auth, clock.now);
    assert.equal(paired.status, 200);
    const desktopToken = paired.body.token;
    const desktop = `Bearer ${desktopToken}`;
    assert.equal(desktopToken.length, 43);

    async function allow(taskId) {
      clock.now += 1000;
      const granted = await handlePayRequest("POST", "/api/core-agent/grants", {
        capability: "desktop-runtime",
        action: "work",
        resourceScope: `tasks/${taskId}.txt`,
        decisionMode: "ask",
      }, auth, clock.now);
      assert.equal(granted.status, 200);
    }
    async function dispatch(taskId) {
      clock.now += 1000;
      return handlePayRequest("POST", `/api/core-agent/tasks/${taskId}/dispatch`, {
        capabilityId: "desktop-runtime",
        action: "work",
      }, auth, clock.now);
    }
    async function taskOf(taskId) {
      clock.now += 1000;
      const tree = await handlePayRequest("GET", "/api/core-agent", {}, desktop, clock.now);
      for (const row of tree.body.coreAgent.goals) {
        const task = row.tasks.find((item) => item.id === taskId);
        if (task) return task;
      }
      return null;
    }
    async function observe(threadId, token, tools, files) {
      noteRuntimeEvent(threadId, { type: "turn.started" });
      for (const row of tools) {
        noteRuntimeEvent(threadId, { type: "item.started", itemType: "tool", itemId: row.itemId, title: row.name });
        noteRuntimeEvent(threadId, { type: "item.completed", itemType: "tool", itemId: row.itemId, ok: row.ok });
      }
      if (files) noteRuntimeFiles(threadId, files);
      return flushDesktopTurn(threadId, { token, payOrigin: ORIGIN, fetchImpl });
    }

    await allow(first.id);
    await allow(second.id);
    const waited = await dispatch(first.id);
    assert.equal(waited.status, 200);
    assert.equal(waited.body.performed, false);
    assert.equal(waited.body.task.status, "verifying");
    assert.equal(waited.body.execution.evidence, null);
    assert.equal(waited.body.message, AWAIT);
    const live = coreDispatch.readAssignment(
      join(root, owner.body.user.id, "runtime.db"),
      owner.body.user.id,
      waited.body.execution.runtimeAssignmentId,
      "local",
    );
    assert.equal(live.evidence, null);
    const other = await dispatch(second.id);
    assert.equal(other.body.task.status, "verifying");
    assert.equal(other.body.execution.evidence, null);

    const quiet = await observe("quiet", desktopToken, [tool("miss", false, "write")]);
    assert.equal(quiet.sent, false);
    assert.equal(quiet.reason, "empty");
    assert.equal(calls.length, 0);
    assert.equal((await taskOf(first.id)).status, "verifying");

    const invented = await reportRuntimeEvidence({
      token: desktopToken,
      payOrigin: ORIGIN,
      fetchImpl,
      taskId: first.id,
      action: "work",
      observation: { okToolCalls: 4, commands: 2, filesChanged: ["notes/fake.txt"] },
    });
    assert.equal(invented.sent, false);
    assert.equal(calls.length, 0);
    assert.equal((await taskOf(first.id)).status, "verifying");

    const fromWeb = await observe("web", owner.body.token, [tool("c1", true, "write")], ["notes/week.txt"]);
    assert.equal(fromWeb.sent, false);
    assert.equal(fromWeb.message, DESKTOP_ONLY);
    assert.equal(calls.length, 0);
    const directWeb = await handlePayRequest("POST", `/api/core-agent/tasks/${first.id}/evidence`, {
      toolCalls: 1, okToolCalls: 1, commands: 0, filesChanged: ["notes/week.txt"],
    }, auth, clock.now);
    assert.equal(directWeb.status, 403);
    assert.equal(directWeb.body.message, DESKTOP_ONLY);
    assert.equal((await taskOf(first.id)).status, "verifying");
    assert.equal((await taskOf(second.id)).status, "verifying");

    const ambiguous = await observe("both", desktopToken, [tool("c1", true, "write")], ["notes/week.txt", "/etc/passwd", "../secret", "api-key.txt"]);
    assert.equal(ambiguous.sent, false);
    assert.equal(calls.filter((call) => call.path.endsWith("/evidence")).length, 0);
    assert.equal(calls.filter((call) => call.path === "/api/core-agent").length, 1);
    assert.equal(calls[0].authorization, desktop);
    assert.equal((await taskOf(first.id)).status, "verifying");
    assert.equal((await taskOf(second.id)).status, "verifying");

    clock.now += 1000;
    const cancelled = await handlePayRequest("POST", `/api/core-agent/tasks/${second.id}/cancel`, {}, auth, clock.now);
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.task.status, "cancelled");
    calls.length = 0;
    const wrote = await observe("one", desktopToken, [tool("c1", true, "write")], ["notes/week.txt", "/etc/passwd", "../secret", "api-key.txt"]);
    assert.equal(wrote.ok, true);
    assert.equal(wrote.sent, true);
    const posted = calls.filter((call) => call.path.endsWith("/evidence"));
    assert.equal(posted.length, 1);
    assert.equal(posted[0].method, "POST");
    assert.equal(posted[0].authorization, desktop);
    assert.equal(posted[0].path, `/api/core-agent/tasks/${first.id}/evidence`);
    assert.deepEqual(posted[0].body, {
      toolCalls: 1, okToolCalls: 1, commands: 0, filesChanged: ["notes/week.txt"],
      tools: [tool("c1", true, "write")],
    });
    assert.equal(JSON.stringify(posted[0].body).includes("/etc"), false);
    assert.equal(JSON.stringify(posted[0].body).includes("api-key"), false);
    assert.equal(JSON.stringify(posted[0].body).includes(desktopToken), false);
    assert.equal(JSON.stringify(posted[0].body).includes("criterionId"), false);
    assert.equal(posted[0].body.filesChanged.includes("write"), false);
    assert.equal((await taskOf(first.id)).status, "completed");

    calls.length = 0;
    const again = await reportRuntimeEvidence({
      token: desktopToken,
      payOrigin: ORIGIN,
      fetchImpl,
      taskId: first.id,
      action: "work",
      observation: { tools: [tool("c9", true, "write")], files: ["notes/other.txt"] },
    });
    assert.equal(again.sent, false);
    assert.equal(again.reason, "done");
    assert.equal(calls.length, 0);
    const late = await handlePayRequest("POST", `/api/core-agent/tasks/${first.id}/evidence`, {
      toolCalls: 1, okToolCalls: 1, commands: 0,
    }, desktop, clock.now);
    assert.equal(late.status, 409);
    assert.equal(late.body.message, "这一步现在不能做。");
    assert.equal((await taskOf(first.id)).status, "completed");

    const third = handlePay("POST", `/api/core-agent/goals/${goal.id}/tasks`, {
      title: "补一份", brief: "再做一次", doneWhen: "有记录",
    }, auth, clock.now).body.task;
    await allow(third.id);
    const heldOpen = await dispatch(third.id);
    assert.equal(heldOpen.body.task.status, "verifying");
    assert.equal(heldOpen.body.execution.evidence, null);
    calls.length = 0;
    const still = await observe("files-quiet", desktopToken, []);
    assert.equal(still.sent, false);
    assert.equal(calls.length, 0);
    assert.equal((await taskOf(third.id)).status, "verifying");
    const files = await observe("files", desktopToken, [], ["notes/a.txt", "/tmp/secret.txt", "password.txt"]);
    assert.equal(files.ok, true);
    const filePost = calls.find((call) => call.path.endsWith("/evidence"));
    assert.deepEqual(filePost.body, { toolCalls: 0, okToolCalls: 0, commands: 0, filesChanged: ["notes/a.txt"] });
    assert.equal((await taskOf(third.id)).status, "completed");

    assert.equal(credit(owner.body.user.id, 1, clock.now), true);
    const spend = handlePay("POST", `/api/core-agent/goals/${goal.id}/tasks`, {
      title: "花一点", brief: "只扣一次", doneWhen: "额度少了一点",
    }, auth, clock.now).body.task;
    clock.now += 1000;
    const approval = await handlePayRequest("POST", `/api/core-agent/tasks/${spend.id}/dispatch`, {
      capabilityId: "company-hosted-chat",
      action: "spend",
      approvalMode: "full",
      confirm: true,
    }, auth, clock.now);
    assert.equal(approval.body.performed, false);
    assert.equal(approval.body.task.status, "waiting_approval");
    calls.length = 0;
    const skipped = await reportRuntimeEvidence({
      token: desktopToken,
      payOrigin: ORIGIN,
      fetchImpl,
      taskId: spend.id,
      action: "spend",
      observation: { tools: [tool("pay", true, "write")], files: ["notes/paid.txt"] },
    });
    assert.equal(skipped.sent, false);
    assert.equal(skipped.message, "这一步要单独点头。");
    assert.equal(calls.length, 0);
    const untouched = await observe("spend", desktopToken, [tool("pay", true, "write")], ["notes/paid.txt"]);
    assert.equal(untouched.sent, false);
    assert.equal(calls.filter((call) => call.path.endsWith("/evidence")).length, 0);
    const forged = await handlePayRequest("POST", `/api/core-agent/tasks/${spend.id}/evidence`, {
      toolCalls: 1, okToolCalls: 4, commands: 1, filesChanged: ["notes/paid.txt"],
    }, desktop, clock.now);
    assert.equal(forged.status, 409);
    assert.equal((await taskOf(spend.id)).status, "waiting_approval");
  } finally {
    setHostedCall(null);
    setRuntimeToolHost(null);
    resetDesktopEvidence();
    coreDispatch.closeDispatchRuntimes();
  }
});

test("boundDesktopTask keeps assignmentId and botId, and flushDesktopTurn reads trusted files within workspaceRoot", async () => {
  const root = mkdtempSync(join(tmpdir(), "desktop-readback-"));
  const outside = mkdtempSync(join(tmpdir(), "desktop-outside-"));
  try {
    mkdirSync(join(root, "notes"), { recursive: true });
    writeFileSync(join(root, "notes", "ok.txt"), "hello world", "utf8");
    writeFileSync(join(root, "notes", "secret.txt"), "hello token=secret123", "utf8");
    writeFileSync(join(root, "notes", "huge.txt"), "x".repeat(8100), "utf8");
    writeFileSync(join(root, "notes", "empty.txt"), "", "utf8");
    writeFileSync(join(root, ".env"), "API_KEY=do-not-send", "utf8");
    writeFileSync(join(root, ".npmrc"), "//registry.npmjs.org/:_authToken=xyz", "utf8");
    writeFileSync(join(outside, "leak.txt"), "outside-secret", "utf8");
    symlinkSync(join(outside, "leak.txt"), join(root, "notes", "escape.txt"));
    symlinkSync(outside, join(root, "linked-dir"));

    resetDesktopEvidence();
    const taskId = crypto.randomUUID();
    const assignmentId = crypto.randomUUID();
    const threadId = `bot-ada-task-${taskId}`;
    assert.equal(bindDesktopRuntimeTask(threadId, {
      taskId,
      action: "work",
      assignmentId,
      botId: "ada",
      workspaceRoot: root,
    }), true);
    assert.deepEqual(boundDesktopTask(threadId), {
      taskId,
      action: "work",
      assignmentId,
      botId: "ada",
    });

    noteRuntimeEvent(threadId, { type: "turn.started" });
    noteRuntimeEvent(threadId, { type: "item.started", itemType: "tool", itemId: "w1", title: "notes_write" });
    noteRuntimeEvent(threadId, { type: "item.completed", itemType: "tool", itemId: "w1", ok: true });
    noteRuntimeFiles(threadId, [
      "notes/ok.txt",
      "notes/secret.txt",
      "notes/huge.txt",
      "notes/empty.txt",
      "notes/missing.txt",
      "notes/escape.txt",
      "linked-dir/leak.txt",
      ".env",
      ".npmrc",
      "../outside/leak.txt",
    ]);

    const posted = [];
    const result = await flushDesktopTurn(threadId, {
      token: "a".repeat(43),
      payOrigin: ORIGIN,
      fetchImpl: async (url, init = {}) => {
        const target = new URL(String(url));
        const body = typeof init.body === "string" && init.body ? JSON.parse(init.body) : {};
        if (target.pathname === "/api/core-agent") {
          return new Response(JSON.stringify({
            coreAgent: { goals: [{ tasks: [{ id: taskId, status: "verifying", execution: { next: { kind: "await_evidence" } } }] }] },
          }), { status: 200 });
        }
        posted.push({ path: target.pathname, body });
        return new Response(JSON.stringify({ ok: true, performed: true }), { status: 200 });
      },
    });
    assert.equal(result.ok, true);
    assert.equal(posted.length, 1);
    const body = posted[0].body;
    assert.equal(body.assignmentId, assignmentId);
    assert.equal(body.botId, "ada");
    assert.equal(body.threadId, threadId);
    assert.deepEqual(body.filesChanged, [
      "notes/ok.txt",
      "notes/huge.txt",
      "notes/empty.txt",
      "notes/missing.txt",
      "notes/escape.txt",
      "linked-dir/leak.txt",
      ".env",
      ".npmrc",
    ]);
    assert.deepEqual(body.fileContents, [
      { path: "notes/ok.txt", text: "hello world" },
      { path: "notes/empty.txt", text: "" },
    ]);
  } finally {
    resetDesktopEvidence();
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("reportEvidence rejects cross-assignment, cross-bot, cross-thread, and duplicate reports", async () => {
  const root = mkdtempSync(join(tmpdir(), "desktop-cross-"));
  try {
    setRuntimeRoot(root);
    setCoreRuntimePort(coreDispatch);
    setHostedCall(null);
    setRuntimeToolHost(null);
    resetDesktopEvidence();
    loadPayState(join(root, "missing.json"));
    const clock = { now: Date.now() };
    const owner = signUp("cross-check@b.c", clock);
    const auth = `Bearer ${owner.body.token}`;
    const paired = handlePay("POST", "/api/cloud/desktops", {}, auth, clock.now);
    const desktop = `Bearer ${paired.body.token}`;
    await handlePayRequest("POST", "/api/core-agent/inventory", { bots: [{ id: "ada" }] }, desktop, clock.now);

    const made = handlePay("POST", "/api/core-agent/goals", {
      title: "交叉校验",
      description: "测试跨任务与重复回传",
      successCriteria: "严格绑定",
      tasks: [{
        title: "任务一",
        brief: "写文件",
        doneWhen: "有内容",
        criteria: {
          schemaVersion: 1,
          criteria: [{ id: "c1", type: "file_output", description: "ok", required: true, config: { path: "notes/a.txt", contains: "ok" } }],
        },
      }],
    }, auth, clock.now);
    const task = made.body.goal.tasks[0];
    await handlePayRequest("POST", "/api/core-agent/grants", {
      capability: "bot:ada", action: "work", resourceScope: `tasks/${task.id}.txt`, decisionMode: "full",
    }, auth, clock.now);
    const dispatched = await handlePayRequest("POST", `/api/core-agent/tasks/${task.id}/dispatch`, {
      capabilityId: "bot:ada", action: "work",
    }, auth, clock.now);
    const assignmentId = dispatched.body.task.runtimeAssignmentId;
    await handlePayRequest("POST", `/api/core-agent/tasks/${task.id}/desktop-turn`, {
      event: "opened", assignmentId,
    }, desktop, clock.now);

    const wrongAssignment = await handlePayRequest("POST", `/api/core-agent/tasks/${task.id}/evidence`, {
      assignmentId: crypto.randomUUID(),
      botId: "ada",
      threadId: `bot-ada-task-${task.id}`,
      toolCalls: 1, okToolCalls: 1, commands: 0,
      filesChanged: ["notes/a.txt"],
      fileContents: [{ path: "notes/a.txt", text: "ok" }],
    }, desktop, clock.now);
    assert.equal(wrongAssignment.status, 409);

    const wrongBot = await handlePayRequest("POST", `/api/core-agent/tasks/${task.id}/evidence`, {
      assignmentId,
      botId: "bo",
      threadId: `bot-ada-task-${task.id}`,
      toolCalls: 1, okToolCalls: 1, commands: 0,
      filesChanged: ["notes/a.txt"],
      fileContents: [{ path: "notes/a.txt", text: "ok" }],
    }, desktop, clock.now);
    assert.equal(wrongBot.status, 409);

    const wrongThread = await handlePayRequest("POST", `/api/core-agent/tasks/${task.id}/evidence`, {
      assignmentId,
      botId: "ada",
      threadId: `bot-ada-task-${crypto.randomUUID()}`,
      toolCalls: 1, okToolCalls: 1, commands: 0,
      filesChanged: ["notes/a.txt"],
      fileContents: [{ path: "notes/a.txt", text: "ok" }],
    }, desktop, clock.now);
    assert.equal(wrongThread.status, 409);

    const ok = await handlePayRequest("POST", `/api/core-agent/tasks/${task.id}/evidence`, {
      assignmentId,
      botId: "ada",
      threadId: `bot-ada-task-${task.id}`,
      toolCalls: 1, okToolCalls: 1, commands: 0,
      filesChanged: ["notes/a.txt"],
      fileContents: [{ path: "notes/a.txt", text: "ok" }],
    }, desktop, clock.now);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.performed, true);
    assert.equal(ok.body.task.execution.verified, true);
    assert.equal(ok.body.task.acceptance.outcome, "completed");

    const duplicate = await handlePayRequest("POST", `/api/core-agent/tasks/${task.id}/evidence`, {
      assignmentId,
      botId: "ada",
      threadId: `bot-ada-task-${task.id}`,
      toolCalls: 1, okToolCalls: 1, commands: 0,
      filesChanged: ["notes/a.txt"],
      fileContents: [{ path: "notes/a.txt", text: "ok" }],
    }, desktop, clock.now);
    assert.equal(duplicate.status, 409);
  } finally {
    setHostedCall(null);
    setRuntimeToolHost(null);
    resetDesktopEvidence();
    coreDispatch.closeDispatchRuntimes();
    rmSync(root, { recursive: true, force: true });
  }
});
