/** A small PostgreSQL client built on the wire protocol, so the commercial servers need no package installed
 * on the host. The connection string stays in the environment; it is never written into an error message.
 * Supports the simple query protocol and SCRAM-SHA-256, which PostgreSQL 17 uses by default.
 * `query` runs one statement at a time on the socket, in call order. A statement error releases the socket
 * for the next statement. A socket error or close rejects the statement in flight and every statement still queued.
 * sslmode: omitted on loopback (`localhost`, `127.0.0.0/8`, `::1`, or an empty host) is `disable`. Omitted on
 * any other host is `verify-full`. Explicit `disable` is plaintext. `require` encrypts and does not check the
 * certificate. `verify-ca` checks the certificate chain and not the host name. `verify-full` checks both. */

import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { connect as netConnect, isIP } from "node:net";
import { checkServerIdentity, connect as tlsConnect } from "node:tls";

const SSL_REQUEST = 80877103;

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

function startup(user, database) {
  const body = Buffer.concat([
    Buffer.from([0, 3, 0, 0]),
    cstring("user"), cstring(user),
    cstring("database"), cstring(database),
    cstring("client_encoding"), cstring("UTF8"),
    Buffer.from([0]),
  ]);
  const out = Buffer.alloc(4 + body.length);
  out.writeInt32BE(out.length, 0);
  body.copy(out, 4);
  return out;
}

function messages(socket) {
  let buf = Buffer.alloc(0);
  const pending = [];
  let waiter = null;
  const push = (message) => {
    if (waiter) { const resolve = waiter; waiter = null; resolve(message); } else pending.push(message);
  };
  socket.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 5) {
      const length = buf.readInt32BE(1);
      if (length < 4 || buf.length < 1 + length) break;
      push({ type: String.fromCharCode(buf[0]), body: Buffer.from(buf.subarray(5, 1 + length)) });
      buf = buf.subarray(1 + length);
    }
  });
  socket.on("error", (error) => push({ type: "error", error }));
  socket.on("close", () => push({ type: "end" }));
  return () => pending.length ? Promise.resolve(pending.shift()) : new Promise((resolve) => { waiter = resolve; });
}

function errorText(body) {
  const parts = [];
  for (let at = 0; at < body.length && body[at] !== 0;) {
    const code = String.fromCharCode(body[at]);
    const end = body.indexOf(0, at + 1);
    if (end < 0) break;
    if ("SMVD".includes(code)) parts.push(body.subarray(at + 1, end).toString("utf8"));
    at = end + 1;
  }
  return parts.join(": ") || "database error";
}

function fields(body) {
  const count = body.readInt16BE(0);
  const names = [];
  let at = 2;
  for (let i = 0; i < count; i += 1) {
    const end = body.indexOf(0, at);
    names.push(body.subarray(at, end).toString("utf8"));
    at = end + 1 + 4 + 2 + 4 + 2 + 4 + 2;
  }
  return names;
}

function row(body, names) {
  const count = body.readInt16BE(0);
  const values = {};
  let at = 2;
  for (let i = 0; i < count; i += 1) {
    const length = body.readInt32BE(at);
    at += 4;
    values[names[i]] = length < 0 ? null : body.subarray(at, at + length).toString("utf8");
    if (length > 0) at += length;
  }
  return values;
}

const saslUser = (user) => user.replaceAll("=", "=3D").replaceAll(",", "=2C");

function xor(left, right) {
  const out = Buffer.alloc(left.length);
  for (let i = 0; i < left.length; i += 1) out[i] = left[i] ^ right[i];
  return out;
}

