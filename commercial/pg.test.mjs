import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSecureContext, TLSSocket } from "node:tls";
import { connectPg, parseUrl } from "./pg.mjs";
import { openSnapshot } from "./store.mjs";

const secret = "db-password-should-not-leak";

function packet(type, body) {
  const out = Buffer.alloc(5 + body.length);
  out.write(type, 0, "ascii");
  out.writeInt32BE(4 + body.length, 1);
  body.copy(out, 5);
  return out;
}

function cstring(text) {
  return Buffer.concat([Buffer.from(String(text), "utf8"), Buffer.from([0])]);
}

function authOk() {
  const body = Buffer.alloc(4);
  body.writeInt32BE(0, 0);
  return packet("R", body);
}

function readyForQuery() {
  return packet("Z", Buffer.from("I"));
}

function commandComplete(tag) {
  return packet("C", cstring(tag));
}

function errorResponse(message) {
  return packet("E", Buffer.concat([
    Buffer.from("S"), Buffer.from("ERROR\0"),
    Buffer.from("V"), Buffer.from("ERROR\0"),
    Buffer.from("M"), Buffer.from(`${message}\0`),
    Buffer.from("C"), Buffer.from("XX000\0"),
    Buffer.from([0]),
  ]));
}

function rowDescription(names) {
  const parts = [Buffer.alloc(2)];
  parts[0].writeInt16BE(names.length, 0);
  for (const name of names) {
    parts.push(Buffer.from(`${name}\0`, "utf8"));
    const meta = Buffer.alloc(18);
    meta.writeInt32BE(0, 0);
    meta.writeInt16BE(0, 4);
    meta.writeInt32BE(25, 6);
    meta.writeInt16BE(-1, 10);
    meta.writeInt32BE(-1, 12);
    meta.writeInt16BE(0, 16);
    parts.push(meta);
  }
  return packet("T", Buffer.concat(parts));
}

function dataRow(values) {
  const parts = [Buffer.alloc(2)];
  parts[0].writeInt16BE(values.length, 0);
  for (const value of values) {
    const text = Buffer.from(value, "utf8");
    const len = Buffer.alloc(4);
    len.writeInt32BE(text.length, 0);
    parts.push(len, text);
  }
  return packet("D", Buffer.concat(parts));
}

function rowsPacket(columns, values) {
  return Buffer.concat([
    rowDescription(columns),
    dataRow(values),
    commandComplete("SELECT 1"),
    readyForQuery(),
  ]);
}

function parseInsert(sql) {
  const match = /values \('([^']*)', '((?:[^']|'')*)'::jsonb/.exec(sql);
  if (!match) return null;
  return { id: match[1], doc: match[2].replaceAll("''", "'") };
}

function replyFor(sql, table) {
  if (sql.includes("echo-secret")) {
    return Buffer.concat([
      errorResponse(`failed postgresql://lingqitu:${secret}@db.example/app`),
      readyForQuery(),
    ]);
  }
  if (sql.includes("fail-me")) return Buffer.concat([errorResponse("statement failed"), readyForQuery()]);
  if (sql.startsWith("select ")) {
    const number = /select (\d+) as (\w+)/.exec(sql);
    if (number) return rowsPacket([number[2]], [number[1]]);
    const id = /id = '([^']*)'/.exec(sql)?.[1];
    const doc = id == null ? null : table.get(id) ?? null;
    if (doc == null) return Buffer.concat([commandComplete("SELECT 0"), readyForQuery()]);
    return rowsPacket(["doc"], [doc]);
  }
  if (sql.startsWith("insert ")) {
    const parsed = parseInsert(sql);
    if (parsed) table.set(parsed.id, parsed.doc);
    return Buffer.concat([commandComplete("INSERT 0 1"), readyForQuery()]);
  }
  if (sql.startsWith("delete ")) {
    const id = /id = '([^']*)'/.exec(sql)?.[1];
    if (id) table.delete(id);
    return Buffer.concat([commandComplete("DELETE 1"), readyForQuery()]);
  }
  return Buffer.concat([commandComplete("CREATE TABLE"), readyForQuery()]);
}

function latency(sql) {
  if (sql.startsWith("create") || sql.includes("drop-socket")) return 0;
  const n = Number(/"n":(\d+)/.exec(sql)?.[1] ?? /select (\d+)/.exec(sql)?.[1] ?? 1);
  return 3 + (n % 8) * 2;
}

