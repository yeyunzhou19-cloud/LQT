# lingqitu documentation

A Next.js 16 + Fumadocs app for the open-source desktop app's documentation. Content lives in `content/docs`; the repository's top-level `docs` folder remains available for implementation notes and detailed platform records.

This site is not published on vgyryo.com. The official site's own pages, including help and feedback, live in `site/`.

## Develop

From the repository root:

```bash
pnpm install
pnpm docs:dev
```

The site opens at `http://localhost:3000`.

## Verify

```bash
pnpm docs:build
pnpm --filter @lingqitu/docs types:check
pnpm --filter @lingqitu/docs lint
```