function scramClient(password, user) {
  const clientNonce = randomBytes(18).toString("base64");
  const bare = `n=${saslUser(user)},r=${clientNonce}`;
  const clientFirst = `n,,${bare}`;
  return {
    clientFirst,
    initial() {
      const mechanism = cstring("SCRAM-SHA-256");
      const data = Buffer.from(clientFirst, "utf8");
      const length = Buffer.alloc(4);
      length.writeInt32BE(data.length, 0);
      return packet("p", Buffer.concat([mechanism, length, data]));
    },
    final(serverFirst) {
      const salt = /(?:^|,)s=([^,]*)/.exec(serverFirst)?.[1];
      const rounds = Number(/(?:^|,)i=(\d+)/.exec(serverFirst)?.[1]);
      const nonce = /(?:^|,)r=([^,]*)/.exec(serverFirst)?.[1];
      if (!salt || !Number.isInteger(rounds) || rounds <= 0 || !nonce?.startsWith(clientNonce)) throw new Error("database authentication failed");
      const salted = pbkdf2Sync(password, Buffer.from(salt, "base64"), rounds, 32, "sha256");
      const clientKey = createHmac("sha256", salted).update("Client Key").digest();
      const withoutProof = `c=biws,r=${nonce}`;
      const auth = `${bare},${serverFirst},${withoutProof}`;
      const proof = xor(clientKey, createHmac("sha256", createHash("sha256").update(clientKey).digest()).update(auth).digest());
      const serverKey = createHmac("sha256", salted).update("Server Key").digest();
      const expected = createHmac("sha256", serverKey).update(auth).digest("base64");
      return { packet: packet("p", Buffer.from(`${withoutProof},p=${proof.toString("base64")}`, "utf8")), expected };
    },
  };
}

const SSL_MODES = new Set(["disable", "require", "verify-ca", "verify-full"]);

function decodePart(value) {
  try { return decodeURIComponent(value); } catch { throw new Error("database url is not postgresql"); }
}