function handleSession(socket, session) {
  let buf = Buffer.alloc(0);
  let started = false;
  socket.on("error", () => {});
  socket.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (!started) {
        if (buf.length < 4) return;
        const length = buf.readInt32BE(0);
        if (length < 8 || buf.length < length) return;
        buf = buf.subarray(length);
        started = true;
        socket.write(Buffer.concat([authOk(), readyForQuery()]));
        continue;
      }
      if (buf.length < 5) return;
      const length = buf.readInt32BE(1);
      if (length < 4 || buf.length < 1 + length) return;
      const type = String.fromCharCode(buf[0]);
      const body = buf.subarray(5, 1 + length);
      buf = buf.subarray(1 + length);
      if (type !== "Q") continue;
      const sql = body.subarray(0, Math.max(0, body.length - 1)).toString("utf8");
      session.queries.push(sql);
      session.active += 1;
      session.maxActive = Math.max(session.maxActive, session.active);
      const timer = setTimeout(() => {
        session.timers.delete(timer);
        session.active -= 1;
        if (socket.destroyed) return;
        if (sql.includes("drop-socket")) {
          socket.destroy();
          return;
        }
        socket.write(replyFor(sql, session.table));
      }, session.delayMs(sql));
      session.timers.add(timer);
    }
  });
}

function track(session, socket) {
  session.sockets.add(socket);
  socket.on("close", () => session.sockets.delete(socket));
  socket.on("error", () => {});
}

function startPg({ tlsMaterial = null, delayMs = latency } = {}) {
  const session = {
    table: new Map(),
    queries: [],
    sockets: new Set(),
    timers: new Set(),
    active: 0,
    maxActive: 0,
    delayMs,
    context: tlsMaterial ? createSecureContext({ cert: tlsMaterial.cert, key: tlsMaterial.key }) : null,
  };
  const server = createServer((socket) => {
    track(session, socket);
    if (!session.context) {
      handleSession(socket, session);
      return;
    }
    let buf = Buffer.alloc(0);
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < 8) return;
      socket.off("data", onData);
      if (buf.readInt32BE(4) !== 80877103) {
        socket.destroy();
        return;
      }
      socket.write(Buffer.from("S"));
      const secure = new TLSSocket(socket, { isServer: true, secureContext: session.context });
      track(session, secure);
      handleSession(secure, session);
    };
    socket.on("data", onData);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        port: server.address().port,
        get maxActive() { return session.maxActive; },
        get queries() { return session.queries; },
        close() {
          for (const timer of session.timers) clearTimeout(timer);
          session.timers.clear();
          for (const socket of session.sockets) socket.destroy();
          return new Promise((done) => server.close(done));
        },
      });
    });
  });
}

function selfSigned() {
  const dir = mkdtempSync(join(tmpdir(), "lingqitu-pg-tls-"));
  const key = join(dir, "key.pem");
  const cert = join(dir, "cert.pem");
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048",
    "-keyout", key, "-out", cert,
    "-days", "2", "-nodes",
    "-subj", "/CN=untrusted.invalid",
  ], { stdio: "ignore" });
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

const badCert = selfSigned();

function hidesSecret(error) {
  assert.equal(error.message.includes(secret), false);
  assert.equal(error.message.includes("postgresql://"), false);
  assert.equal(error.message.includes("postgres://"), false);
  return true;
}

