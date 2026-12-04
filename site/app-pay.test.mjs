import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { handlePay } from "../commercial/pay/server.mjs";
import { domesticChatBody } from "./public/app/client.js";
import {
  alipayPagePayUrl,
  chatUrl,
  cloudRunUrl,
  conversationIdOf,
  endpoints,
  orderBody,
  packageTurns,
  paymentNote,
  chatAllowed,
  ownEngineAllowed,
  paymentsOpen,
  publicNote,
  quotaLine,
  readPayment,
  showPurchaseGuidance,
  startCheckout,
} from "./public/app/pay.js";

const home = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const app = readFileSync(new URL("./public/app/index.html", import.meta.url), "utf8");
const help = readFileSync(new URL("./help/index.html", import.meta.url), "utf8");
const feedbackPage = readFileSync(new URL("./feedback/index.html", import.meta.url), "utf8");
const terms = readFileSync(new URL("./terms/index.html", import.meta.url), "utf8");
const privacy = readFileSync(new URL("./privacy/index.html", import.meta.url), "utf8");
const token = "ab".repeat(32);

function payFetch(input, init) {
  const url = new URL(String(input));
  const headers = new Headers(init?.headers);
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  const result = handlePay(init?.method ?? "GET", url.pathname, body, headers.get("authorization") ?? "");
  const text = result.type === "text" ? String(result.body) : JSON.stringify(result.body);
  return Promise.resolve(new Response(text, {
    status: result.status,
    headers: { "content-type": result.type === "text" ? "text/plain; charset=utf-8" : "application/json; charset=utf-8" },
  }));
}

test("the homepage publishes one Windows x64 installer", () => {
  assert.match(home, /href="https:\/\/vgyryo\.com\/packages\/lingqitu-0\.1\.151-setup\.exe"/);
  assert.equal(home.includes("downloads.vgyryo.com"), false);
  assert.match(home, /国内云电脑/);
  assert.equal(home.includes("常驻在你的电脑上"), false);
  assert.equal(home.includes("在这台电脑上动手"), false);
  assert.match(home, /<dt>大小<\/dt><dd>268536186 字节<\/dd>/);
  assert.match(home, /<code>36bbd956776b37db5fb7ad92911b80d26bbfc3f6b644f22aac63ee63502e6436<\/code>/);
  assert.match(home, /<code>cad2b8c5ffae2c60075b14fd1c0f6281b8d74068<\/code>/);
  assert.match(home, /安装包还没有数字签名，Windows 可能提示“未知发布者”。/);
  assert.equal(home.includes("portable"), false);
  assert.equal(home.includes("lingqitu-0.1.0"), false);
  assert.equal(home.includes("92a27ecb"), false);
  assert.equal(home.includes("公测"), false);
  assert.equal(home.includes("真支付暂不开放"), false);
  assert.match(home, /\.\/styles\.css/);
  assert.match(readFileSync(new URL("../electron-builder.yml", import.meta.url), "utf8"), /appId: com\.lingqitu\.app/);
});

test("every site page links help, feedback and the ICP filing, and nothing upstream or legal-only", () => {
  for (const [name, page] of Object.entries({ home, help, feedbackPage, terms, privacy, app })) {
    if (name !== "app") {
      assert.match(page, /href="\/terms\/"/, name);
      assert.match(page, /href="\/privacy\/"/, name);
      assert.match(page, /href="\/help\/"/, name);
      assert.match(page, /href="\/feedback\/"/, name);
      assert.match(page, /<a href="https:\/\/beian\.miit\.gov\.cn\/" rel="noreferrer">滇ICP备2026015337号-1<\/a>/, name);
    }
    assert.equal(/openmaus|milind|github\.com|LICENSE|NOTICE|发布说明|发行说明|许可证|total 是/i.test(page), false, name);
    assert.equal(/成熟|宿主|BZ-2025/.test(page), false, name);
  }
  for (const anchor of ["install", "account", "pricing", "approvals", "passkeys", "web", "faq", "support"]) assert.match(help, new RegExp(`id="${anchor}"`));
  assert.match(help, /订单追踪号/);
  assert.match(help, /现在还不能付款/);
  assert.equal(help.includes("Google"), false);
  assert.equal(help.includes("Microsoft"), false);
  assert.match(home, /<section[^>]* id="client"/, "the app's download links land on /#client");
  assert.match(feedbackPage, /payOrigin \+ "\/api\/feedback"/);
});

