import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { deliverAccountNotices, listNotices, recordSubjectOutcome } from "./notice.mjs";
import { setCoreRuntimePort, setRuntimeRoot } from "./orchestration.mjs";
import { newKeyPair } from "./pass.mjs";
import { credit, handlePay, handlePayRequest, loadPayState, savePayState } from "./pay/server.mjs";

const shenzhen = newKeyPair();
const us = newKeyPair();
process.env.LINGQITU_PASS_SIGNING_KEY = shenzhen.privateKey;
process.env.LINGQITU_USAGE_VERIFY_KEY = us.publicKey;

const MAIL = { mail: true };
let clock = Date.now();

function mailedCode(email, purpose) {
  clock += 2 * 60 * 60 * 1000;
  const asked = handlePay("POST", "/api/auth/email-code", { email, purpose }, "", clock, MAIL);
  assert.equal(asked.status, 200);
  return asked.mail?.text.match(/验证码：(\d{6})/)?.[1];
}

function signUp(email) {
  const code = mailedCode(email, "register");
  return handlePay("POST", "/api/auth/register", { email, password: "long-enough", code, agreed: true }, "", clock);
}

function fakeSmtp() {
  const messages = [];
  const state = { refuse: "" };
  const server = createServer((socket) => {
    let buffer = "";
    let data = false;
    const lines = [];
    socket.write("220 fake ESMTP\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (let end = buffer.indexOf("\r\n"); end >= 0; end = buffer.indexOf("\r\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data) {
          if (line === ".") {
            data = false;
            messages.push(lines.slice());
            lines.length = 0;
            socket.write("250 queued\r\n");
          } else lines.push(line);
          continue;
        }
        const verb = line.split(" ")[0];
        if (state.refuse && verb === state.refuse) socket.write("535 no\r\n");
        else if (verb === "EHLO") socket.write("250-fake\r\n250 AUTH PLAIN LOGIN\r\n");
        else if (verb === "AUTH") socket.write("235 ok\r\n");
        else if (verb === "DATA") {
          data = true;
          socket.write("354 go\r\n");
        } else if (verb === "QUIT") socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({
      server,
      port: server.address().port,
      messages,
      refuse(value) { state.refuse = value; },
    }));
  });
}

function mailer(port) {
  return {
    settings: { host: "127.0.0.1", port, secure: false, user: "noreply@mail.vgyryo.com", pass: "p@ss" },
    from: "noreply@mail.vgyryo.com",
  };
}

function decodeMessage(lines) {
  const encoded = (line) => Buffer.from(line.match(/=\?UTF-8\?B\?(.*)\?=/i)[1], "base64").toString("utf8");
  const from = lines.find((line) => line.startsWith("From: "));
  const subject = encoded(lines.find((line) => line.startsWith("Subject: ")).slice(9));
  const text = Buffer.from(lines.slice(lines.indexOf("") + 1).join(""), "base64").toString("utf8");
  return { from, subject, text };
}

function noticesOf(auth, delivery) {
  return handlePayRequest("GET", "/api/core-agent/notices", {}, auth, clock, delivery ? { mailer: delivery } : {});
}

