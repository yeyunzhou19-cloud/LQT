/** Where an account server or the US runtime keeps its snapshot.
 * A state file path keeps the JSON file. A database URL keeps one jsonb row in PostgreSQL.
 * Setting both is refused, so a host never writes one and reads the other. The JSON file stays
 * the mode production runs until the operator points the process at the database.
 * A database host that is not loopback uses TLS and checks the server certificate unless the URL sets sslmode.
 * The password stays in the URL and is not copied into an error. */

import { mkdirSync } from "node:fs";
import { basename, dirname } from "node:path";
import { connectPg, quoteLiteral } from "./pg.mjs";
import { readState, writeState } from "./state.mjs";

const FILE = { pay: "LINGQITU_PAY_STATE", us: "LINGQITU_US_STATE" };
const DATABASE = { pay: "LINGQITU_PAY_DATABASE_URL", us: "LINGQITU_US_DATABASE_URL" };

/** True when `text` is a postgresql URL with a host, a user and a database name. The password is not checked. */
export function databaseUrlAllowed(text) {
  if (typeof text !== "string" || !text) return false;
  try {
    const url = new URL(text);
    return (url.protocol === "postgresql:" || url.protocol === "postgres:") && Boolean(url.hostname) && Boolean(url.username) && url.pathname.length > 1;
  } catch {
    return false;
  }
}

/** `file` is satisfied by exactly one usable backend. `database` is satisfied when the URL is absent,
 * and unusable when the URL is bad or when a file path is set beside it. */
export function stateSettings(env, side) {
  const file = String(env[FILE[side]] ?? "");
  const url = String(env[DATABASE[side]] ?? "");
  const one = Boolean(file) !== Boolean(url);
  return {
    file: one && Boolean(file || databaseUrlAllowed(url)),
    database: !url || (databaseUrlAllowed(url) && !file),
  };
}

/** The old account file belongs to the program this one replaced. Nothing here reads it. */
export function refusedStateFile(file) {
  return basename(String(file ?? "")) === "accounts.json";
}

function writerBusy() {
  return Object.assign(new Error("Another Pay instance owns this snapshot"), { code: "PAY_WRITER_BUSY" });
}

// Atomic rename replaces the JSON inode. Keep the lock on a stable sibling and
// let the OS release it on process death. Never unlink it during takeover.
async function lockFile(file) {
  const { DatabaseSync } = await import("node:sqlite");
  mkdirSync(dirname(file), { recursive: true });
  const lock = new DatabaseSync(`${file}.writer.sqlite`);
  try {
    lock.exec("BEGIN IMMEDIATE");
    return lock;
  } catch (error) {
    lock.close();
    if (error.errcode === 5) throw writerBusy();
    throw error;
  }
}

function sequenced(exclusive) {
  let closing;
  let tail = Promise.resolve();
  return {
    run(task) {
      if (closing && exclusive) return Promise.reject(new Error("Pay snapshot writer closed"));
      const result = tail.then(task);
      tail = result.then(() => {}, () => {});
      return result;
    },
    close(task) {
      if (!exclusive) return tail.then(task);
      return closing ??= tail.then(task);
    },
  };
}

/** A snapshot store. `read` returns null when nothing has been written.
 * Reads and writes on one store run one at a time, in call order, on the file and on the database.
 * A write replaces the whole snapshot. Pay servers must all use exclusivePay.
 * File mode requires a local filesystem with SQLite locking. Keep the sibling
 * .writer.sqlite in place. PostgreSQL requires a dedicated session (no
 * transaction pooling). Stop writers before offline migration or rollback. */
export async function openSnapshot(env, side, { exclusivePay = false } = {}) {
  if (exclusivePay && side !== "pay") throw new Error("Expected a Pay snapshot");
  const url = env[DATABASE[side]];
  if (url) {
    const db = await connectPg(url);
    const gate = sequenced(exclusivePay);
    if (exclusivePay) {
      try {
        // Session lock on the same dedicated connection that persists dispatch claims.
        const [row] = await db.query("select pg_try_advisory_lock(1280398336, 1) as acquired");
        if (row?.acquired !== "t") throw writerBusy();
      } catch (error) {
        await db.close();
        throw error;
      }
    }
    const id = quoteLiteral(side);
    return {
      read() {
        return gate.run(async () => {
          const rows = await db.query(`select doc::text as doc from lingqitu_snapshot where id = ${id}`);
          return rows[0]?.doc ? JSON.parse(rows[0].doc) : null;
        });
      },
      write(data) {
        return gate.run(async () => {
          const doc = quoteLiteral(JSON.stringify(data));
          await db.query(`insert into lingqitu_snapshot (id, doc) values (${id}, ${doc}::jsonb) on conflict (id) do update set doc = excluded.doc`);
        });
      },
      close: () => gate.close(() => db.close()),
    };
  }
  const file = env[FILE[side]];
  const lock = exclusivePay ? await lockFile(file) : null;
  const gate = sequenced(exclusivePay);
  return {
    read: () => gate.run(async () => readState(file)),
    write: (data) => gate.run(async () => { writeState(file, data); }),
    close: () => gate.close(() => lock?.close()),
  };
}
