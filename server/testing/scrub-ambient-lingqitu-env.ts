// Side-effect import that scrubs ambient LINGQITU env before a module snapshots it (scripts/mcp-server.ts reads
// LINGQITU_URL / LINGQITU_PORT at evaluation). Import order is the contract: keep it above the module under test.
import { isAmbientLingqituKey } from "./lingqitu-env.ts";

for (const key of Object.keys(process.env)) {
  if (isAmbientLingqituKey(key)) delete process.env[key];
}
