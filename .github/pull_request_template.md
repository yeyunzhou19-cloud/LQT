<!--
Please read CONTRIBUTING.md first — it's short. One concern per PR;
big changes should have an issue agreeing on the approach before code.
-->

## What changed

## Why

## How it was verified

<!-- commands run, platforms tested on, what you clicked through -->

## Screenshots (UI changes)

UI changes require real before and after screenshots for each affected view in light and dark modes at 1920×1080. Include both commit SHAs and reproduction steps. Remove sensitive data and include a recording for motion changes. No generated mockups.

| View and theme | Before | After |
| --- | --- | --- |
| | | |

## Checklist

- [ ] `pnpm typecheck` and `pnpm test` pass locally
- [ ] Server behavior changes come with tests (see CONTRIBUTING.md → Tests)
- [ ] No `dist-server/` edits (it's build output)
- [ ] macOS-only code is platform-gated; no `shell: true` / cmd.exe string-building
- [ ] No secrets in logs, responses, events, or argv
