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
  const activeBlockers = (tile.blockers ?? []).filter(
    (b) =>
      !decisions[b.id] &&
      b.kind !== "active_lease" &&
      b.kind !== "dirty_worktree" &&
      b.kind !== "next_up" &&
      b.lane !== "in_flight"
  ).length;
  const pendingQueueCount = countPendingQueueItems(options.queueItems ?? []);
  const rawDirty = Number(tile.dirty_files ?? 0);
  const hasDirtyCard = (tile.blockers ?? []).some((b) => b.kind === "dirty_worktree");
  const dirtyFiles = Math.max(Number.isFinite(rawDirty) ? Math.max(0, rawDirty) : 0, hasDirtyCard ? 1 : 0);
  const leased = Boolean(tile.leased) || (tile.blockers ?? []).some((b) => b.kind === "active_lease");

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

/**
 * Formats a factory slug (e.g. "web-fleet", "app-foundry") into Title Case ("Web Fleet", "App Foundry").
 */
export function formatFactoryTitle(slug: string): string {
  const parts = slug
    .split(/[-_\s]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return slug;
  return parts
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/**
 * Orders factories according to a persisted slug order while preserving any newly added factories at the end.
 */
export function applyFactoryOrder<T extends { slug: string }>(
  factories: readonly T[],
  savedOrder: readonly string[]
): T[] {
  if (!savedOrder || savedOrder.length === 0) {
    return [...factories];
  }
  const bySlug = new Map<string, T>();
  for (const f of factories) {
    bySlug.set(f.slug, f);
  }
  const ordered: T[] = [];
  const seen = new Set<string>();
  for (const slug of savedOrder) {
    const item = bySlug.get(slug);
    if (item && !seen.has(slug)) {
      ordered.push(item);
      seen.add(slug);
    }
  }
  for (const f of factories) {
    if (!seen.has(f.slug)) {
      ordered.push(f);
    }
  }
  return ordered;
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
    return { label: `Synced ${mins}m ago`, stale: mins > 15 };
  }
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    return { label: `Synced ${hours}h ago`, stale: true };
  }
  const days = Math.floor(hours / 24);
  return { label: `Stale (${days}d ago)`, stale: true };
}

export const TOUCH_DRAG_HOLD_MS = 280;
export const TOUCH_SCROLL_CANCEL_PX = 6;
export const MOUSE_DRAG_ACTIVATE_PX = 7;

/**
 * Cancels a pending touch long-press drag if vertical or total movement exceeds 6px.
 */
export function shouldCancelTouchHold(dx: number, dy: number): boolean {
  return Math.abs(dy) > TOUCH_SCROLL_CANCEL_PX || Math.hypot(dx, dy) > TOUCH_SCROLL_CANCEL_PX;
}

/**
 * Activates mouse pointer drag once movement exceeds 7px.
 */
export function shouldActivateMouseDrag(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) > MOUSE_DRAG_ACTIVATE_PX;
}

/**
 * Strips raw markdown backticks and bold `**` wrappers for clean UI display.
 */
export function cleanDisplayText(text: string): string {
  if (!text) return "";
  return text
    .replace(/\*\*([\s\S]*?)\*\*/g, "$1")
    .replace(/\*\*/g, "")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/`/g, "");
}

const GENERIC_OR_GEOMETRIC_ICONS = new Set([
  "⚙️",
  "⚙",
  "🏭",
  "📁",
  "📂",
  "📦",
  "✨",
  "⚡",
  "🔴",
  "🟠",
  "🟡",
  "🟢",
  "🔵",
  "🟣",
  "🟤",
  "⚫",
  "⚪",
  "🟥",
  "🟧",
  "🟨",
  "🟩",
  "🟦",
  "🟪",
  "🟫",
  "⬛",
  "⬜",
  "🔶",
  "🔷",
  "🔸",
  "🔹",
  "🔺",
  "🔻",
  "💠",
]);

export const FACTORY_EMOJI_MAP: Record<string, string> = {
  "web-fleet": "🌐",
  "auto-sales": "🚗",
  studio: "🎬",
  "print-shop": "🖨️",
  "app-foundry": "📱",
  "contract-ops": "📋",
  galley: "🍳",
  home: "🏠",
  garage: "🔧",
  core: "⚙️",
};

/**
 * Resolves a distinct, logical emoji per factory slug whenever `icon`/`badge`
 * is missing, generic, or a colored geometric shape.
 */
export function resolveFactoryEmoji(
  slug: string,
  icon?: string | null
): string {
  const trimmed = (icon ?? "").trim();
  if (trimmed && !GENERIC_OR_GEOMETRIC_ICONS.has(trimmed)) {
    return trimmed;
  }
  const normalized = slug.trim().toLowerCase();
  return FACTORY_EMOJI_MAP[normalized] ?? "⚙️";
}
