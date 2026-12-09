---
name: windows-release
description: Build and verify the Windows desktop build (NSIS installer + latest.yml) for the canonical lingqitu release. Use when cutting a release, shipping a new version to Windows users, or when a Windows user reports they are stuck on an old version. Windows only — does not cover the macOS dmg/notarization flow.
---

# Windows release

Ships `lingqitu-<version>-setup.exe` and its update feed to
`https://downloads.vgyryo.com/desktop/`, which serves the `desktop/` prefix of the
Shenzhen OSS bucket `yryo-desktop-releases-1022983831283838`. The source
repository is private, so its GitHub releases are not reachable by users.

**Scope: Windows only.** The macOS build is a separate flow (dmg + notarytool +
staple) that must run on a Mac. This skill never touches mac artifacts — but see
[Every release ships both](#every-release-ships-both) before you finish.

## Preconditions

- **Run on Windows.** NSIS packaging from macOS needs Wine; don't.
- **Node 24+** (`package.json` `engines`). Node 23 builds fine but pnpm warns on
  every step and CI runs 24 — don't debug a runtime oddity on the wrong major.
- **pnpm** via `corepack pnpm`. If `corepack enable` fails with EPERM (no admin),
  drop a `pnpm.cmd` shim containing `@echo off` / `corepack pnpm %*` somewhere on
  PATH — `package:win` chains `pnpm build && …` and needs bare `pnpm` to resolve.

## 1. Version

Bump `version` in `package.json` and tag that commit `v<version>`. It becomes
the version electron-updater compares against.

## 2. Build

```powershell
pnpm install
pnpm typecheck
pnpm package:win
```

`package:win` deliberately omits `build:speech` — the dictation helper is a signed
macOS Swift binary and has no Windows counterpart.

Output in `release/`:

| File | Purpose |
|---|---|
| `lingqitu-<version>-setup.exe` | the installer |
| `latest.yml` | **the update feed** — see step 4 |
| `lingqitu-<version>-setup.exe.blockmap` | differential updates |
| `lingqitu-<version>-x64.zip` | portable, not used by the updater |

## 3. Verify before uploading

Three things silently produce a broken app if wrong. Check all three:

```powershell
Test-Path release\win-unpacked\resources\server\index.js   # harness server
Test-Path release\win-unpacked\resources\ui\index.html     # built UI
Get-Content release\win-unpacked\resources\app-update.yml  # feed config
```

- Missing `server/index.js` → `utilityProcess.fork` fails → the 🐭 "Couldn't start
  the bot server" page.
- Missing `ui/index.html` → server has nothing to serve → black window.
- `app-update.yml` must say `provider: generic` and
  `url: https://downloads.vgyryo.com/desktop/` and, while the
  build is unsigned, **must not contain `publisherName`** — electron-updater would
  reject every update as untrusted.

Then smoke-test the installer itself. Run it, and confirm:

1. It installs per-user with no UAC prompt and launches.
2. The chat window renders (not the error page). Server logs land in
   `%APPDATA%\lingqitu\logs\server.log`.
3. The model picker lists at least one provider — this exercises the `.cmd`-shim
   resolution in `server/procs.ts`, which only ever runs for real on Windows.
4. No update popup appears on launch. Background check failures are silent by
   design; a popup here means that regressed.

## 4. Publish

Upload with `ossutil` (v2) under a RAM user that may only write `desktop/*`.
Its AccessKey is entered on this machine with `ossutil config`; never paste it
into a chat or a command line. Upload `latest.yml` **last**, so no installed app
sees a feed whose installer is not there yet, and mark the feed and the stable
copy uncacheable so the CDN or browser never serves a stale one:

```powershell
$b = "oss://yryo-desktop-releases-1022983831283838/desktop"
Copy-Item release/lingqitu-<version>-setup.exe release/lingqitu-setup.exe
ossutil cp release/lingqitu-<version>-setup.exe "$b/"
ossutil cp release/lingqitu-<version>-setup.exe.blockmap "$b/"
ossutil cp release/lingqitu-setup.exe "$b/" -f --cache-control no-cache
ossutil cp release/latest.yml "$b/" -f --cache-control no-cache
```

Then confirm, from a machine that is not logged in to anything:

```powershell
curl.exe -sI https://downloads.vgyryo.com/desktop/latest.yml          # 200
curl.exe -s  https://downloads.vgyryo.com/desktop/latest.yml          # version: <version>
curl.exe -sI https://downloads.vgyryo.com/desktop/lingqitu-<version>-setup.exe  # 200
```

Never replace the bytes of an already-published versioned file; only
`latest.yml` and `lingqitu-setup.exe` are overwritten.

Both names are required, for different consumers:

- **`lingqitu-<version>-setup.exe`** is what `latest.yml` references by name and
  sha512. The auto-updater downloads exactly this.
- **`lingqitu-setup.exe`** is a byte-identical copy that gives the README's
  download button a stable URL. This
  mirrors `lingqitu.dmg` sitting beside `lingqitu-<version>.dmg`.

### latest.yml is not optional

Without it every installed Windows app 404s on check and stays on its version
forever. It is generated by `package:win` even under `--publish never`.

**Never hand-edit it or carry one forward from a previous build.** It pins the
installer's sha512; a mismatch makes the updater download and then reject the
update, which looks like "updates silently do nothing".

## Every release ships both

A version that exists on macOS but not on Windows is a Windows user stuck on
old code with no signal that anything is wrong — the updater reports "up to date"
because `latest.yml` still describes the older build.

So: **whenever a new version goes out, this flow runs too.** If Windows can't ship
for some reason, don't publish the mac-only release under a new version tag either
— or accept that Windows is knowingly frozen and say so in the release notes.

Because the two builds must run on two machines, the tagged commit is the join
point: both build from it and upload into the same `desktop/` prefix.

## Known: the build is unsigned

No certificate is configured, so SmartScreen shows "unknown publisher" and users
click **More info → Run anyway**. The README documents this. Auto-update still
works *because* it's unsigned (no `publisherName` to verify against).

If signing is added later, it goes under `win.signtoolOptions` or
`win.azureSignOptions` in `electron-builder.yml` — electron-builder 26 nests these;
there is no top-level `win.certificateFile`. Once signed, keep the certificate
subject stable forever, or list both old and new in `publisherName`; changing it
strands every already-installed user.