test("a notice is delivered only when sendMail accepts it, and the text leaves secrets out", async () => {
  const userId = crypto.randomUUID();
  const otherId = crypto.randomUUID();
  const goalId = crypto.randomUUID();
  const taskId = crypto.randomUUID();
  const token = "d".repeat(43);
  const tables = {
    goals: new Map([[goalId, { id: goalId, ownerUserId: userId, title: "整理周报" }]]),
    coreTasks: new Map([[taskId, { id: taskId, ownerUserId: userId, title: "收集材料", status: "ready" }]]),
    coreMemories: new Map([
      ["mem-1", { id: "mem-1", ownerUserId: userId, content: "api_key=abcdEFGH1234" }],
      ["mem-2", { id: "mem-2", ownerUserId: userId, content: "sk-liveSecretKey123456" }],
    ]),
    coreAudit: new Map(),
  };
  const user = { id: userId, email: "owner@example.com" };
  assert.equal(recordSubjectOutcome(tables, userId, "goal", goalId, "paused", 1), null);
  assert.equal(recordSubjectOutcome(tables, userId, "goal", goalId, "failed", 1), null);
  assert.equal(recordSubjectOutcome(tables, userId, "task", taskId, "paused", 1), null);
  const failed = recordSubjectOutcome(tables, userId, "task", taskId, "failed", 2);
  assert.deepEqual(failed.notify, { channel: "email", delivered: false, kind: "failed" });
  tables.coreTasks.get(taskId).status = "failed";
  const calls = [];
  await deliverAccountNotices(tables, user, null, () => { calls.push("sent"); });
  await deliverAccountNotices(tables, user, mailer(1), async () => { throw new Error("SMTP AUTH refused with 535"); });
  assert.equal(failed.notify.delivered, false);
  assert.equal(tables.coreTasks.get(taskId).status, "failed");
  assert.deepEqual(calls, []);

  const held = recordSubjectOutcome(tables, userId, "task", taskId, "waiting_approval", 3);
  assert.equal(held.notify.kind, "needs_approval");
  const done = recordSubjectOutcome(tables, userId, "goal", goalId, "completed", 4);
  assert.equal(done.notify.kind, "completed");
  tables.coreTasks.get(taskId).title = `api_key=abcdEFGH1234 op-5-5 ${token}`;
  const smtp = await fakeSmtp();
  try {
    await deliverAccountNotices(tables, user, mailer(smtp.port));
    assert.equal(failed.notify.delivered, true);
    assert.equal(held.notify.delivered, true);
    assert.equal(done.notify.delivered, true);
    assert.equal(tables.coreTasks.get(taskId).status, "failed");
    const sent = smtp.messages.map(decodeMessage);
    assert.equal(sent.length, 3);
    const blob = sent.map((row) => `${row.subject}\n${row.text}`).join("\n");
    assert.match(blob, /你的目标「整理周报」已经完成/);
    assert.match(blob, /你有一项任务没有完成/);
    assert.match(blob, /你有一项任务正在等待审批/);
    assert.equal(blob.includes("api_key=abcdEFGH1234"), false);
    assert.equal(blob.includes("sk-liveSecretKey123456"), false);
    assert.equal(blob.includes("op-5-5"), false);
    assert.equal(blob.includes(token), false);
    assert.equal(blob.includes("p@ss"), false);
    for (const row of sent) {
      const name = Buffer.from(row.from.match(/=\?UTF-8\?B\?(.*)\?=/)[1], "base64").toString("utf8");
      assert.equal(name, "灵启途");
      assert.match(row.from, /<noreply@mail\.vgyryo\.com>/);
    }
    const before = smtp.messages.length;
    await deliverAccountNotices(tables, user, mailer(smtp.port));
    assert.equal(smtp.messages.length, before);
  } finally {
    smtp.server.close();
  }

  recordSubjectOutcome(tables, otherId, "goal", goalId, "completed", 5);
  const mine = listNotices(tables, userId);
  assert.equal(mine.every((row) => row.channel === "email" && row.delivered === true), true);
  assert.equal(JSON.stringify(mine).includes("api_key=abcdEFGH1234"), false);
  assert.equal(JSON.stringify(mine).includes(token), false);
  assert.equal(listNotices(tables, otherId).some((row) => mine.some((item) => item.id === row.id)), false);
  const hidden = [...tables.coreAudit.values()][0];
  hidden.retainUntil = new Date(0).toISOString();
  assert.equal(listNotices(tables, userId).some((row) => row.id === hidden.id), false);
});

