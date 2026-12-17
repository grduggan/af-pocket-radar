# Pocket Radar v2 — Remote Triggers & Factory Home Grid QA Report

- **Date:** 2026-12-16
- **Scope:** `src/apps/pocket-radar` (`src/shared/`, `src/worker/`, `src/local/`, `src/client/`, `vite.config.ts`, `src/test/`)

## 1. On-Demand Remote Triggers
- **Shared Schema & Validation (`src/shared/types.ts`, `src/shared/triggers.ts`):**
  - Added `TriggerCommand` (`run_rounds` | `check_email` | `scan_contract_ops` | `run_factory_round`), `TriggerStatus` (`queued` | `running` | `completed`), and `RemoteTrigger` (`id`, `command`, `factory?`, `status`, `requested_at`), plus `triggers?: RemoteTrigger[]` on `PocketRadarState`.
  - Added `validateTriggerInput()` enforcing valid command names and requiring a valid `factory` slug for `run_factory_round` (rejects missing/traversal slugs with HTTP 400).
- **Durable Object & Outbox (`src/worker/radar-do.ts`):**
  - Added SQLite `remote_triggers` table in `PocketRadarDO.ensureSchema()` and included `triggers` in `loadState()`.
  - Added `GET /triggers`, `POST /triggers` (returns `201` with `trigger` and `state`), and `PATCH /triggers/:id`.
  - Updated `GET /sync/outbox` to return `pending_triggers` (queued triggers ordered by `requested_at ASC`) and transition `queued` → `running` when `ack=1` is passed by `pocket_sync.py`.
- **Local Dev Fallback (`src/local/triggerStore.ts`, `vite.config.ts`):**
  - Added `LocalTriggerStore` and Vite middleware handlers for `GET/POST /api/triggers`, `PATCH /api/triggers/:id`, and `GET /api/sync/outbox` (proxies to `127.0.0.1:8787` when `wrangler dev` is running, falls back to `LocalTriggerStore` otherwise).
- **UI Controls (`src/client/App.tsx`, `src/client/styles.css`):**
  - Added the compact **Quick Recon** bar above the Factory Home Grid (`Run Rounds`, `Check Email`, `Contract Ops`) with live `Queued` / `Running` status indicators and snapshot freshness pill.
  - Added a `Run Recon` button inside each factory drill-down view (`run_factory_round` scoped to `selectedFactory.slug`) with live `Queued…` / `Running…` feedback.

## 2. Critical Review & Polish Pass (`App.tsx`, `styles.css`, `factoryHealth.ts`, `queue-sync.ts`)
- **Fixed `setQueues` merge order (`src/client/App.tsx`):** Corrected `setQueues((prev) => ({ ...data.queues, ...prev }))` to `({ ...prev, ...data.queues })` so fresh `/api/state` queue data is not overwritten by stale client state on refresh.
- **iPhone Badge Anchoring & Mobile Wrapping (`src/client/App.tsx`, `src/client/styles.css`):**
  - Moved `.ios-badge` inside `.iphone-app-icon` (`top: -6px; right: -6px;`) so unread badges stay anchored to the 62×62 app icon across 375px, 390px, and 760px viewports.
  - Added `flex-wrap: wrap` on `.campus-head`, `.detail-head`, and `.detail-nav-row`, plus `word-break: break-word` on `.detail-title` to prevent narrow-screen overflow.
  - Removed unused v1.0 `.tile-grid` / `.tile-*` / `.tile-queue-badge` CSS rules.
- **Edge-Case Hardening (`src/shared/factoryHealth.ts`):**
  - Guarded `dirty_files` against `NaN` via `Number.isFinite`.
  - Guarded `isTimestampNewer` against malformed `last_seen_at` strings before `YYYY-MM-DD` or epoch comparisons.
  - Added `resolveSnapshotFreshness()` to flag stale (>24h) or missing `generated_at` timestamps in the Quick Recon bar.
- **`queue-sync.ts` Review:** Confirmed `evaluateRemoteQueueAction()` remains fail-closed on `Send Draft` (requires `gmail_draft`, `body_hash.length >= 12`, and exact `body_hash` match returning `409` on mismatch).

## 3. Verification Results
- **Vitest (`npm test`):** `4` test files, `17/17` tests passed (`radar.test.ts`: 6, `outboxQueue.test.ts`: 4, `factoryHomeGrid.test.ts`: 5, `triggers.test.ts`: 2).
- **Build & Typecheck (`npm run build`):** `vite build` (`dist/client/assets/index-Ci5xXY0V.js`, `75.94 kB` gzip) and `tsc --noEmit` (client + worker) passed with exit code `0`.
- **Headless Browser QA (Playwright Chromium, `390x844` iPhone 15 & `375x667` iPhone SE):** `9/9` checks passed:
  - Zero horizontal overflow on both `390x844` and `375x667` viewports.
  - `>99` unread delta badge renders `"99+"`.
  - Quick Recon `Run Rounds` queues trigger (`is-queued`) and appears in `GET /api/sync/outbox` `pending_triggers`.
  - Factory drill-down fires `POST /api/factories/getwork/ack` and clears the unread badge on return to Home Grid.
  - Drill-down `Run Recon` queues `run_factory_round` for `getwork`.
  - `Send Draft` submits `body_hash` and clears the pending queue item.
  - `0`-factory empty state + stale snapshot (`Stale (3d ago)`) renders cleanly without overflow.
