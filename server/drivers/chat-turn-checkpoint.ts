import { createHash } from "node:crypto";
import { mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../atomic.ts";

// Durable uncertainty only. No arguments, credentials, permissions or replayable requests.
export function chatCheckpoint(root: string, key: string) {
  const dir = join(root, "pending-chat-tools");
  const path = join(dir, createHash("sha256").update(key).digest("hex"));
  const recovering = !!statSync(path, { throwIfNoEntry: false });
  let outstanding = 0;
  let marked = false;
  return {
    get recovering() { return recovering || outstanding > 0; },
    begin() {
      outstanding++;
      if (marked) return;
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileAtomic(path, "pending", { mode: 0o600 });
      marked = true;
    },
    observed() { outstanding--; },
    finish() {
      if (marked && outstanding === 0) rmSync(path, { force: true });
    },
  };
}
