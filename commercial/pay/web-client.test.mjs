import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { COMPANY_CATALOG, companyCatalogId, companyCatalogLabel } from "../company-catalog.mjs";
import { keySettings } from "../keys.mjs";
import { payConfigProblems, startPayServer } from "./server.mjs";
import { loopbackCorsHeaders, readWebClient } from "./web-client.mjs";
import { COMPANY_CATALOG as browserCatalog, companyCatalogId as browserId, companyCatalogLabel as browserLabel } from "../../site/public/app/catalog.js";

test("the pay process serves only the web client files and CORS only for loopback", () => {
  const page = readWebClient("/app/");
  assert.equal(page.type, "text/html; charset=utf-8");
  assert.match(page.body.toString("utf8"), /id="computer" hidden/);
  assert.match(page.body.toString("utf8"), /id="chat" hidden/);
  assert.match(page.body.toString("utf8"), /id="video" hidden/);
  assert.match(page.body.toString("utf8"), /from "\.\/client\.js"/);
  assert.equal(readWebClient("/app/index.html").type, "text/html; charset=utf-8");
  assert.match(readWebClient("/app/client.js").body.toString("utf8"), /chatUrl\(payOrigin\)/);
  assert.match(readWebClient("/app/goals.js").body.toString("utf8"), /\/api\/core-agent/);
  assert.match(page.body.toString("utf8"), /id="goals"/);
  assert.match(page.body.toString("utf8"), /确认创建/);
  assert.match(page.body.toString("utf8"), /from "\.\/goals\.js"/);
  assert.match(page.body.toString("utf8"), /from "\.\/dispatch\.js"/);
  assert.match(page.body.toString("utf8"), /id="memories"/);
  assert.match(page.body.toString("utf8"), /from "\.\/memory\.js"/);
  assert.match(page.body.toString("utf8"), /id="activity" hidden/);
  assert.match(page.body.toString("utf8"), /执行与审批记录/);
  assert.match(page.body.toString("utf8"), /from "\.\/activity\.js"/);
  assert.equal(readWebClient("/app/activity.js").type, "text/javascript; charset=utf-8");
  assert.equal(readWebClient("/app/activity.js").body.toString("utf8").includes("innerHTML"), false);
  assert.equal(readWebClient("/app/memory.js").type, "text/javascript; charset=utf-8");
  assert.equal(readWebClient("/app/memory.js").body.toString("utf8").includes("innerHTML"), false);
  assert.equal(page.body.toString("utf8").includes("innerHTML"), false);
  assert.match(readWebClient("/app/dispatch.js").body.toString("utf8"), /taskStatusLabel/);
  assert.match(readWebClient("/app/catalog.js").body.toString("utf8"), /OP-5\.5/);
  assert.deepEqual(browserCatalog, COMPANY_CATALOG);
  assert.deepEqual(COMPANY_CATALOG.map((row) => [row.id, companyCatalogLabel(row.id), browserLabel(row.id)]), [
    ["op-5-5", "OP-5.5", "OP-5.5"],
    ["sn-5-5", "sn-5-5", "sn-5-5"],
    ["fb-5-2", "fb-5-2", "fb-5-2"],
    ["hk-5-5", "hk-5-5", "hk-5-5"],
  ]);
  assert.equal(companyCatalogId(" gpt-5 "), "");
  assert.equal(browserId("lingqitu-us"), "");
  assert.equal(readWebClient("/app/pay.js").type, "text/javascript; charset=utf-8");
  assert.equal(readWebClient("/app/own-engine.js").type, "text/javascript; charset=utf-8");
  assert.equal(readWebClient("/app"), null);
  assert.equal(readWebClient("/app/../pay/server.mjs"), null);
  assert.equal(readWebClient("/computer"), null);
  assert.equal(readWebClient("/api/chat"), null);

  assert.equal(loopbackCorsHeaders("http://127.0.0.1:4173")["access-control-allow-origin"], "http://127.0.0.1:4173");
  assert.equal(loopbackCorsHeaders("http://localhost:4173")["access-control-allow-origin"], "http://localhost:4173");
  assert.equal(loopbackCorsHeaders("https://vgyryo.com"), null);
  assert.equal(loopbackCorsHeaders("https://us.vgyryo.com"), null);
  assert.equal(loopbackCorsHeaders("https://evil.example"), null);
  assert.equal(loopbackCorsHeaders("http://user:pass@127.0.0.1:4173"), null);
  assert.equal(loopbackCorsHeaders(""), null);
});

