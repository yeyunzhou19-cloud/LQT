# The 灵启途 runtime: harness turns on the domestic model API

Plain hosted chat (`POST /api/chat` from the web app and the in-app note) is not this path. That turn is posted to Shenzhen, which runs the lk666 router and keeps the thread. This page is the desktop harness.

Every bot on the `lingqitu-us` engine runs its turn in this computer's harness
(tools, approval cards, @teammates, goal mode, follow-ups, pointing). Each model
call is `POST /api/cloud/harness` on Shenzhen, with the person's session and a
pass. Shenzhen then calls the company domestic API: `https://api.lk888.ai`,
then `https://api.lk666.ai`. The preferred model is catalog id `op-5-5` (display
name OP-5.5) on POST `/v1/messages`. A failed call tries the next domestic
model, then the other domestic host. It does not call the US host or OpenAI.
Auto-route omits the model name. A paid account can select OP-5.5 in the model
menu, and the name is shown only for that manual pick. Screenshots and tool
calls travel with the same call. There is no domestic `/v1/computer-use` route;
a screen step is `POST /api/cloud/screen` with the screenshot and the pass.
Shenzhen sends that picture plus a `computer_action` tool, and the desktop
performs the action.

Shenzhen opens one task per turn and hands out one numbered pass per model
call, up to 64. The company key is `LINGQITU_LK666_KEY`, or `LK666_API_KEY` when
that is empty, and stays in the Shenzhen process. The desktop does not read it.
A settle with `reached: true` charges one turn after a domestic call succeeded.
A turn that never reached the model is refunded when it settles. The task body
stays empty. Background helper text (titles, upkeep) runs on free helper tasks,
capped per day and only while the account has a balance. A video
is not a model call. The product default submits it on the Shenzhen process
(`POST /api/cloud/videos`, then `GET /api/cloud/videos/:id`) and does not call
the US host. That host still accepts its older routes as backup and is not the
default. State stays in the JSON file until `LINGQITU_PAY_DATABASE_URL` or
`LINGQITU_US_DATABASE_URL` replaces it.

## Automated checks

```sh
pnpm exec vitest run server/drivers/lingqitu.test.ts server/routes/lingqitu-session.test.ts server/config.test.ts
node --test commercial/pass.test.mjs commercial/conversations.test.mjs commercial/pay/server.test.mjs commercial/lk666-chat.test.mjs commercial/lk666-route.test.mjs commercial/lk666-desktop.test.mjs commercial/us/server.test.mjs
```

## End to end, offline

Terminal 1, Shenzhen on 127.0.0.1:8787, the US host on 127.0.0.1:8788 left
unused, and a loopback stand-in for the domestic model API. One account holds
three turns. No real key is used.

```sh
node scripts/testing/lingqitu-local-runtime.mjs
```

It prints `session` (the account's token) and `upstreamCalls`. The fixture
company key stays in that Shenzhen process. Do not pass it to the desktop.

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

- The stand-in's first call is POST `/v1/messages` for `op-5-5` and asks for a
  tool that does not exist; the turn's second call answers `你好，我是灵启途。`.
  `wait` reports `failed` because of that failed tool step, by design.
- `upstreamCalls` lists those calls on the domestic stand-in. The bearer is the
  fixture company key held by Shenzhen, never the person's session or a pass.
  The desktop's own calls are to Shenzhen and carry the session and the pass.
  No call goes to the US host or to OpenAI.
- The board shows one task titled `对话`, `done`, and `turns` one lower: two
  model calls, one turn.
- Three more sends: the third ends with `额度用完了，这次没有扣额度。` and the
  stand-in receives no call for it.
- `DELETE /api/lingqitu/session` makes `lingqitu-us` unavailable again.

Stop terminals 1 and 2 with Ctrl-C; each removes only its own temporary folder.

## Not covered

The desktop app handing its session over at sign-in and at start
(`src/lib/lingqitu-chat.ts`) is not driven here; check it by hand in a packaged
build by signing in and reading `GET /api/lingqitu/session`.
