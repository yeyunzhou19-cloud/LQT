import { describe, expect, it } from "vitest";

import {
  checkSentinelInstall, launchdPlist, sentinelCommand, sentinelLaunchdPlist, sentinelServicePlan, sentinelSystemdService, sentinelSystemdTimer,
  sentinelUnitCommand, serviceCommand, servicePlan, shippedSentinelCli, systemdUnit, unstableInstallWarning, type ServiceSpec,
} from "./service-unit.ts";

const spec: ServiceSpec = {
  node: "/usr/bin/node",
  script: "/usr/lib/node_modules/lingqitu/cli.js",
  serveArgs: ["--port", "8799", "--data-dir", "/home/lingqitu/.lingqitu", "--domain", "lingqitu.example.com", "--no-pair"],
  dataDir: "/home/lingqitu/.lingqitu",
  user: "lingqitu",
  home: "/home/lingqitu",
  bindsLowPorts: true,
  label: "agentada",
};

describe("service units", () => {
  it("runs the same serve command, with strip-types only for a checkout", () => {
    expect(serviceCommand(spec)).toEqual(["/usr/bin/node", "/usr/lib/node_modules/lingqitu/cli.js", "serve", ...spec.serveArgs]);
    expect(serviceCommand({ ...spec, script: "/srv/lingqitu/server/lingqitu.ts" })[1]).toBe("--experimental-strip-types");
  });

  it("renders a systemd unit that restarts, runs as the user, and grants low ports only for --domain", () => {
    const unit = systemdUnit(spec);
    expect(unit).toContain("Description=lingqitu (agentada)");
    expect(unit).toContain("User=lingqitu");
    expect(unit).toContain("Environment=LINGQITU_DATA_DIR=/home/lingqitu/.lingqitu");
    expect(unit).toContain("ExecStart=/usr/bin/node /usr/lib/node_modules/lingqitu/cli.js serve --port 8799 --data-dir /home/lingqitu/.lingqitu --domain lingqitu.example.com --no-pair");
    expect(unit).toContain("Restart=always");
    expect(unit).toContain("AmbientCapabilities=CAP_NET_BIND_SERVICE");
    expect(unit).toContain("WantedBy=multi-user.target");
    const local = systemdUnit({ ...spec, bindsLowPorts: false, serveArgs: ["--port", "8799", "--data-dir", "/home/lingqitu/.lingqitu"] });
    expect(local).not.toContain("CAP_NET_BIND_SERVICE");
    expect(systemdUnit({ ...spec, dataDir: "/home/lingqitu/My Data", serveArgs: ["--data-dir", "/home/lingqitu/My Data"] })).toContain('ExecStart=/usr/bin/node /usr/lib/node_modules/lingqitu/cli.js serve --data-dir "/home/lingqitu/My Data"');
  });

  it("renders a launchd agent that keeps the server alive and logs under the data dir", () => {
    const plist = launchdPlist({ ...spec, home: "/Users/maus", dataDir: "/Users/maus/.lingqitu" });
    expect(plist).toContain("<string>com.lingqitu.serve</string>");
    expect(plist).toContain("<string>/usr/bin/node</string>");
    expect(plist).toContain("<string>serve</string>");
    expect(plist).toContain("<string>lingqitu.example.com</string>");
    expect(plist).toContain("<key>KeepAlive</key>");
    expect(plist).toContain("/Users/maus/.lingqitu/logs/service.log");
    expect(launchdPlist({ ...spec, serveArgs: ["--label", "a & b <c>"] })).toContain("<string>a &amp; b &lt;c&gt;</string>");
  });

  it("refuses to point a service at an npx cache, and knows where each platform's file goes", () => {
    expect(unstableInstallWarning("/home/lingqitu/.npm/_npx/abc123/node_modules/lingqitu/cli.js")).toMatch(/npm install -g lingqitu/);
    expect(unstableInstallWarning("/usr/lib/node_modules/lingqitu/cli.js")).toBeNull();
    const linux = servicePlan("linux", "/home/lingqitu/.lingqitu");
    expect(linux?.installed).toBe("/etc/systemd/system/lingqitu.service");
    expect(linux?.activate.join("\n")).toContain("systemctl enable --now lingqitu");
    const mac = servicePlan("darwin", "/Users/maus/.lingqitu", "/Users/maus");
    expect(mac?.installed).toBe("/Users/maus/Library/LaunchAgents/com.lingqitu.serve.plist");
    expect(mac?.activate.join("\n")).toContain("launchctl bootstrap gui/$(id -u)");
    expect(servicePlan("win32", "C:\\x")).toBeNull();
  });

  it("renders Sentinel as a launchd agent on an interval, under its own label, logging outside the data dir", () => {
    const out = "/Users/maus/Library/Application Support/lingqitu-sentinel";
    const sentinel = { node: "/usr/bin/node", script: "/usr/lib/node_modules/lingqitu/cli.js", dataDir: "/Users/maus/.lingqitu", home: "/Users/maus", out };
    expect(sentinelCommand(sentinel)).toEqual(["/usr/bin/node", "/usr/lib/node_modules/lingqitu/cli.js", "sentinel", "--once", "--data-dir", "/Users/maus/.lingqitu", "--out", out]);
    expect(sentinelCommand({ ...sentinel, script: "/srv/lingqitu/server/lingqitu.ts" })[1]).toBe("--experimental-strip-types");
    const plist = sentinelLaunchdPlist(sentinel);
    expect(plist).toContain("<string>com.lingqitu.sentinel</string>");
    expect(plist).toContain("<key>StartInterval</key>\n\t<integer>120</integer>");
    expect(plist).toContain("<string>sentinel</string>");
    expect(plist).not.toContain("KeepAlive");
    expect(plist).toContain(`<string>${out}/sentinel.log</string>`);
    expect(plist).not.toContain(".lingqitu/logs");
    const mac = sentinelServicePlan("darwin", out, "/Users/maus");
    expect(mac?.files).toEqual([{ name: "com.lingqitu.sentinel.plist", installed: "/Users/maus/Library/LaunchAgents/com.lingqitu.sentinel.plist" }]);
    // a path with a space is one argument in the printed commands
    expect(mac?.activate[0]).toBe("mkdir -p /Users/maus/Library/LaunchAgents && cp '/Users/maus/Library/Application Support/lingqitu-sentinel/com.lingqitu.sentinel.plist' /Users/maus/Library/LaunchAgents/com.lingqitu.sentinel.plist");
    expect(mac?.deactivate[0]).toBe("launchctl bootout gui/$(id -u)/com.lingqitu.sentinel");
  });

  it("renders Sentinel as a systemd user timer, with no root", () => {
    const sentinel = { node: "/usr/bin/node", script: "/usr/lib/node_modules/lingqitu/cli.js", dataDir: "/home/lingqitu/My Data", home: "/home/lingqitu", out: "/home/lingqitu/.local/state/lingqitu-sentinel" };
    const unit = sentinelSystemdService(sentinel);
    expect(unit).toContain("Type=oneshot");
    expect(unit).toContain('ExecStart=/usr/bin/node /usr/lib/node_modules/lingqitu/cli.js sentinel --once --data-dir "/home/lingqitu/My Data" --out /home/lingqitu/.local/state/lingqitu-sentinel');
    expect(unit).not.toContain("User=");
    expect(sentinelSystemdTimer()).toContain("OnUnitActiveSec=120s");
    expect(sentinelSystemdTimer()).toContain("WantedBy=timers.target");
    const linux = sentinelServicePlan("linux", sentinel.out, "/home/lingqitu");
    expect(linux?.files.map((file) => file.installed)).toEqual(["/home/lingqitu/.config/systemd/user/lingqitu-sentinel.service", "/home/lingqitu/.config/systemd/user/lingqitu-sentinel.timer"]);
    expect(linux?.activate[0]).toContain("cp /home/lingqitu/.local/state/lingqitu-sentinel/lingqitu-sentinel.service");
    expect(linux?.activate.join("\n")).toContain("systemctl --user enable --now lingqitu-sentinel.timer");
    expect(linux?.activate.join("\n")).not.toContain("sudo");
    expect(sentinelServicePlan("win32", "C:\\x")).toBeNull();
  });

  it("finds the CLI the installed desktop app ships, and runs it as Node", () => {
    const app = "/Applications/lingqitu.app/Contents";
    const present = new Set([`${app}/MacOS/lingqitu`, `${app}/Resources/server/lingqitu.js`]);
    expect(shippedSentinelCli("darwin", "/Users/maus", (path) => present.has(path))).toEqual({ node: `${app}/MacOS/lingqitu`, script: `${app}/Resources/server/lingqitu.js` });
    const user = "/Users/maus/Applications/lingqitu.app/Contents";
    expect(shippedSentinelCli("darwin", "/Users/maus", (path) => path.startsWith(user))?.script).toBe(`${user}/Resources/server/lingqitu.js`);
    expect(shippedSentinelCli("linux", "/home/lingqitu", (path) => path.startsWith("/opt/lingqitu/"))).toEqual({ node: "/opt/lingqitu/lingqitu", script: "/opt/lingqitu/resources/server/lingqitu.js" });
    // an app with its script missing, or one released before Sentinel, is no CLI for it
    expect(shippedSentinelCli("darwin", "/Users/maus", (path) => path.endsWith("MacOS/lingqitu"))).toBeNull();
    expect(shippedSentinelCli("darwin", "/Users/maus", (path) => present.has(path), () => false)).toBeNull();
    expect(shippedSentinelCli("win32", "C:\\Users\\lingqitu", () => true)).toBeNull();

    const spec = { node: `${app}/MacOS/lingqitu`, script: `${app}/Resources/server/lingqitu.js`, dataDir: "/Users/maus/.lingqitu", home: "/Users/maus", out: "/tmp/s", electronRunAsNode: true };
    expect(sentinelLaunchdPlist(spec)).toContain("<key>ELECTRON_RUN_AS_NODE</key>\n\t\t<string>1</string>");
    expect(sentinelSystemdService(spec)).toContain("Environment=ELECTRON_RUN_AS_NODE=1");
    expect(sentinelLaunchdPlist({ ...spec, electronRunAsNode: false })).not.toContain("ELECTRON_RUN_AS_NODE");
  });

  it("keeps every path one quoted value in the systemd unit, and refuses one no unit can hold", () => {
    const spec = { node: "/usr/bin/node", script: "/srv/lingqitu/cli.js", dataDir: "/home/lingqitu/100% $HOME\\", home: "/home/my lingqitu", out: "/home/my lingqitu/.local/state/lingqitu-sentinel" };
    const unit = sentinelSystemdService(spec);
    expect(unit).toContain('Environment="HOME=/home/my lingqitu"');
    // % is no specifier, $ no variable, and the trailing backslash no continuation
    expect(unit).toContain('"/home/lingqitu/100%% $$HOME\\\\"');
    expect(sentinelUnitCommand(unit)).toEqual({ node: "/usr/bin/node", script: "/srv/lingqitu/cli.js" });
    expect(sentinelUnitCommand(sentinelSystemdService({ ...spec, script: "/srv/100% $x/cli.js" }))?.script).toBe("/srv/100% $x/cli.js");
    for (const bad of ["/home/lingqitu\n[Service]\nExecStartPre=/bin/true", "/home/lingqitu\r", "/home/\0maus"]) {
      expect(() => sentinelSystemdService({ ...spec, home: bad })).toThrow(/line break or NUL/);
      expect(() => sentinelLaunchdPlist({ ...spec, dataDir: bad })).toThrow(/line break or NUL/);
    }
  });

  it("reads back what an installed unit runs, and calls it stale when either path is gone", () => {
    const spec = { node: "/opt/node & co/bin/node", script: "/srv/lingqitu/cli.js", dataDir: "/home/lingqitu/My Data", home: "/home/lingqitu", out: "/home/lingqitu/.local/state/lingqitu-sentinel" };
    expect(sentinelUnitCommand(sentinelLaunchdPlist(spec))).toEqual({ node: "/opt/node & co/bin/node", script: "/srv/lingqitu/cli.js" });
    expect(sentinelUnitCommand(sentinelSystemdService(spec))).toEqual({ node: "/opt/node & co/bin/node", script: "/srv/lingqitu/cli.js" });
    expect(sentinelUnitCommand("[Service]\nType=oneshot\n")).toBeNull();

    const unit = "/home/lingqitu/.config/systemd/user/lingqitu-sentinel.service";
    const timer = "/home/lingqitu/.config/systemd/user/lingqitu-sentinel.timer";
    const files = new Map([[unit, sentinelSystemdService(spec)]]);
    const fs = (present: string[]) => ({ exists: (path: string) => files.has(path) || present.includes(path), read: (path: string) => files.get(path)! });
    expect(checkSentinelInstall("linux", "/home/lingqitu", fs([spec.node, spec.script, timer]))).toMatchObject({ status: "ok", unit });
    expect(checkSentinelInstall("linux", "/home/lingqitu", fs([spec.node, timer]))).toMatchObject({ status: "stale", missing: ["/srv/lingqitu/cli.js"] });
    // the service without its timer never runs
    expect(checkSentinelInstall("linux", "/home/lingqitu", fs([spec.node, spec.script]))).toMatchObject({ status: "stale", missing: [timer] });
    expect(checkSentinelInstall("darwin", "/Users/maus", fs([]))).toEqual({ status: "not_installed", unit: "/Users/maus/Library/LaunchAgents/com.lingqitu.sentinel.plist" });
    files.set(unit, "garbage");
    expect(checkSentinelInstall("linux", "/home/lingqitu", fs([]))).toEqual({ status: "unreadable", unit });
    expect(checkSentinelInstall("win32", "C:\\Users\\lingqitu", fs([]))).toEqual({ status: "unsupported" });
  });
});
