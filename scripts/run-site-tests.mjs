import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));

// These files were not registered in test:site before discovery was centralized.
// Admit them individually after running and classifying them; discovery alone
// must not silently change the acceptance suite's scope.
export const UNREGISTERED_SITE_TESTS = new Set([
  "commercial/domestic-computer.test.mjs",
  "commercial/nod.test.mjs",
  "commercial/task-state.test.mjs",
  "commercial/us/computer-use.test.mjs",
  "commercial/us/routines.test.mjs",
  "site/own-engine.test.mjs",
]);

function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

export function discoverSiteTests(root = repositoryRoot) {
  return ["commercial", "site"]
    .flatMap((area) => walk(join(root, area)))
    .map((path) => relative(root, path).split("\\").join("/"))
    .filter((path) => path.endsWith(".test.mjs") && !UNREGISTERED_SITE_TESTS.has(path))
    .sort();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const child = spawn(process.execPath, ["--test", ...discoverSiteTests()], { stdio: "inherit" });
  child.on("error", (error) => {
    console.error(error);
    process.exitCode = 1;
  });
  child.on("exit", (code) => {
    process.exitCode = code ?? 1;
  });
}
