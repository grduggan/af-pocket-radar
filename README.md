# Pocket Radar (`af-pocket-radar`)

> Mobile-first PWA cockpit for real-time AI agent fleet telemetry, task routing, and live Git Ops audits on Cloudflare Workers + SQLite Durable Objects.

![Pocket Radar Preview](docs/preview.png)

## Live Demo

- **Cloudflare Workers:** https://af-pocket-radar.unclesquatch.workers.dev

## Architecture & Highlights

- **Stateful Durable Objects (`PocketRadarDO`)** storing snapshots, decisions, triggers, and outbox queues in SQLite.
- **Zero-LLM-Token Background Sync** — local Python sync pushes scrubbed JSON snapshots and executes deterministic triggers (`run_git_audit`, `run_rounds`, `check_email`).
- **Clean Mobile-First Sub-Apps** — compact `«` navigation for `App Foundry` (`Git Ops`, `Pocket Radar`, `Fleet Studio`), `Studio`, `Auto Sales`, and `Contract Ops`.
- **Fail-Closed Auth** — pilot passcode gate with 30-day HTTP-only session cookie.

## Local Development

```bash
npm install
npm run dev
npm test
npm run build
```

## License

MIT — © Greg Duggan