test("sign-up links the terms and privacy pages, which say where conversations are processed", () => {
  assert.match(app, /<a href="\/terms\/"[^>]*>用户协议<\/a>和<a href="\/privacy\/"[^>]*>隐私政策<\/a>，知道对话记录默认保存在公司的国内服务器上，美国路径只作备用，不是默认。/);
  assert.equal(app.includes("知道对话内容在美国的服务器上处理"), false);
  assert.match(privacy, /对话记录默认保存在公司的国内服务器上/);
  assert.match(privacy, /id="us"[\s\S]*美国路径只作备用/);
  assert.match(privacy, /操作这台电脑期间，这台电脑的屏幕截图会发给模型，用来决定下一步点哪里、输入什么/);
  assert.match(privacy, /草案<\/strong>：本页待灵启途确认后生效/);
  assert.match(privacy, /当前版本：2026-11-28/);
  assert.match(privacy, /〔待填写：运营主体全称〕/);
  assert.match(privacy, /〔待填写：联系邮箱〕/);
  assert.match(privacy, /〔待填写：期限〕/);
  assert.match(privacy, /〔待填写：天数〕/);
  assert.match(privacy, /〔待填写：服务名称、提供方和所在地〕/);
  assert.equal(privacy.includes("深圳的服务器不接收、也不保存你和灵启途对话的内容"), false);
  assert.equal(privacy.includes("对话内容只在美国的服务器上处理"), false);
  assert.equal(privacy.includes("对话内容在美国的服务器上处理"), false);
  assert.equal(privacy.includes("发到美国的模型"), false);
  assert.match(terms, /不会自动续费/);
  assert.match(terms, /购买尚未开放/);
  assert.match(terms, /在本机上执行默认关闭，只有购买之后才能打开/);
  assert.match(terms, /即使在完全访问下，也要你先批准/);
  assert.match(terms, /草案<\/strong>：本页待灵启途确认后生效/);
  assert.match(terms, /当前版本：2026-11-28/);
  assert.match(terms, /〔待填写：运营主体全称〕/);
  assert.match(terms, /次数的有效期：〔待填写〕。退款：〔待填写：退款条件和方式〕。/);
  assert.equal(terms.includes("桌面应用默认是“完全访问”"), false);
  assert.equal(terms.includes("对话内容在美国的服务器上处理"), false);
  assert.match(help, /70、140、700、1400 元对应 70、140、700、1400 次对话/);
  assert.match(help, /支付宝一次性付款，不会自动扣款/);
  assert.match(help, /购买尚未开放/);
  assert.match(help, /默认在这个账号的国内云电脑上办事/);
  assert.match(help, /在本机上执行默认关闭，购买后才能打开/);
  assert.match(help, /屏幕截图会发给模型/);
  assert.equal(help.includes("包月"), false);
  assert.equal(help.includes("额度包"), false);
  assert.equal(help.includes("发到美国的模型"), false);
  assert.equal(help.includes("新队友默认是这一档"), false);
  assert.equal(/opus/i.test(home + terms + privacy + help + feedbackPage), false);
});

