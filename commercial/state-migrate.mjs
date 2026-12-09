/** Copies one host's snapshot between its JSON file and its database.
 * `import` reads the file and writes the database, and refuses when the database already has a snapshot.
 * `export` reads the database and writes the file, which is the rollback copy.
 * `/opt/lingqitu-pay/data/accounts.json` is the previous program's account file. This script refuses that name
 * and never reads it. Run it with both the state path and the database URL set; the server itself refuses to
 * start while both are set.
 *
 *   node commercial/state-migrate.mjs <pay|us> <import|export> */

import { readState, writeState } from "./state.mjs";
import { openSnapshot, refusedStateFile } from "./store.mjs";

const FILE = { pay: "LINGQITU_PAY_STATE", us: "LINGQITU_US_STATE" };
const URL = { pay: "LINGQITU_PAY_DATABASE_URL", us: "LINGQITU_US_DATABASE_URL" };
const SHAPE = {
  pay: (doc) => Array.isArray(doc?.users) && Array.isArray(doc?.usersById) && Array.isArray(doc?.tasks),
  us: (doc) => Array.isArray(doc?.spent) && Array.isArray(doc?.outbox),
};

async function database(side, env) {
  return openSnapshot({ [URL[side]]: env[URL[side]] }, side);
}

/** File to database. Throws when the file is the old account file, is not a snapshot, or the database is not empty. */
export async function importSnapshot(side, env) {
  const file = env[FILE[side]];
  if (!file || !env[URL[side]]) throw new Error("import needs the state file and the database url");
  if (refusedStateFile(file)) throw new Error("refusing to read accounts.json");
  const doc = readState(file);
  if (!SHAPE[side]?.(doc)) throw new Error("state file is not a lingqitu snapshot");
  const store = await database(side, env);
  try {
    if (await store.read()) throw new Error("database already has a snapshot");
    await store.write(doc);
  } finally {
    await store.close();
  }
}

/** Database to file, so a host can go back to the JSON file. Refuses the old account file name. */
export async function exportSnapshot(side, env) {
  const file = env[FILE[side]];
  if (!file || !env[URL[side]]) throw new Error("export needs the state file and the database url");
  if (refusedStateFile(file)) throw new Error("refusing to write accounts.json");
  const store = await database(side, env);
  try {
    const doc = await store.read();
    if (!SHAPE[side]?.(doc)) throw new Error("database has no snapshot");
    writeState(file, doc);
  } finally {
    await store.close();
  }
}

if (process.argv[1] && process.argv[1].endsWith("state-migrate.mjs")) {
  const [side, direction] = process.argv.slice(2);
  const run = direction === "import" ? importSnapshot : direction === "export" ? exportSnapshot : null;
  if (!run || (side !== "pay" && side !== "us")) {
    process.stderr.write("usage: node commercial/state-migrate.mjs <pay|us> <import|export>\n");
    process.exit(2);
  }
  run(side, process.env).then(() => {
    process.stdout.write(`${direction} ${side} ok\n`);
  }, (error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "migration failed"}\n`);
    process.exit(1);
  });
}
