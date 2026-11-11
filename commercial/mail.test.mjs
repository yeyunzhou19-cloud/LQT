import assert from "node:assert/strict";
import { createServer } from "node:net";
import test from "node:test";
import { isMailAddress, sendMail, smtpSettings } from "./mail.mjs";

function fakeSmtp(refuse = "") {
  const seen = [];
  const server = createServer((socket) => {
    let buffer = "";
    let data = false;
    socket.write("220 fake ESMTP\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (let end = buffer.indexOf("\r\n"); end >= 0; end = buffer.indexOf("\r\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data) {
          if (line === ".") {
            data = false;
            socket.write("250 queued\r\n");
          } else seen.at(-1).push(line);
          continue;
        }
        seen.push(line);
        const verb = line.split(" ")[0];
        if (verb === refuse) socket.write("535 no\r\n");
        else if (verb === "EHLO") socket.write("250-fake\r\n250 AUTH PLAIN LOGIN\r\n");
        else if (verb === "AUTH") socket.write("235 ok\r\n");
        else if (verb === "DATA") {
          data = true;
          seen[seen.length - 1] = ["DATA"];
          socket.write("354 go\r\n");
        } else if (verb === "QUIT") socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      }
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, seen, port: server.address().port })));
}

const message = { from: "noreply@mail.vgyryo.com", fromName: "灵启途", to: "user@example.com", subject: "灵启途注册验证码", text: "验证码：123456\n10 分钟内有效" };

test("a message goes out with AUTH PLAIN, the envelope, and UTF-8 headers and body", async () => {
  const { server, seen, port } = await fakeSmtp();
  await sendMail({ host: "127.0.0.1", port, secure: false, user: "noreply@mail.vgyryo.com", pass: "p@ss" }, message);
  server.close();
  assert.equal(seen[0], "EHLO mail.vgyryo.com");
  assert.equal(Buffer.from(seen[1].split(" ")[2], "base64").toString("utf8"), "\0noreply@mail.vgyryo.com\0p@ss");
  assert.deepEqual(seen.slice(2, 4), ["MAIL FROM:<noreply@mail.vgyryo.com>", "RCPT TO:<user@example.com>"]);
  const lines = seen[4];
  assert.ok(lines.includes("To: <user@example.com>"));
  const subject = lines.find((line) => line.startsWith("Subject: ")).slice(9).match(/^=\?UTF-8\?B\?(.*)\?=$/)[1];
  assert.equal(Buffer.from(subject, "base64").toString("utf8"), message.subject);
  const body = lines.slice(lines.indexOf("") + 1).join("");
  assert.equal(Buffer.from(body, "base64").toString("utf8"), "验证码：123456\r\n10 分钟内有效");
});

test("a refused login fails the send without echoing the password", async () => {
  const { server, port } = await fakeSmtp("AUTH");
  await assert.rejects(sendMail({ host: "127.0.0.1", port, secure: false, user: "u", pass: "secret-pass" }, message), (error) => {
    assert.match(error.message, /AUTH refused with 535/);
    assert.doesNotMatch(error.message, /secret-pass/);
    return true;
  });
  server.close();
});

test("addresses that could inject headers or commands are refused before connecting", async () => {
  for (const to of ["a@b.c\r\nBcc: x@y.z", "a@b.c>", "<a@b.c", "a@b", "a b@c.d"]) {
    assert.equal(isMailAddress(to), false);
    await assert.rejects(sendMail({ host: "127.0.0.1", port: 1, secure: false, user: "u", pass: "p" }, { ...message, to }), /bad mail address/);
  }
});

test("only implicit TLS is accepted, except plain SMTP on loopback", () => {
  assert.equal(smtpSettings("smtp://u:p@smtpdm.aliyun.com:25"), null);
  assert.equal(smtpSettings("smtps://smtpdm.aliyun.com:465"), null);
  assert.equal(smtpSettings("https://u:p@x.y"), null);
  assert.equal(smtpSettings(undefined), null);
  assert.deepEqual(smtpSettings("smtps://a%40b.c:p%2Fq@smtpdm.aliyun.com"), { host: "smtpdm.aliyun.com", port: 465, secure: true, user: "a@b.c", pass: "p/q" });
  assert.equal(smtpSettings("smtp://u:p@127.0.0.1:2525").secure, false);
});
