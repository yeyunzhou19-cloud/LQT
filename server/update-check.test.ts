import { readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { LINGQITU_DESKTOP_DOWNLOADS } from "../shared/lingqitu-service.ts";
import { createUpdateChecker, feedVersion, installKind, isNewerVersion, LATEST_RELEASE_URL } from "./update-check.ts";

const release = (version: string) =>
  ({ ok: true, status: 200, text: async () => `version: ${version}\nfiles:\n  - url: lingqitu-${version}-setup.exe\n` }) as Response;

describe("server update check", () => {
  it("reads the feed the desktop app is built to update from", () => {
    expect(LATEST_RELEASE_URL).toBe(`${LINGQITU_DESKTOP_DOWNLOADS}latest.yml`);
    const builder = readFileSync(join(import.meta.dirname, "..", "electron-builder.yml"), "utf8");
    expect(builder).toMatch(new RegExp(`^\\s+url: ${LINGQITU_DESKTOP_DOWNLOADS.replaceAll(".", "\\.")}$`, "m"));
  });

  it("takes the version from an electron-builder feed and nothing else", () => {
    expect(feedVersion("version: 0.1.93\npath: x.exe\n")).toBe("0.1.93");
    expect(feedVersion("version: '0.1.93'\n")).toBe("0.1.93");
    expect(feedVersion("files:\n  - version: 9.9.9\n")).toBeUndefined();
    expect(feedVersion("<html>not found</html>")).toBeUndefined();
  });

  it("tells how this server was installed", () => {
    const none = () => false;
    const root = ["", "srv", "lingqitu", "server"].join(sep);
    expect(installKind({ desktopManaged: true, managed: false, serverRoot: root, exists: () => true })).toBe("desktop");
    expect(installKind({ desktopManaged: false, managed: true, serverRoot: root, exists: () => true })).toBe("managed");
    expect(installKind({ desktopManaged: false, managed: false, serverRoot: root, exists: (path) => path === "/.dockerenv" })).toBe("docker");
    expect(installKind({ desktopManaged: false, managed: false, serverRoot: root, exists: (path) => path === "/run/.containerenv" })).toBe("podman");
    expect(installKind({
      desktopManaged: false, managed: false, exists: none,
      serverRoot: ["", "usr", "lib", "node_modules", "lingqitu", "dist-server"].join(sep),
    })).toBe("npm");
    expect(installKind({ desktopManaged: false, managed: false, serverRoot: root, exists: (path) => path === join(root, "..", ".git") })).toBe("git");
    expect(installKind({ desktopManaged: false, managed: false, serverRoot: root, exists: none })).toBe("unknown");
  });

  it("compares release versions numerically and never reports a malformed one", () => {
    expect(isNewerVersion("v0.1.93", "0.1.92")).toBe(true);
    expect(isNewerVersion("0.1.10", "0.1.9")).toBe(true);
    expect(isNewerVersion("v0.2.0", "0.1.99")).toBe(true);
    expect(isNewerVersion("v0.1.92", "0.1.92")).toBe(false);
    expect(isNewerVersion("v0.1.91", "0.1.92")).toBe(false);
    expect(isNewerVersion("nightly", "0.1.92")).toBe(false);
    expect(isNewerVersion("v0.1.93", "unknown")).toBe(false);
    expect(isNewerVersion("v0.1.93", "0.1.93-rc.1")).toBe(true);
    expect(isNewerVersion("v0.1.93-rc.2", "0.1.93-rc.1")).toBe(true);
    expect(isNewerVersion("v0.1.93-rc.10", "0.1.93-rc.9")).toBe(true);
    expect(isNewerVersion("v0.1.93-rc.1", "0.1.93")).toBe(false);
    expect(isNewerVersion("v0.1.93-rc.1", "0.1.93-rc.1")).toBe(false);
    expect(isNewerVersion("v0.1.93-rc.1.1", "0.1.93-rc.1")).toBe(true);
  });

  it("reports a newer release with the update command for this install", async () => {
    const fetch = vi.fn(async () => release("0.1.93"));
    const check = createUpdateChecker({ current: "0.1.92", install: "docker", fetch });
    expect(await check()).toEqual({
      current: "0.1.92",
      install: "docker",
      latest: "0.1.93",
      available: true,
      command: "docker compose pull lingqitu && docker compose up -d",
      restart: false,
    });
    expect(fetch).toHaveBeenCalledWith(LATEST_RELEASE_URL, expect.anything());
  });

  it("says up to date, and asks the feed at most once an hour", async () => {
    let now = 0;
    const fetch = vi.fn(async () => release("0.1.92"));
    const check = createUpdateChecker({ current: "0.1.92", install: "npm", fetch, now: () => now });
    expect(await check()).toMatchObject({ available: false, latest: "0.1.92", command: "npm install -g lingqitu@latest", restart: true });
    now = 59 * 60_000;
    await check();
    expect(fetch).toHaveBeenCalledTimes(1);
    now = 61 * 60_000;
    await check();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("does not look anything up for a desktop or hosted server", async () => {
    const fetch = vi.fn();
    for (const install of ["desktop", "managed"] as const) {
      expect(await createUpdateChecker({ current: "0.1.92", install, fetch })()).toEqual({ current: "0.1.92", install, available: false });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("fails clearly when the feed cannot be reached, and tries again next time", async () => {
    const fetch = vi.fn(async () => ({ ok: false, status: 403, text: async () => "" }) as Response);
    const check = createUpdateChecker({ current: "0.1.92", install: "git", fetch });
    await expect(check()).rejects.toThrow("The release feed answered 403");
    fetch.mockImplementation(async () => release("0.1.93"));
    expect(await check()).toMatchObject({ available: true, command: "git pull && pnpm install", restart: true });
  });
});