test("a local browser can open the client on the pay process and a foreign origin cannot", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lingqitu-web-client-"));
  const env = { ...keySettings().shenzhen, LINGQITU_PAY_STATE: join(dir, "pay.json") };
  assert.deepEqual(payConfigProblems(env), []);
  const server = await startPayServer(0, env);
  if (!server.listening) await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const moved = await fetch(`${base}/app`, { redirect: "manual" });
    assert.equal(moved.status, 302);
    assert.equal(moved.headers.get("location"), "/app/");

    const page = await fetch(`${base}/app/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type"), /^text\/html/);
    const html = await page.text();
    assert.match(html, /购买后才能开始对话/);
    assert.match(html, /id="chat" hidden/);
    assert.match(html, /id="goals"/);
    assert.match(html, /确认创建/);
    const goalsAt = html.indexOf('id="goals"');
    const deskAt = html.indexOf('id="desk"');
    const chatAt = html.indexOf('id="chat"');
    assert.match(html, /id="goals" hidden/);
    assert.ok(goalsAt < deskAt && deskAt < chatAt);
    assert.match(html, /id="computer" hidden/);
    assert.match(html, /id="video" hidden/);
    assert.equal(html.includes("api.openai.com"), false);
    assert.equal(html.includes("us.vgyryo.com"), false);
    assert.match(html, /<a href="\/terms\/"[^>]*>用户协议<\/a>和<a href="\/privacy\/"[^>]*>隐私政策<\/a>。/);
    assert.doesNotMatch(html, /美国|国内服务器|备用路径/);
    assert.match(html, /id="company-catalog"/);
    assert.equal(html.includes("op-5-5"), false);

    const script = await fetch(`${base}/app/client.js`);
    assert.equal(script.status, 200);
    assert.match(await script.text(), /\/api\/cloud\/computer\/open/);
    const catalogScript = await fetch(`${base}/app/catalog.js`);
    assert.equal(catalogScript.status, 200);
    assert.match(await catalogScript.text(), /op-5-5/);
    const goalsScript = await fetch(`${base}/app/goals.js`);
    assert.equal(goalsScript.status, 200);
    assert.match(goalsScript.headers.get("content-type"), /^text\/javascript/);
    assert.match(await goalsScript.text(), /\/api\/core-agent/);
    const dispatchScript = await fetch(`${base}/app/dispatch.js`);
    assert.equal(dispatchScript.status, 200);
    assert.match(await dispatchScript.text(), /taskStatusLabel/);
    const activityScript = await fetch(`${base}/app/activity.js`);
    assert.equal(activityScript.status, 200);
    const activitySource = await activityScript.text();
    assert.match(activitySource, /\/api\/core-agent\/activity/);
    assert.equal(activitySource.includes("innerHTML"), false);

    const leaked = await fetch(`${base}/commercial/pay/server.mjs`);
    assert.equal(leaked.status, 404);
    assert.equal((await leaked.text()).includes("LINGQITU_PASS_SIGNING_KEY"), false);

    const preflight = await fetch(`${base}/api/chat`, {
      method: "OPTIONS",
      headers: { origin: "http://127.0.0.1:4173", "access-control-request-method": "POST" },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "http://127.0.0.1:4173");

    const foreign = await fetch(`${base}/api/chat`, {
      method: "OPTIONS",
      headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
    });
    assert.equal(foreign.status, 403);
    assert.equal(foreign.headers.get("access-control-allow-origin"), null);

    const unpaid = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { origin: "http://127.0.0.1:4173", "content-type": "application/json" },
      body: JSON.stringify({ message: "你好" }),
    });
    assert.equal(unpaid.status, 401);
    assert.equal(unpaid.headers.get("access-control-allow-origin"), "http://127.0.0.1:4173");
    const catalog = await fetch(`${base}/api/packages`);
    assert.equal((await catalog.json()).payments, false);

    const screen = await fetch(`${base}/computer`);
    assert.equal(screen.status, 200);
    const screenHtml = await screen.text();
    assert.match(screenHtml, /打不开这台云电脑/);
    assert.equal(screenHtml.includes("这是这个账号的云电脑"), false);
    assert.match(screenHtml, /\/api\/cloud\/computer\/frame/);
    assert.equal(screenHtml.includes("innerHTML"), false);
    const slash = await fetch(`${base}/computer/`);
    assert.equal(slash.status, 200);
    assert.equal(await slash.text(), screenHtml);
    const refused = await fetch(`${base}/api/cloud/computer/frame`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "not-the-account" }),
    });
    assert.equal(refused.status, 404);
    const refusedBody = await refused.json();
    assert.equal(JSON.stringify(refusedBody).includes("这是这个账号的云电脑"), false);
    assert.equal(refusedBody.message, "打不开这台云电脑。请从账号里重新打开。");

    const supportPage = await fetch(`${base}/support`);
    assert.equal(supportPage.status, 200);
    assert.match(supportPage.headers.get("content-type"), /^text\/html/);
    const supportHtml = await supportPage.text();
    assert.match(supportHtml, /订单追踪号/);
    assert.match(supportHtml, /\/api\/support/);
    assert.equal(supportHtml.includes("innerHTML"), false);
    assert.equal(supportHtml.includes("api.openai.com"), false);
    assert.equal(supportHtml.includes("us.vgyryo.com"), false);
    const missed = await fetch(`${base}/api/support`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tracking: "not-an-order", messages: [{ role: "user", content: "secret-thread" }] }),
    });
    assert.equal(missed.status, 404);
    const missedBody = await missed.json();
    assert.deepEqual(missedBody, { ok: false, message: "没有这张订单" });
    assert.equal(JSON.stringify(missedBody).includes("secret-thread"), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("Pay refuses a second server on the same snapshot and releases on bind failure", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lingqitu-pay-bind-"));
  const env = { ...keySettings().shenzhen, LINGQITU_PAY_STATE: join(dir, "pay.json") };
  const other = { ...env, LINGQITU_PAY_STATE: join(dir, "other.json") };
  const server = await startPayServer(0, env);
  try {
    await assert.rejects(startPayServer(0, env), { code: "PAY_WRITER_BUSY" });
    await assert.rejects(startPayServer(server.address().port, other), { code: "EADDRINUSE" });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  await server.writerClosed;
  const restarted = await startPayServer(0, env);
  restarted.close();
  await restarted.writerClosed;
  const next = await startPayServer(0, other);
  await new Promise((resolve) => next.close(resolve));
});