test("goal and task outcomes mail the account, and a model reply does not complete anything", async () => {
  const source = readFileSync(new URL("./pay/server.mjs", import.meta.url), "utf8");
  assert.match(source, /const PAYMENTS_OPEN = false;/);
  const smtp = await fakeSmtp();
  const delivery = mailer(smtp.port);
  const root = mkdtempSync(join(tmpdir(), "notice-runtime-"));
  setRuntimeRoot(root);
  const owner = signUp(`notice-${crypto.randomUUID()}@b.c`);
  const auth = `Bearer ${owner.body.token}`;
  try {
    const made = handlePay("POST", "/api/core-agent/goals", {
      title: "整理周报",
      description: "把这周做过的事收成一篇",
      successCriteria: "每件事都能对上",
      tasks: [{ title: "收集材料", brief: "列出事项", doneWhen: "有来源" }],
    }, auth, clock);
    const goalId = made.body.goal.id;
    const taskId = made.body.goal.tasks[0].id;
    const spoken = await handlePayRequest("POST", `/api/core-agent/goals/${goalId}`, {
      action: "complete",
      assistantText: "目标已经全部做完",
      choices: [{ message: { role: "assistant", content: "目标已经全部做完" } }],
    }, auth, clock);
    assert.equal(spoken.status, 400);
    assert.equal(spoken.body.notify, undefined);
    const taskSpoken = await handlePayRequest("POST", `/api/core-agent/tasks/${taskId}`, {
      action: "complete",
      assistantText: "已经完成了",
      model: "op-5-5",
    }, auth, clock);
    assert.equal(taskSpoken.status, 400);
    const dispatchSpoken = await handlePayRequest("POST", `/api/core-agent/tasks/${taskId}/dispatch`, {
      capabilityId: "desktop-runtime",
      action: "read",
      choices: [{ message: { role: "assistant", content: "已经完成了" } }],
      model: "op-5-5",
    }, auth, clock);
    assert.equal(dispatchSpoken.status, 400);
    assert.equal(dispatchSpoken.body.notify, undefined);
    assert.equal((await noticesOf(auth)).body.notices.length, 0);
    assert.equal(handlePay("GET", `/api/core-agent/goals/${goalId}`, {}, auth, clock).body.goal.status, "active");
    assert.equal(handlePay("GET", `/api/core-agent/goals/${goalId}`, {}, auth, clock).body.goal.tasks[0].status, "ready");

    const quiet = await handlePayRequest("POST", `/api/core-agent/tasks/${taskId}`, { action: "complete" }, auth, clock);
    assert.equal(quiet.body.task.status, "completed");
    assert.equal(quiet.body.notify.delivered, false);
    assert.equal(quiet.body.notify.channel, "email");
    assert.equal(quiet.body.notify.kind, "completed");
    const pending = await noticesOf(auth);
    assert.equal(pending.body.notices.length, 1);
    assert.equal(pending.body.notices[0].delivered, false);
    assert.equal(pending.body.notices[0].title, "收集材料");
    const pendingId = pending.body.notices[0].id;

    const paired = handlePay("POST", "/api/cloud/desktops", {}, auth, clock);
    const desktopToken = paired.body.token;
    const desktop = `Bearer ${desktopToken}`;
    const dirtyTitle = `api_key=abcdEFGH1234 op-5-5 ${desktopToken}`;
    assert.ok([...dirtyTitle].length <= 80);
    const dirty = handlePay("POST", `/api/core-agent/goals/${goalId}/tasks`, {
      title: dirtyTitle,
      brief: "说明里有 sk-liveSecretKey123456",
      doneWhen: "完成条件 sk-liveSecretKey123456",
    }, auth, clock);
    const file = join(mkdtempSync(join(tmpdir(), "notice-state-")), "state.json");
    savePayState(file);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(saved.coreTasks.some((row) => String(row[1].title).includes(desktopToken)), true);
    assert.equal(JSON.stringify(saved.coreAudit).includes(desktopToken), false);
    saved.coreMemories.push(["mem-key", {
      id: "mem-key", ownerUserId: owner.body.user.id, content: "api_key=abcdEFGH1234", scope: "user", status: "active",
    }]);
    saved.coreMemories.push(["mem-sk", {
      id: "mem-sk", ownerUserId: owner.body.user.id, content: "sk-liveSecretKey123456", scope: "user", status: "active",
    }]);
    writeFileSync(file, JSON.stringify(saved));
    loadPayState(file);

    const dirtied = await handlePayRequest("POST", `/api/core-agent/tasks/${dirty.body.task.id}`, { action: "complete" }, auth, clock, { mailer: delivery });
    assert.equal(dirtied.body.task.status, "completed");
    assert.equal(dirtied.body.notify.delivered, true);
    assert.equal(dirtied.body.notify.kind, "completed");

    const failing = handlePay("POST", `/api/core-agent/goals/${goalId}/tasks`, {
      title: "会失败", brief: "这一步会停住", doneWhen: "不该标成完成",
    }, auth, clock);
    setCoreRuntimePort({
      tightenHandoff() { return { level: "ask", source: "tightened" }; },
      async dispatchAssignment() { throw new Error("stopped"); },
      readAssignment() { return null; },
      cancelAssignment() { return { status: "cancelled" }; },
    });
    smtp.refuse("AUTH");
    const granted = await handlePayRequest("POST", "/api/core-agent/grants", {
      capability: "desktop-runtime",
      action: "work",
      resourceScope: `tasks/${failing.body.task.id}.txt`,
      decisionMode: "ask",
    }, auth, clock);
    assert.equal(granted.status, 200);
    const stopped = await handlePayRequest("POST", `/api/core-agent/tasks/${failing.body.task.id}/dispatch`, {
      capabilityId: "desktop-runtime",
      action: "work",
      model: "op-5-5",
    }, auth, clock, { mailer: delivery });
    smtp.refuse("");
    setCoreRuntimePort(null);
    assert.equal(stopped.status, 502);
    assert.equal(stopped.body.task, undefined);
    assert.equal(stopped.body.notify.delivered, false);
    assert.equal(stopped.body.notify.kind, "failed");
    assert.equal(handlePay("GET", `/api/core-agent/goals/${goalId}`, {}, auth, clock).body.goal.tasks.find((row) => row.id === failing.body.task.id).status, "failed");

    assert.equal(credit(owner.body.user.id, 1, clock), true);
    const opened = handlePay("POST", "/api/cloud/local-computer", { confirm: true }, auth, clock);
    assert.equal(opened.body.enabled, true);
    const waiting = handlePay("POST", `/api/core-agent/goals/${goalId}/tasks`, {
      title: "要审批", brief: "先别删", doneWhen: "还没点头",
    }, auth, clock);
    const held = await handlePayRequest("POST", `/api/core-agent/tasks/${waiting.body.task.id}/dispatch`, {
      capabilityId: "local-computer",
      action: "delete",
      confirm: false,
      full: true,
      model: "op-5-5",
    }, auth, clock, { mailer: delivery });
    assert.equal(held.body.task.status, "waiting_approval");
    assert.equal(held.body.performed, false);
    assert.equal(held.body.notify.kind, "needs_approval");
    assert.equal(held.body.notify.delivered, true);

    const finished = await handlePayRequest("POST", `/api/core-agent/goals/${goalId}`, { action: "complete" }, auth, clock, { mailer: delivery });
    assert.equal(finished.body.goal.status, "completed");
    assert.equal(finished.body.notify.delivered, true);
    assert.equal(finished.body.notify.kind, "completed");
    const again = await handlePayRequest("POST", `/api/core-agent/goals/${goalId}`, { action: "complete" }, auth, clock, { mailer: delivery });
    assert.equal(again.status, 409);
    assert.equal(again.body.notify, undefined);

    const mailed = await noticesOf(auth, delivery);
    assert.equal(mailed.status, 200);
    const collected = mailed.body.notices.find((row) => row.id === pendingId);
    assert.equal(collected.delivered, true);
    assert.equal(collected.title, "收集材料");
    const failedNotice = mailed.body.notices.find((row) => row.kind === "failed");
    assert.equal(failedNotice.delivered, true);
    assert.equal(failedNotice.title, "会失败");
    assert.equal(handlePay("GET", `/api/core-agent/goals/${goalId}`, {}, auth, clock).body.goal.tasks.find((row) => row.id === failing.body.task.id).status, "failed");
    const seen = smtp.messages.map(decodeMessage);
    const blob = seen.map((row) => `${row.subject}\n${row.from}\n${row.text}`).join("\n");
    assert.match(blob, /你的任务「收集材料」已经完成/);
    assert.match(blob, /你的任务「会失败」没有完成/);
    assert.match(blob, /你的任务「要审批」正在等待审批/);
    assert.match(blob, /你的目标「整理周报」已经完成/);
    assert.match(blob, /你有一项任务已经完成/);
    assert.equal(blob.includes("api_key=abcdEFGH1234"), false);
    assert.equal(blob.includes("sk-liveSecretKey123456"), false);
    assert.equal(blob.includes("op-5-5"), false);
    assert.equal(blob.includes("OP-5.5"), false);
    assert.equal(blob.includes(desktopToken), false);
    assert.equal(blob.includes("p@ss"), false);
    assert.equal(blob.includes("目标已经全部做完"), false);
    assert.equal(seen.every((row) => row.subject.startsWith("灵启途：")), true);
    for (const row of seen) {
      const name = Buffer.from(row.from.match(/=\?UTF-8\?B\?(.*)\?=/)[1], "base64").toString("utf8");
      assert.equal(name, "灵启途");
      assert.match(row.from, /<noreply@mail\.vgyryo\.com>/);
    }
    const sentOnce = smtp.messages.length;
    assert.equal((await noticesOf(auth, delivery)).body.notices.every((row) => row.delivered === true), true);
    assert.equal(smtp.messages.length, sentOnce);
    assert.equal(JSON.stringify(mailed.body).includes(desktopToken), false);
    assert.equal(JSON.stringify(mailed.body).includes("op-5-5"), false);

    const other = signUp(`notice-other-${crypto.randomUUID()}@b.c`);
    const otherAuth = `Bearer ${other.body.token}`;
    const hidden = await noticesOf(otherAuth);
    assert.equal(hidden.body.notices.length, 0);
    assert.equal(JSON.stringify(hidden.body).includes("收集材料"), false);
    assert.equal(JSON.stringify(hidden.body).includes(pendingId), false);
    assert.equal((await noticesOf("")).status, 401);
    const fromDesktop = await noticesOf(desktop);
    assert.equal(fromDesktop.body.notices.some((row) => row.id === pendingId), true);
    const removed = await handlePayRequest("POST", "/api/account/delete", { confirm: true }, desktop, clock);
    assert.equal(removed.status, 401);
    assert.equal(handlePay("GET", "/api/auth/me", {}, auth, clock).status, 200);
    assert.equal((await noticesOf(auth)).body.notices.some((row) => row.id === pendingId), true);
  } finally {
    setCoreRuntimePort(null);
    smtp.server.close();
  }
});