test("the web app posts hosted chat to Shenzhen and buys with the signed-in order call", () => {
  const client = readFileSync(new URL("./public/app/client.js", import.meta.url), "utf8");
  assert.match(app, /from "\.\/pay\.js"/);
  assert.match(app, /from "\.\/client\.js"/);
  assert.match(app, /continueDomesticThread\(\{[^}]*payOrigin: ends\.pay/);
  assert.match(app, /loadDomesticThread\(\{[^}]*payOrigin: ends\.pay/);
  assert.match(client, /chatUrl\(payOrigin\)/);
  assert.match(client, /domesticChatBody\(text, conversationId, model\)/);
  assert.deepEqual(domesticChatBody("你好", "", ""), { message: "你好" });
  assert.deepEqual(domesticChatBody("你好", "11111111-1111-4111-8111-111111111111", undefined), {
    message: "你好",
    conversationId: "11111111-1111-4111-8111-111111111111",
  });
  assert.deepEqual(domesticChatBody("你好", "", " op-5-5 "), { message: "你好", model: "op-5-5" });
  assert.deepEqual(domesticChatBody("你好", "", "sn-5-5"), { message: "你好", model: "sn-5-5" });
  assert.deepEqual(domesticChatBody("你好", "", "fb-5-2"), { message: "你好", model: "fb-5-2" });
  assert.deepEqual(domesticChatBody("你好", "", "hk-5-5"), { message: "你好", model: "hk-5-5" });
  assert.deepEqual(domesticChatBody("你好", "", "gpt-5"), { message: "你好" });
  assert.equal(Object.hasOwn(domesticChatBody("你好", "", "lingqitu-us"), "model"), false);
  assert.match(client, /\$\{origin\}\/api\/conversations/);
  assert.equal(app.includes("chatUrl(ends.us)"), false);
  assert.equal(app.includes("us.vgyryo.com"), false);
  assert.equal(client.includes("us.vgyryo.com"), false);
  assert.equal(app.includes("api.openai.com"), false);
  assert.equal(client.includes("api.openai.com"), false);
  assert.equal(client.includes("8788"), false);
  assert.equal(app.includes("/api/lingqitu/session"), false);
  assert.equal(client.includes("/api/lingqitu/session"), false);
  assert.equal(client.includes("/v1/computer/desktop"), false);
  assert.match(app, /对话记录保存在国内，同一账号换一台设备可以接着聊。/);
  assert.equal(app.includes("JSON.stringify({ messages, pass, taskId })"), false);
  assert.equal(app.includes("放在云端做"), false);
  assert.equal(app.includes("真支付暂不开放"), false);
  assert.equal(app.includes("公测期暂不开放真支付"), false);
  assert.equal(app.includes("付费公测"), false);
  assert.equal(app.includes("公测"), false);
  assert.match(app, /SUBMIT = \{ login: "\/api\/auth\/login", register: "\/api\/auth\/register", reset: "\/api\/auth\/reset" \}/);
  assert.match(app, /"\/api\/auth\/email-code", \{ email, purpose: stage \}/);
  assert.ok(app.indexOf("window.open(result.payUrl") > app.indexOf("if (!result.ok)"));
  assert.match(app, /register" \? \{ email, password, code, agreed: true \}/);
  assert.equal(/ends\.us\)[^\n]*token/.test(app), false);
  assert.equal(/gpt-|claude|模型选择/.test(app), false);
  assert.equal(app.includes('id="own-engine"'), false);
  assert.equal(app.includes("ownEngineAllowed"), false);
  assert.equal(app.includes("接入自己的引擎"), false);
  assert.equal(app.includes("密钥只留在这台设备上"), false);
  assert.equal(app.includes("自己的服务器"), false);
  assert.equal(app.includes("自托管"), false);
  assert.equal(app.includes("私有部署"), false);
  assert.equal(app.includes('from "./own-engine.js"'), false);
  assert.equal(app.includes("op-5-5"), false);
  assert.match(app, /mountCompanyCatalog/);
  assert.match(app, /appendTurn\("我", text, true\)/);
});

test("hosts, package turns, and the Alipay link stay narrow", () => {
  assert.deepEqual(endpoints("localhost"), { pay: "http://127.0.0.1:8787", us: "http://127.0.0.1:8788" });
  assert.deepEqual(endpoints("vgyryo.com"), { pay: "https://vgyryo.com", us: "https://us.vgyryo.com" });
  assert.equal(chatUrl("https://vgyryo.com"), "https://vgyryo.com/api/chat");
  assert.equal(chatUrl("http://127.0.0.1:8787"), "http://127.0.0.1:8787/api/chat");
  assert.equal(chatUrl("https://us.vgyryo.com"), "");
  assert.equal(chatUrl("http://127.0.0.1:8788"), "");
  assert.equal(chatUrl("https://api.openai.com"), "");
  assert.equal(conversationIdOf("11111111-1111-4111-8111-111111111111"), "11111111-1111-4111-8111-111111111111");
  assert.equal(conversationIdOf("not-a-thread"), "");
  assert.equal(cloudRunUrl("https://us.vgyryo.com"), "https://us.vgyryo.com/api/cloud/run");
  assert.equal(cloudRunUrl("https://vgyryo.com"), "");
  assert.equal(alipayPagePayUrl("https://openapi.alipay.com/gateway.do?x=1"), "https://openapi.alipay.com/gateway.do?x=1");
  assert.equal(alipayPagePayUrl("http://openapi.alipay.com/gateway.do"), "");
  assert.equal(alipayPagePayUrl("https://openapi.alipay.com/other"), "");
  assert.equal(alipayPagePayUrl("https://user:pass@openapi.alipay.com/gateway.do"), "");
  const catalog = handlePay("GET", "/api/packages", {}, "");
  assert.equal(catalog.body.payments, false);
  assert.deepEqual(catalog.body.packages.map((item) => item.id), ["p70", "p140", "p700", "p1400"]);
  assert.deepEqual(catalog.body.packages.map((item) => [item.amount, item.quota, item.currency, item.kind]), [
    ["70.00", 70, "CNY", "credit"],
    ["140.00", 140, "CNY", "credit"],
    ["700.00", 700, "CNY", "credit"],
    ["1400.00", 1400, "CNY", "credit"],
  ]);
  assert.match(home, /70<small>元<\/small><\/div><p>70 次对话<\/p>[\s\S]*140<small>元<\/small><\/div><p>140 次对话<\/p>[\s\S]*700<small>元<\/small><\/div><p>700 次对话<\/p>[\s\S]*1400<small>元<\/small><\/div><p>1400 次对话<\/p>/);
  assert.match(home, /现有额度是 70、140、700、1400 次，购买尚未开放。/);
  assert.match(terms, /现有额度是 70、140、700、1400 元对应的 70、140、700、1400 次对话。购买尚未开放。/);
  assert.equal(home.includes("99 次"), false);
  assert.equal(terms.includes("99、"), false);
  assert.deepEqual(orderBody("p1400", "user-1"), { accountId: "user-1", packageId: "p1400" });
  assert.deepEqual(orderBody("p70", ""), { packageId: "p70" });
  assert.equal(orderBody("p99", "user-1"), null);
  assert.equal(orderBody("p18", "user-1"), null);
  assert.equal(packageTurns("140.00"), 140);
  assert.equal(packageTurns("700.00"), 700);
  assert.equal(packageTurns("1400.00"), 1400);
  assert.equal(packageTurns("140"), null);
  assert.equal(quotaLine({ turns: 3, total: 0 }), "还可对话 3 次。");
  assert.equal(quotaLine({ turns: 0, total: 0 }), "购买尚未开放。");
  assert.equal(paymentsOpen({ payments: true }), true);
  assert.equal(paymentsOpen({ payments: false }), false);
  assert.equal(paymentsOpen({}), false);
  assert.equal(home.includes("登录后购买"), false);
  assert.equal(home.includes("Issue"), false);
  assert.equal(/额度 total 是 0/.test(home + help + app), false);
  assert.equal(quotaLine({ turns: 0, total: 70 }), "已购 70 次，还可对话 0 次。");
  assert.equal(quotaLine({ quota: { turns: 70, total: 70 } }), "已购 70 次，还可对话 70 次。");
  assert.equal(paymentNote({ status: "paid" }), "已支付。");
  assert.equal(paymentNote({ status: "pending" }), "待支付。");
  assert.equal(paymentNote({ status: "closed" }), "还不能确认已支付。");
  assert.equal(publicNote("gpt-5 unavailable"), "网络错误，稍后重试");
});

test("a local order and an unsigned notify stay unpaid", async () => {
  const asked = handlePay("POST", "/api/auth/email-code", { email: "site-buyer@b.c", purpose: "register" }, "", Date.now(), { mail: true });
  const code = asked.mail.text.match(/验证码：(\d{6})/)[1];
  const created = handlePay("POST", "/api/auth/register", { email: "site-buyer@b.c", password: "long-enough", code, agreed: true }, "");
  assert.equal(created.body.user.turns, 0);
  assert.equal(created.body.user.total, 0);
  const authorization = `Bearer ${created.body.token}`;
  const placed = handlePay("POST", "/api/orders", { accountId: created.body.user.id, packageId: "p70" }, authorization);
  assert.equal(placed.body.order.status, "pending");
  assert.equal(placed.body.payUrl, undefined);
  const checkout = await startCheckout(payFetch, "http://127.0.0.1:8787", created.body.token, "p70", created.body.user.id);
  assert.equal(checkout.ok, false);
  const pending = await readPayment(payFetch, "http://127.0.0.1:8787", created.body.token, placed.body.order.id);
  assert.deepEqual(pending, { ok: false, status: "pending", note: "待支付。" });
  const notify = handlePay("POST", "/api/alipay/notify", { out_trade_no: placed.body.order.id, trade_status: "TRADE_SUCCESS", sign: "nope" }, "");
  assert.equal(notify.body, "failure");
  const after = await readPayment(payFetch, "http://127.0.0.1:8787", created.body.token, placed.body.order.id);
  assert.equal(after.ok, false);
  assert.equal(after.status, "pending");
  const board = handlePay("GET", "/api/board", {}, authorization);
  assert.equal(board.body.turns, 0);
  assert.equal(board.body.total, 0);
});

test("signed-in checkout posts the bearer and confirms paid only from the order read", async () => {
  const seen = {};
  const opened = await startCheckout(async (input, init) => {
    seen.url = String(input);
    seen.body = String(init?.body);
    seen.authorization = new Headers(init?.headers).get("authorization");
    return new Response(JSON.stringify({
      ok: true,
      order: { id: "o1", status: "pending", packageId: "p1400" },
      payUrl: "https://openapi.alipay.com/gateway.do?out_trade_no=o1",
    }), { status: 200 });
  }, "https://vgyryo.com", token, "p1400", "user-1");
  assert.deepEqual(opened, { ok: true, orderId: "o1", status: "pending", payUrl: "https://openapi.alipay.com/gateway.do?out_trade_no=o1" });
  assert.equal(seen.url, "https://vgyryo.com/api/orders");
  assert.deepEqual(JSON.parse(seen.body), { accountId: "user-1", packageId: "p1400" });
  assert.equal(seen.authorization, `Bearer ${token}`);

  const packageOnly = await startCheckout(async (_input, init) => {
    assert.deepEqual(JSON.parse(String(init?.body)), { packageId: "p140" });
    return new Response(JSON.stringify({
      ok: true,
      order: { id: "o2", status: "pending" },
      payUrl: "https://evil.example/gateway.do",
    }), { status: 200 });
  }, "https://vgyryo.com", token, "p140");
  assert.equal(packageOnly.ok, false);

  const paid = await readPayment(async (input, init) => {
    assert.equal(String(input), "https://vgyryo.com/api/orders/o1");
    assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${token}`);
    return new Response(JSON.stringify({ ok: true, order: { id: "o1", status: "paid" } }), { status: 200 });
  }, "https://vgyryo.com", token, "o1");
  assert.equal(paid.ok, true);
  assert.equal(paid.status, "paid");
  assert.equal(paid.note, "已支付。");

  const other = await readPayment(async () => new Response(JSON.stringify({ ok: true, order: { id: "o1", status: "closed" } }), { status: 200 }), "https://vgyryo.com", token, "o1");
  assert.equal(other.ok, false);
  assert.equal(other.note, "还不能确认已支付。");
});

test("an unpaid visitor sees purchase guidance and cannot start a chat until quota is granted", () => {
  const guidance = app.indexOf('id="purchase-guidance"');
  const gate = app.indexOf('id="gate"');
  const desk = app.indexOf('id="desk"');
  assert.ok(guidance >= 0 && guidance < gate && gate < desk);
  assert.match(app, /id="chat" hidden/);
  assert.match(app, /购买后才能开始对话/);
  assert.match(app, /不能开始对话，也不能提交视频/);
  assert.match(app, /对话使用公司提供的模型/);
  assert.equal(app.includes("接入自己的引擎"), false);
  assert.match(app, /不会打开支付宝，也不会自动扣款/);
  assert.match(app, /70 元[\s\S]*140 元[\s\S]*700 元[\s\S]*1400 元/);
  assert.match(app, /if \(!chatAllowed\(board\)\)/);
  assert.match(app, /还没有购买套餐，这次没有开始对话。/);
  assert.equal(chatAllowed(null), false);
  assert.equal(chatAllowed({ paid: true, turns: 3 }), false);
  assert.equal(chatAllowed({ turns: 3, total: 0 }), false);
  assert.equal(chatAllowed({ turns: 0, total: 70 }), false);
  assert.equal(chatAllowed({ turns: 70, total: 70 }), true);
  assert.equal(ownEngineAllowed({ turns: 0, total: 70 }), false);
  assert.equal(ownEngineAllowed({ turns: 70, total: 70 }), false);
  assert.equal(ownEngineAllowed({ paid: true }), false);
  assert.equal(showPurchaseGuidance(false, null), true);
  assert.equal(showPurchaseGuidance(true, { turns: 0, total: 0 }), true);
  assert.equal(showPurchaseGuidance(true, { turns: 70, total: 70 }), false);
  assert.equal(showPurchaseGuidance(true, { paid: true, turns: 70 }), true);
});

test("the web and mobile browser keep chat and the computer on the domestic origin", () => {
  const client = readFileSync(new URL("./public/app/client.js", import.meta.url), "utf8");
  assert.match(app, /id="computer" hidden/);
  assert.match(app, /id="computer-frame"/);
  assert.match(app, /id="chat" hidden/);
  assert.match(app, /openDomesticComputer\(\{[^}]*payOrigin: ends\.pay/);
  assert.match(app, /startsWith\(ends\.pay \+ "\/computer#"\)/);
  assert.match(app, /clientSurface\(window\.innerWidth\)/);
  assert.match(app, /#computer"\)\.hidden = !talking/);
  assert.match(app, /#chat"\)\.hidden = !talking/);
  assert.match(app, /#video"\)\.hidden = !talking/);
  assert.match(app, /id="video" hidden/);
  assert.match(app, /submitDomesticVideo\(\{[^}]*payOrigin: ends\.pay/);
  assert.match(client, /\/api\/cloud\/videos/);
  assert.equal(client.includes("/api/video"), false);
  assert.match(app, /const talking = chatAllowed\(board\)/);
  assert.match(app, /@media \(max-width: 640px\)/);
  assert.match(app, /手机浏览器和网页用的是同一个账号/);
  assert.match(client, /\/api\/cloud\/computer\/open/);
  assert.match(client, /\/api\/cloud\/desktops/);
  assert.match(client, /width <= 640 \? "mobile" : "web"/);
  assert.equal(/capacitor|cordova|react-native|UIApplication/i.test(app + client), false);
  assert.equal(app.includes("ends.us"), false);
});
