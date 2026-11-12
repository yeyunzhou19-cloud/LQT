/** Where an account server or the US runtime keeps its snapshot.
 * A state file path keeps the JSON file. A database URL keeps one jsonb row in PostgreSQL.
 * Setting both is refused, so a host never writes one and reads the other. The JSON file stays
 * the mode production runs until the operator points the process at the database. */

import { basename } from "node:path";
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

/** A snapshot store. `read` returns null when nothing has been written. */
export async function openSnapshot(env, side) {
  const url = env[DATABASE[side]];
  if (url) {
    const db = await connectPg(url);
    const id = quoteLiteral(side);
    return {
      async read() {
        const rows = await db.query(`select doc::text as doc from lingqitu_snapshot where id = ${id}`);
        return rows[0]?.doc ? JSON.parse(rows[0].doc) : null;
      },
      async write(data) {
        const doc = quoteLiteral(JSON.stringify(data));
        await db.query(`insert into lingqitu_snapshot (id, doc) values (${id}, ${doc}::jsonb) on conflict (id) do update set doc = excluded.doc`);
      },
      close: () => db.close(),
    };
  }
  const file = env[FILE[side]];
  return {
    read: async () => readState(file),
    write: async (data) => writeState(file, data),
    close: async () => {},
  };
}