test("parseUrl requires verify-full for a remote host and plaintext for loopback", () => {
  const remote = parseUrl(`postgresql://lingqitu:${secret}@db.example:5432/lingqitu_pay`);
  assert.equal(remote.host, "db.example");
  assert.equal(remote.port, 5432);
  assert.equal(remote.user, "lingqitu");
  assert.equal(remote.password, secret);
  assert.equal(remote.database, "lingqitu_pay");
  assert.equal(remote.sslmode, "verify-full");
  assert.equal(remote.ssl, true);
  assert.equal(remote.rejectUnauthorized, true);
  assert.equal(remote.checkHostname, true);
  assert.deepEqual(
    ["127.0.0.1", "localhost", "[::1]", "127.8.8.8"].map((host) => parseUrl(`postgresql://u:p@${host}/db`).sslmode),
    ["disable", "disable", "disable", "disable"],
  );
  assert.equal(parseUrl("postgresql://u:p@10.1.2.3/db").sslmode, "verify-full");
  assert.equal(parseUrl("postgres://u:p@db.example/db").sslmode, "verify-full");
  assert.equal(parseUrl("postgresql://u:p@db.example/db?sslmode=").sslmode, "verify-full");
  assert.equal(parseUrl("postgresql:///lingqitu_pay").host, "127.0.0.1");
  assert.equal(parseUrl("postgresql:///lingqitu_pay").sslmode, "disable");
  const explicit = parseUrl("postgresql://a%40b:p%2Fq@db.example/db?sslmode=REQUIRE");
  assert.equal(explicit.user, "a@b");
  assert.equal(explicit.password, "p/q");
  assert.equal(explicit.sslmode, "require");
  assert.equal(explicit.ssl, true);
  assert.equal(explicit.rejectUnauthorized, false);
  assert.equal(explicit.checkHostname, false);
  const verifyCa = parseUrl("postgresql://u:p@db.example/db?sslmode=verify-ca");
  assert.equal(verifyCa.ssl, true);
  assert.equal(verifyCa.rejectUnauthorized, true);
  assert.equal(verifyCa.checkHostname, false);
  const disabled = parseUrl(`postgresql://u:${secret}@db.example/db?sslmode=disable`);
  assert.equal(disabled.ssl, false);
  assert.equal(disabled.sslmode, "disable");
  const localFull = parseUrl("postgresql://u:p@127.0.0.1/db?sslmode=verify-full");
  assert.equal(localFull.sslmode, "verify-full");
  assert.equal(localFull.checkHostname, true);
  assert.throws(() => parseUrl(`postgresql://u:${secret}@db.example/db?sslmode=prefer`), (error) => {
    assert.equal(error.message, "database sslmode is not supported");
    return hidesSecret(error);
  });
  assert.throws(() => parseUrl(`not-a-url-${secret}`), (error) => {
    assert.equal(error.message, "database url is not postgresql");
    return hidesSecret(error);
  });
  assert.throws(() => parseUrl("mysql://u:p@db.example/db"), /not postgresql/);
});

test("concurrent queries return each statement's rows under server latency", { timeout: 20_000 }, async () => {
  const server = await startPg();
  const db = await connectPg(`postgresql://lingqitu:${secret}@127.0.0.1:${server.port}/db?sslmode=disable`);
  try {
    const count = 80;
    const results = await Promise.all(Array.from({ length: count }, (_, n) => db.query(`select ${n} as n`).then((rows) => rows[0].n)));
    assert.deepEqual(results, Array.from({ length: count }, (_, n) => String(n)));
    assert.equal(server.maxActive, 1);
    assert.equal(server.queries.filter((sql) => sql.startsWith("select ")).length, count);
  } finally {
    await db.close();
    await server.close();
  }
});

test("a statement error releases the socket for the queries waiting behind it", { timeout: 20_000 }, async () => {
  const server = await startPg();
  const db = await connectPg(`postgresql://lingqitu:${secret}@127.0.0.1:${server.port}/db?sslmode=disable`);
  try {
    const count = 70;
    const tasks = [];
    for (let n = 0; n < count; n += 1) {
      if (n === 20) tasks.push(db.query("select fail-me").then(() => ({ ok: true }), (error) => ({ ok: false, message: error.message })));
      else tasks.push(db.query(`select ${n} as n`).then((rows) => ({ ok: true, n: rows[0].n })));
    }
    const results = await Promise.all(tasks);
    assert.equal(results[20].ok, false);
    assert.match(results[20].message, /statement failed/);
    assert.equal(results[20].message.includes(secret), false);
    for (let n = 0; n < count; n += 1) {
      if (n === 20) continue;
      assert.deepEqual(results[n], { ok: true, n: String(n) });
    }
    assert.equal(server.maxActive, 1);
    const echoed = await db.query("select echo-secret").then(() => null, (error) => error);
    assert.equal(echoed.message, "database error");
    hidesSecret(echoed);
    assert.equal((await db.query("select 4 as n"))[0].n, "4");
  } finally {
    await db.close();
    await server.close();
  }
});

