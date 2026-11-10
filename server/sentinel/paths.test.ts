import { describe, expect, it } from "vitest";

import { defaultSentinelOut, isInside } from "./paths.ts";

describe("sentinel paths", () => {
  it("keeps Sentinel's files in the platform's state folder, outside the data dir", () => {
    expect(defaultSentinelOut("/Users/maus/.lingqitu", "darwin", "/Users/maus", {})).toBe("/Users/maus/Library/Application Support/lingqitu-sentinel");
    expect(defaultSentinelOut("/home/lingqitu/.lingqitu", "linux", "/home/lingqitu", {})).toBe("/home/lingqitu/.local/state/lingqitu-sentinel");
    expect(defaultSentinelOut("/home/lingqitu/.lingqitu", "linux", "/home/lingqitu", { XDG_STATE_HOME: "/var/state/lingqitu" })).toBe("/var/state/lingqitu/lingqitu-sentinel");
    // a relative XDG_STATE_HOME is invalid by the spec and ignored
    expect(defaultSentinelOut("/home/lingqitu/.lingqitu", "linux", "/home/lingqitu", { XDG_STATE_HOME: "state" })).toBe("/home/lingqitu/.local/state/lingqitu-sentinel");
    expect(defaultSentinelOut("C:\\Users\\lingqitu\\.lingqitu", "win32", "C:\\Users\\lingqitu", { LOCALAPPDATA: "D:\\Local" })).toBe("D:\\Local\\lingqitu-sentinel");
  });

  it("gives any other data dir its own subfolder, the same one every time", () => {
    const other = defaultSentinelOut("/srv/lingqitu-data", "linux", "/home/lingqitu", {});
    expect(other).toMatch(/^\/home\/lingqitu\/\.local\/state\/lingqitu-sentinel\/data-[0-9a-f]{12}$/);
    expect(defaultSentinelOut("/srv/lingqitu-data", "linux", "/home/lingqitu", {})).toBe(other);
    expect(defaultSentinelOut("/srv/lingqitu-data-2", "linux", "/home/lingqitu", {})).not.toBe(other);
  });

  it("knows when a folder is inside another", () => {
    expect(isInside("/d/lingqitu/sentinel", "/d/lingqitu", "linux")).toBe(true);
    expect(isInside("/d/lingqitu", "/d/lingqitu", "linux")).toBe(true);
    expect(isInside("/d/lingqitu-sentinel", "/d/lingqitu", "linux")).toBe(false);
    expect(isInside("/d", "/d/lingqitu", "linux")).toBe(false);
    expect(isInside("C:\\d\\lingqitu\\x", "C:\\d\\lingqitu", "win32")).toBe(true);
  });
});
