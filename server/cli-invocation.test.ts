import { describe, expect, it } from "vitest";

import { cliCommand, cliPrefix } from "./cli-invocation.ts";

describe("cliPrefix", () => {
  it("prints commands the way the CLI was started", () => {
    expect(cliPrefix({}, "/home/me/.npm/_npx/1a2b/node_modules/lingqitu/dist-server/lingqitu.js")).toBe("npx lingqitu");
    expect(cliPrefix({ npm_command: "exec" }, "/repo/node_modules/vitest/vitest.mjs"), "another tool run by npx").toBe("lingqitu");
    expect(cliPrefix({ npm_lifecycle_event: "lingqitu" }, "/repo/server/lingqitu.ts")).toBe("pnpm lingqitu");
    expect(cliPrefix({ LINGQITU_CLI_PREFIX: "docker compose exec lingqitu lingqitu" }, "/app/dist-server/lingqitu.js")).toBe("docker compose exec lingqitu lingqitu");
    expect(cliPrefix({}, "/usr/lib/node_modules/lingqitu/dist-server/lingqitu.js")).toBe("lingqitu");
    expect(cliCommand("pair", {}, "C:\\Users\\me\\AppData\\Local\\npm-cache\\_npx\\9\\node_modules\\lingqitu\\x.js")).toBe("npx lingqitu pair");
  });
});
