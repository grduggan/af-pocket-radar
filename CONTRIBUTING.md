# Contributing to Pocket Radar

Thank you for contributing to `af-pocket-radar`! This project is a Cloudflare Workers + Durable Objects (SQLite) + React mobile-first PWA for supervising autonomous agent fleets.

## Local Development

```bash
npm install
npm run dev        # Starts local Vite dev server with in-memory store
npm test           # Runs Vitest unit tests
npx tsc --noEmit   # TypeScript type-check (client + shared)
npm run build      # Builds production client bundle
```

## Snapshot & Trigger Contract

- The snapshot payload and remote trigger schema live in [`docs/radar.schema.json`](docs/radar.schema.json).
- See [`examples/minimal_sync.py`](examples/minimal_sync.py) for a zero-dependency stdlib Python script that pushes custom factory tiles and trigger commands to your own Worker.

## Pull Request Checklist

1. **No Secrets or Personal Data:** Never commit `.dev.vars`, `.env*`, API tokens, email addresses, or hardcoded local filesystem paths.
2. **Keep Tests Green:** Ensure `npm test`, `npx tsc --noEmit`, and `npm run build` pass before opening a PR.
3. **Backward-Compatible Schema:** Update `src/shared/types.ts` and `docs/radar.schema.json` together when adding new optional fields.
4. **Focused Diffs:** Keep PRs small and scoped to one feature, bugfix, or documentation improvement.

## Reporting Issues

Open a GitHub issue with reproduction steps, expected vs. actual behavior, and whether the issue occurred on mobile (`390x844`) or desktop (`1440x900`).
