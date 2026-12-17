import { countPendingQueueItems } from "./outbox";
import type { FactoryTile, OutboxQueueItem } from "./types";

export type FactoryHealthLevel = "red" | "yellow" | "green";

export interface FactoryHealthStatus {
  health: FactoryHealthLevel;
  orb: "🔴" | "🟡" | "🟢";
  label: string;
  tone: "critical" | "ready" | "clear";
  activeBlockers: number;
  pendingQueueCount: number;
  dirtyFiles: number;
  leased: boolean;
}

export interface ResolveHealthOptions {
  decisions?: Record<string, unknown>;
  queueItems?: readonly Pick<OutboxQueueItem, "status">[];
}

/**
 * Deterministic Red/Yellow/Green traffic-light health resolver per factory:
 * - Red: >= 1 active FactoryBlocker requiring immediate attention.
 * - Yellow: Not Red, and >= 1 dirty_files / loose Git state, >= 1 pending OutboxQueueItem, or leased/running.
 * - Green: Clean, idle, zero blockers, and zero pending items.
 */
export function resolveFactoryHealth(
  tile: Pick<FactoryTile, "blockers" | "dirty_files" | "leased">,
  options: ResolveHealthOptions = {}
): FactoryHealthStatus {
  const decisions = options.decisions ?? {};
  const activeBlockers = (tile.blockers ?? []).filter((b) => !decisions[b.id]).length;
  const pendingQueueCount = countPendingQueueItems(options.queueItems ?? []);
  const rawDirty = Number(tile.dirty_files ?? 0);
  const dirtyFiles = Number.isFinite(rawDirty) ? Math.max(0, rawDirty) : 0;
  const leased = Boolean(tile.leased);

  if (activeBlockers >= 1) {
    return {
      health: "red",
      orb: "🔴",
      label: activeBlockers === 1 ? "Blocker" : `${activeBlockers} Blockers`,
      tone: "critical",
      activeBlockers,
      pendingQueueCount,
      dirtyFiles,
      leased,
    };
  }

  if (dirtyFiles >= 1 || pendingQueueCount >= 1 || leased) {
    let label = "Leased";
    if (pendingQueueCount >= 1) {
      label = pendingQueueCount === 1 ? "1 Draft" : `${pendingQueueCount} Drafts`;
    } else if (dirtyFiles >= 1) {
      label = "Dirty Git";
    }
    return {
      health: "yellow",
      orb: "🟡",
      label,
      tone: "ready",
      activeBlockers,
      pendingQueueCount,
      dirtyFiles,
      leased,
    };
  }

  return {
    health: "green",
    orb: "🟢",
    label: "Idle",
    tone: "clear",
    activeBlockers,
    pendingQueueCount,
    dirtyFiles,
    leased,
  };
}

function isTimestampNewer(itemTs: string | undefined, lastSeenAt: string | null | undefined): boolean {
  if (!lastSeenAt) {
    return true;
  }
  const seenMs = Date.parse(lastSeenAt);
  if (!Number.isFinite(seenMs)) {
    return false;
  }
  if (!itemTs) {
    return false;
  }
  const trimmed = itemTs.trim();
  if (!trimmed) {
    return false;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed > lastSeenAt.slice(0, 10);
  }
  const itemMs = Date.parse(trimmed);
  if (!Number.isFinite(itemMs)) {
    return false;
  }
  return itemMs > seenMs;
}

export interface ComputeDeltaBadgeOptions {
  lastSeenAt?: string | null;
  decisions?: Record<string, unknown>;
  queueItems?: readonly OutboxQueueItem[];
}

/**
 * Computes the unread delta badge count for a factory since its `last_seen_at` timestamp.
 * Counts active blockers, pending outbox queue items, and news stories added or updated after `lastSeenAt`.
 */
export function computeFactoryDeltaBadge(
  tile: Pick<FactoryTile, "blockers" | "news">,
  options: ComputeDeltaBadgeOptions = {}
): number {
  const { lastSeenAt, decisions = {}, queueItems = [] } = options;
  let delta = 0;

  for (const b of tile.blockers ?? []) {
    if (decisions[b.id]) continue;
    if (isTimestampNewer(b.updated_at ?? b.created_at, lastSeenAt)) {
      delta += 1;
    }
  }

  for (const q of queueItems) {
    if (q.status !== "pending") continue;
    if (isTimestampNewer(q.updated_at ?? q.created_at, lastSeenAt)) {
      delta += 1;
    }
  }

  for (const n of tile.news ?? []) {
    if (isTimestampNewer(n.updated_at ?? n.created_at ?? n.date, lastSeenAt)) {
      delta += 1;
    }
  }

  return delta;
}

export function factoryMonogram(slug: string): string {
  const parts = slug
    .split(/[^a-zA-Z0-9]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return slug.slice(0, 2).toUpperCase() || "FX";
}

export interface SnapshotFreshness {
  label: string;
  stale: boolean;
}

/**
 * Formats snapshot `generated_at` age and flags stale snapshots (> 24h old or invalid).
 */
export function resolveSnapshotFreshness(
  generatedAt: string | undefined,
  nowMs: number = Date.now()
): SnapshotFreshness {
  if (!generatedAt) {
    return { label: "Not synced", stale: true };
  }
  const ts = Date.parse(generatedAt);
  if (!Number.isFinite(ts)) {
    return { label: "Stale timestamp", stale: true };
  }
  const diffMs = Math.max(0, nowMs - ts);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) {
    return { label: "Synced just now", stale: false };
  }
  if (mins < 60) {
    return { label: `Synced ${mins}m ago`, stale: false };
  }
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    return { label: `Synced ${hours}h ago`, stale: false };
  }
  const days = Math.floor(hours / 24);
  return { label: `Stale (${days}d ago)`, stale: true };
}
