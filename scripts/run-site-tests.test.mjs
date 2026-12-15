import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { discoverSiteTests, UNREGISTERED_SITE_TESTS } from "./run-site-tests.mjs";

const temporaryDirectories = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("site test discovery", () => {
  it("keeps previously unregistered files outside the existing acceptance suite", () => {
    const files = discoverSiteTests();
    expect(files).toContain("commercial/acceptance-1.0.test.mjs");
    expect(files).toContain("site/app-pay.test.mjs");
    expect(new Set(files).size).toBe(files.length);
    for (const excluded of UNREGISTERED_SITE_TESTS) expect(files).not.toContain(excluded);
  });

  it("discovers nested additions without another package.json registration", () => {
    const root = mkdtempSync(join(tmpdir(), "lingqitu-site-tests-"));
    temporaryDirectories.push(root);
    mkdirSync(join(root, "commercial", "nested"), { recursive: true });
    mkdirSync(join(root, "site"), { recursive: true });
    writeFileSync(join(root, "commercial", "nested", "new.test.mjs"), "");
    writeFileSync(join(root, "commercial", "nested", "ignored.mjs"), "");
    writeFileSync(join(root, "site", "app.test.mjs"), "");
    expect(discoverSiteTests(root)).toEqual(["commercial/nested/new.test.mjs", "site/app.test.mjs"]);
  });
});