function loopbackHost(host) {
  const name = String(host || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (name === "localhost" || name === "::1") return true;
  if (isIP(name) !== 4) return false;
  return Number(name.split(".")[0]) === 127;
}

function sslChoice(host, raw) {
  const given = String(raw ?? "").trim().toLowerCase();
  const sslmode = given || (loopbackHost(host) ? "disable" : "verify-full");
  if (!SSL_MODES.has(sslmode)) throw new Error("database sslmode is not supported");
  return {
    sslmode,
    ssl: sslmode !== "disable",
    rejectUnauthorized: sslmode === "verify-ca" || sslmode === "verify-full",
    checkHostname: sslmode === "verify-full",
  };
}

function leaked(message, secret) {
  return message.includes("postgresql://") || message.includes("postgres://") || (secret.length > 0 && message.includes(secret));
}

function scrub(error, secret) {
  if (!(error instanceof Error)) return Object.assign(new Error("database connection failed"), { fatal: true });
  if (!leaked(error.message, secret)) return error;
  const cleaned = new Error(error.sqlError ? "database error" : "database connection failed");
  if (error.sqlError) cleaned.sqlError = true;
  if (error.fatal) cleaned.fatal = true;
  return cleaned;
}

function statementError(text) {
  return Object.assign(new Error(text || "database error"), { sqlError: true });
}

/** Connection fields for a postgresql URL. The result includes the password; do not log it. */
export function parseUrl(text) {
  if (typeof text !== "string" || !text.trim()) throw new Error("database url is not postgresql");
  let url;
  try { url = new URL(text); } catch { throw new Error("database url is not postgresql"); }
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") throw new Error("database url is not postgresql");
  const host = url.hostname || "127.0.0.1";
  return {
    host,
    port: Number(url.port || 5432),
    user: decodePart(url.username),
    password: decodePart(url.password),
    database: decodePart(url.pathname.replace(/^\//, "")),
    ...sslChoice(host, url.searchParams.get("sslmode")),
  };
}

function writeBuffer(socket, body) {
  return new Promise((resolve, reject) => {
    if (socket.destroyed) {
      reject(new Error("database connection closed"));
      return;
    }
    socket.write(body, (error) => error ? reject(error) : resolve());
  });
}

function openSocket(target) {
  return new Promise((resolve, reject) => {
    const socket = netConnect({ host: target.host, port: target.port });
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(error instanceof Error ? error : new Error("database connection failed"));
    };
    const succeed = (ready) => {
      if (settled) return;
      settled = true;
      resolve(ready);
    };
    socket.once("error", fail);
    socket.once("connect", () => {
      socket.off("error", fail);
      if (!target.ssl) return succeed(socket);
      const request = Buffer.alloc(8);
      request.writeInt32BE(8, 0);
      request.writeInt32BE(SSL_REQUEST, 4);
      const onError = (error) => fail(error);
      socket.once("error", onError);
      socket.once("data", (chunk) => {
        socket.off("error", onError);
        if (chunk[0] !== 0x53) return fail(new Error("database server refused tls"));
        const secure = tlsConnect({
          socket,
          rejectUnauthorized: target.rejectUnauthorized,
          checkServerIdentity: target.checkHostname
            ? (_hostname, cert) => checkServerIdentity(target.host, cert)
            : () => undefined,
          ...(isIP(target.host) ? {} : { servername: target.host }),
        });
        const onSecureError = (error) => fail(error);
        secure.once("error", onSecureError);
        secure.once("secureConnect", () => {
          secure.off("error", onSecureError);
          succeed(secure);
        });
      });
      socket.write(request);
    });
  });
}

function queryQueue(execute) {
  let tail = Promise.resolve();
  let dead = null;
  const kill = () => {
    dead = dead ?? Object.assign(new Error("database connection closed"), { fatal: true });
    return dead;
  };
  const query = (sql) => {
    if (dead) return Promise.reject(dead);
    const run = tail.then(() => {
      if (dead) throw dead;
      return execute(sql);
    });
    tail = run.then(() => {}, (error) => {
      if (!error?.sqlError) kill();
    });
    return run;
  };
  return { query, kill };
}

/** Opens one connection and ensures the snapshot table. `query` returns rows of the last statement.
 * Calls share one socket and run in the order they were made. */
export async function connectPg(databaseUrl) {
  const target = parseUrl(databaseUrl);
  const secret = target.password;
  if (!target.user || !target.database) throw new Error("database url is missing a user or database");
  const socket = await openSocket(target).catch((error) => { throw scrub(error, secret); });
  const next = messages(socket);
  const lose = () => {
    if (!socket.destroyed) socket.destroy();
    return Object.assign(new Error("database connection closed"), { fatal: true });
  };
  try {
    await writeBuffer(socket, startup(target.user, target.database));
    const scram = scramClient(target.password, target.user);
    let expected = "";
    for (;;) {
      const message = await next();
      if (message.type === "error" || message.type === "end") throw lose();
      if (message.type === "E") throw scrub(statementError(errorText(message.body)), secret);
      if (message.type === "R") {
        const code = message.body.readInt32BE(0);
        if (code === 0) continue;
        if (code === 10) {
          await writeBuffer(socket, scram.initial());
          continue;
        }
        if (code === 11) {
          const step = scram.final(message.body.subarray(4).toString("utf8"));
          expected = step.expected;
          await writeBuffer(socket, step.packet);
          continue;
        }
        if (code === 12) {
          const signature = /(?:^|,)v=([^,]*)/.exec(message.body.subarray(4).toString("utf8"))?.[1];
          if (signature !== expected) throw new Error("database authentication failed");
          continue;
        }
        if (code === 3) {
          await writeBuffer(socket, packet("p", cstring(target.password)));
          continue;
        }
        throw new Error("database authentication method is not supported");
      }
      if (message.type === "Z") break;
    }
    const gate = queryQueue(async (sql) => {
      try {
        await writeBuffer(socket, packet("Q", cstring(sql)));
      } catch {
        throw lose();
      }
      let names = [];
      const rows = [];
      let failed = null;
      for (;;) {
        const message = await next();
        if (message.type === "error" || message.type === "end") throw lose();
        if (message.type === "E") {
          failed = scrub(statementError(errorText(message.body)), secret);
          continue;
        }
        if (message.type === "Z") {
          if (failed) throw failed;
          return rows;
        }
        try {
          if (message.type === "T") names = fields(message.body);
          else if (message.type === "D") rows.push(row(message.body, names));
        } catch {
          throw lose();
        }
      }
    });
    await gate.query("create table if not exists lingqitu_snapshot (id text primary key, doc jsonb not null)");
    return {
      query: gate.query,
      close: () => new Promise((resolve) => {
        gate.kill();
        if (socket.destroyed) return resolve();
        socket.once("close", () => resolve());
        socket.destroy();
      }),
    };
  } catch (error) {
    if (!socket.destroyed) socket.destroy();
    throw scrub(error, secret);
  }
}

export function quoteLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}
