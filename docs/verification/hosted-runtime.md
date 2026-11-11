# The 灵启途 runtime: every turn through the US host

Every bot on the `lingqitu-us` engine runs its turn in this computer's harness
(tools, approval cards, @teammates, goal mode, follow-ups, pointing) and sends
each model call to the US host's `/v1/chat/completions`. Shenzhen opens one
task per turn and hands out one numbered pass per model call; the first usage
report charges one turn, and a turn that never reached the model is refunded
when it settles. Background helper text (titles, upkeep) runs on free helper
tasks, capped per day and only while the account has a balance. Shenzhen is
never sent what the person wrote.

## Automated checks

```sh
pnpm exec vitest run server/drivers/lingqitu.test.ts server/routes/lingqitu-session.test.ts server/config.test.ts
node --test commercial/pass.test.mjs commercial/pay/server.test.mjs commercial/us/server.test.mjs
```

## End to end, offline

Terminal 1, Shenzhen on 127.0.0.1:8787 and the US host on 127.0.0.1:8788 with a
loopback stand-in for OpenAI, one account holding three turns:

```sh
node scripts/testing/lingqitu-local-runtime.mjs
```

It prints `session` (the account's token) and `upstreamCalls`, a URL that lists
what the stand-in received.

Terminal 2, a fixture whose `lingqitu-us` engine uses those local endpoints:

```sh
node --experimental-strip-types scripts/control-lingqitu.ts launch --lingqitu-local
```

Terminal 3:

```sh
curl -s http://127.0.0.1:PORT/api/instances    # lingqitu-us: unavailable, 请先在灵启途登录。
curl -s -X PUT http://127.0.0.1:PORT/api/lingqitu/session \
  -H 'content-type: application/json' -d '{"token":"SESSION"}'
pnpm control:lingqitu new-bot --name Probe --url http://127.0.0.1:PORT
pnpm control:lingqitu set-model --bot BOT_ID --instance lingqitu-us --model lingqitu-us --url http://127.0.0.1:PORT
pnpm control:lingqitu send --bot BOT_ID --text "帮我看看今天有什么要做的" --url http://127.0.0.1:PORT
pnpm control:lingqitu wait --bot BOT_ID --timeout 60 --url http://127.0.0.1:PORT
pnpm control:lingqitu messages --bot BOT_ID --limit 10 --url http://127.0.0.1:PORT
curl -s http://127.0.0.1:8787/api/board -H "authorization: Bearer SESSION"
curl -s UPSTREAM_CALLS
```

Expect:

- The stand-in's first streamed call carries the harness's tools and asks for a
  tool that does not exist; the turn's second call answers `你好，我是灵启途。`.
  `wait` reports `failed` because of that failed tool step, by design.
- `upstreamCalls` lists two calls, both with the US host's key and its fixed
  model, never the person's session or a pass.
- The board shows one task titled `对话`, `done`, and `turns` one lower: two
  model calls, one turn.
- Two more sends: the second ends with `额度已用完。` and the stand-in receives
  no call for it.
- `DELETE /api/lingqitu/session` makes `lingqitu-us` unavailable again.

Stop terminals 1 and 2 with Ctrl-C; each removes only its own temporary folder.

## Not covered

The desktop app handing its session over at sign-in and at start
(`src/lib/lingqitu-chat.ts`) is not driven here; check it by hand in a packaged
build by signing in and reading `GET /api/lingqitu/session`.