test("a dropped socket rejects the active query and every query still queued", { timeout: 10_000 }, async () => {
  const server = await startPg();
  const db = await connectPg(`postgresql://lingqitu:${secret}@127.0.0.1:${server.port}/db?sslmode=disable`);
  try {
    const count = 50;
    const tasks = [];
    for (let n = 0; n < count; n += 1) {
      const sql = n === 0 ? "select drop-socket" : `select ${n} as n`;
      tasks.push(db.query(sql).then(() => "ok", (error) => {
        hidesSecret(error);
        return "err";
      }));
    }
    assert.deepEqual(await Promise.all(tasks), Array(count).fill("err"));
    assert.equal(server.queries.some((sql) => sql.includes("drop-socket")), true);
    assert.equal(server.queries.some((sql) => sql.includes("select 2")), false);
    assert.equal(server.maxActive, 1);
    await assert.rejects(db.query("select 1 as n"), hidesSecret);
  } finally {
    await db.close();
    await server.close();
  }
});

test("concurrent snapshot reads and writes keep whole documents", { timeout: 20_000 }, async () => {
  const server = await startPg();
  const store = await openSnapshot({ LINGQITU_PAY_DATABASE_URL: `postgresql://lingqitu:${secret}@127.0.0.1:${server.port}/paydb?sslmode=disable` }, "pay");
  try {
    const docs = Array.from({ length: 40 }, (_, n) => ({ n, name: n % 2 === 0 ? "o'clock" : "plain", city: "深圳" }));
    const seen = [];
    const first = store.read();
    const pending = [first];
    for (let n = 0; n < docs.length; n += 1) {
      pending.push(store.write(docs[n]));
      pending.push(store.read().then((doc) => { seen[n] = doc; }));
    }
    await Promise.all(pending);
    assert.equal(await first, null);
    for (let n = 0; n < docs.length; n += 1) assert.deepEqual(seen[n], docs[n]);
    assert.deepEqual(await store.read(), docs[39]);
    assert.equal(server.maxActive, 1);
  } finally {
    await store.close();
    await server.close();
  }
});

test("loopback without sslmode speaks plaintext", async () => {
  const server = await startPg({ delayMs: () => 0 });
  const db = await connectPg(`postgresql://lingqitu:${secret}@127.0.0.1:${server.port}/db`);
  try {
    assert.equal((await db.query("select 7 as n"))[0].n, "7");
  } finally {
    await db.close();
    await server.close();
  }
});

test("verify-full rejects an untrusted certificate and require still queries", { timeout: 15_000 }, async () => {
  const verified = await startPg({ tlsMaterial: badCert, delayMs: () => 0 });
  await assert.rejects(
    connectPg(`postgresql://lingqitu:${secret}@127.0.0.1:${verified.port}/db?sslmode=verify-full`),
    (error) => {
      assert.match(error.message, /self-signed|certificate|unable to verify|altnames/i);
      return hidesSecret(error);
    },
  );
  await assert.rejects(
    connectPg(`postgresql://lingqitu:${secret}@127.0.0.1:${verified.port}/db?sslmode=verify-ca`),
    (error) => {
      assert.match(error.message, /self-signed|certificate|unable to verify|altnames/i);
      return hidesSecret(error);
    },
  );
  const db = await connectPg(`postgresql://lingqitu:${secret}@127.0.0.1:${verified.port}/db?sslmode=require`);
  try {
    assert.equal((await db.query("select 3 as n"))[0].n, "3");
  } finally {
    await db.close();
    await verified.close();
  }

  const plain = await startPg({ delayMs: () => 0 });
  try {
    await assert.rejects(
      connectPg(`postgresql://lingqitu:${secret}@127.0.0.1:${plain.port}/db?sslmode=verify-full`),
      (error) => {
        assert.match(error.message, /refused tls/);
        return hidesSecret(error);
      },
    );
  } finally {
    await plain.close();
  }
});

test("a refused connection does not include the url or the password", async () => {
  await assert.rejects(connectPg(`postgresql://lingqitu:${secret}@127.0.0.1:1/db?sslmode=disable`), hidesSecret);
  await assert.rejects(connectPg(`postgresql://:${secret}@127.0.0.1/db?sslmode=disable`), (error) => {
    assert.equal(error.message, "database url is missing a user or database");
    return hidesSecret(error);
  });
});
