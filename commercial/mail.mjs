/** One plain-text email over SMTP with implicit TLS (port 465), with no npm dependency so the Shenzhen server still
 * runs from a bare copy of the repository. */
import { randomUUID } from "node:crypto";
import { connect as plainConnect } from "node:net";
import { connect as tlsConnect } from "node:tls";

const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3})$/i;
const ADDRESS = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
const TIMEOUT_MS = 20_000;

export function isMailAddress(value) {
  return typeof value === "string" && value.length <= 254 && ADDRESS.test(value);
}

/** `smtps://user:password@smtpdm.aliyun.com:465`, user and password URL-encoded. Plain `smtp://` is accepted only on
 * loopback, for tests. Returns null for anything else. */
export function smtpSettings(url) {
  let parsed;
  try {
    parsed = new URL(String(url ?? ""));
  } catch {
    return null;
  }
  const secure = parsed.protocol === "smtps:";
  if (!secure && !(parsed.protocol === "smtp:" && LOOPBACK.test(parsed.hostname))) return null;
  if (!parsed.hostname || !parsed.username || !parsed.password) return null;
  return {
    host: parsed.hostname,
    port: Number(parsed.port) || 465,
    secure,
    user: decodeURIComponent(parsed.username),
    pass: decodeURIComponent(parsed.password),
  };
}

function replies(socket) {
  const ready = [];
  const waiters = [];
  let buffer = "";
  let lines = [];
  let failure = null;
  const settle = () => {
    while (waiters.length && (ready.length || failure)) {
      const waiter = waiters.shift();
      if (ready.length) waiter.resolve(ready.shift());
      else waiter.reject(failure);
    }
  };
  socket.setEncoding("utf8");
  socket.on("data", (chunk) => {
    buffer += chunk;
    for (let end = buffer.indexOf("\r\n"); end >= 0; end = buffer.indexOf("\r\n")) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      lines.push(line);
      if (/^\d{3}(?: |$)/.test(line)) {
        ready.push({ code: Number(line.slice(0, 3)), text: lines.join("\n") });
        lines = [];
      }
    }
    settle();
  });
  const fail = (error) => {
    failure ??= error;
    settle();
  };
  socket.on("error", fail);
  socket.on("close", () => fail(new Error("SMTP connection closed")));
  return () => new Promise((resolve, reject) => {
    waiters.push({ resolve, reject });
    settle();
  });
}

const encodedWord = (text) => `=?UTF-8?B?${Buffer.from(text, "utf8").toString("base64")}?=`;

function messageOf(from, fromName, to, subject, text) {
  const body = Buffer.from(text.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64").replace(/.{76}/g, "$&\r\n");
  return [
    `From: ${encodedWord(fromName)} <${from}>`,
    `To: <${to}>`,
    `Subject: ${encodedWord(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${randomUUID()}@${from.split("@")[1]}>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    body,
    ".",
    "",
  ].join("\r\n");
}

/** Throws when the server refuses any step; the error names the step and reply code, never the password. */
export async function sendMail(settings, { from, fromName, to, subject, text }) {
  if (!isMailAddress(from) || !isMailAddress(to)) throw new Error("bad mail address");
  const socket = settings.secure
    ? tlsConnect({ host: settings.host, port: settings.port, servername: settings.host })
    : plainConnect({ host: settings.host, port: settings.port });
  socket.setTimeout(TIMEOUT_MS, () => socket.destroy(new Error("SMTP timed out")));
  const next = replies(socket);
  const step = async (name, line, ...accepted) => {
    if (line !== null) socket.write(`${line}\r\n`);
    const reply = await next();
    if (!accepted.includes(reply.code)) throw new Error(`SMTP ${name} refused with ${reply.code}`);
  };
  try {
    await step("greeting", null, 220);
    await step("EHLO", `EHLO ${from.split("@")[1]}`, 250);
    await step("AUTH", `AUTH PLAIN ${Buffer.from(`\0${settings.user}\0${settings.pass}`, "utf8").toString("base64")}`, 235);
    await step("MAIL FROM", `MAIL FROM:<${from}>`, 250);
    await step("RCPT TO", `RCPT TO:<${to}>`, 250, 251);
    await step("DATA", "DATA", 354);
    socket.write(messageOf(from, fromName, to, subject, text));
    await step("message", null, 250);
    socket.write("QUIT\r\n");
  } finally {
    socket.end();
  }
}
