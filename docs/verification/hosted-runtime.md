# The 灵启途 runtime: every harness turn through the US host

Plain hosted chat (`POST /api/chat` from the web app and the in-app note) is not this path. That turn is posted to Shenzhen, which runs the lk666 router and keeps the thread. This page is the desktop harness.

Every bot on the `lingqitu-us` engine runs its turn in this computer's harness
(tools, approval cards, @teammates, goal mode, follow-ups, pointing) and sends
each model call to the US host's `/v1/responses`, which calls OpenAI's
Responses API with `store: false`. A turn's calls also carry the host's
built-in tools (web search and image generation by default, file search when
vector stores are set); an image they make is attached to the turn's reply.
Shenzhen opens one task per turn and hands out one numbered pass per model
call, up to 64; the first usage report charges one turn, and a turn that never
reached the model is refunded when it settles. Background helper text (titles,
upkeep) runs on free helper tasks, capped per day and only while the account
has a balance, and never gets the built-in tools. On this harness, Shenzhen is never sent what
the person wrote. Desktop builds that still call `/v1/chat/completions` are
answered over the Responses API too, without image results. A video is not a
model call. The product default submits it on the Shenzhen process
(`POST /api/cloud/videos`, then `GET /api/cloud/videos/:id`) and does not call
this host. This host still accepts `POST /api/video` and `GET /api/video/:id`
as backup. The model id comes from `OPENAI_MODEL` (`gpt-6.1-sol`). Speech is not
one of the Responses tools this runtime sends. State stays in the JSON file
until `LINGQITU_PAY_DATABASE_URL` or `LINGQITU_US_DATABASE_URL` replaces it.

## Automated checks

```sh
pnpm exec vitest run server/drivers/lingqitu.test.ts server/routes/lingqitu-session.test.ts server/config.test.ts
node --test commercial/pass.test.mjs commercial/conversations.test.mjs commercial/pay/server.test.mjs commercial/us/server.test.mjs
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
  model, `store: false` and `hostedTools` `web_search` and `image_generation`,
  never the person's session or a pass.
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
