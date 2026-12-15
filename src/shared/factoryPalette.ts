import type { FactoryTile } from "./types";

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export const BADGE_ACCENT_MAP: Record<string, string> = {
  "🟦": "#3b82f6",
  "🟧": "#f97316",
  "🟪": "#a855f7",
  "⬛": "#cbd5e1",
  "🔷": "#38bdf8",
  "🔶": "#f59e0b",
  "🟫": "#b45309",
  "🟩": "#22c55e",
  "🟥": "#ef4444",
  "🟨": "#eab308",
  "🔹": "#60a5fa",
  "🔸": "#fb923c",
  "💠": "#22d3ee",
  "🔲": "#94a3b8",
  "🔳": "#e2e8f0",
  "🩵": "#67e8f9",
  "🧡": "#fb923c",
  "💜": "#c084fc",
  "🩷": "#f472b6",
  "💙": "#60a5fa",
  "💛": "#fde047",
  "🤎": "#d97706",
  "🩶": "#9ca3af",
  "🤍": "#f1f5f9",
  "💚": "#4ade80",
  "❤️": "#f87171",
  "🖤": "#94a3b8",
  "⬜": "#e2e8f0",
};

export function factoryBadge(tile: Pick<FactoryTile, "badge">): string {
  const b = (tile.badge ?? "").trim();
  return b || "⬜";
}

export function factoryAccent(tile: Pick<FactoryTile, "badge" | "accent">): string {
  const raw = (tile.accent ?? "").trim();
  if (HEX_COLOR_RE.test(raw)) return raw;
  const badge = (tile.badge ?? "").trim();
  return BADGE_ACCENT_MAP[badge] ?? "#34d399";
}

export interface TileStatusSignal {
  orb: "🔴" | "🟡" | "🟢";
  label: string;
  color: string;
  tone: "critical" | "ready" | "clear";
}

export function resolveTileStatus(
  tile: Pick<FactoryTile, "level">,
  remainingCount: number
): TileStatusSignal {
  if (remainingCount <= 0) {
    return { orb: "🟢", label: "Clear", color: "var(--primary)", tone: "clear" };
  }
  if (tile.level === "critical") {
    return {
      orb: "🔴",
      label: `${remainingCount} Action`,
      color: "var(--danger)",
      tone: "critical",
    };
  }
  return {
    orb: "🟡",
    label: `${remainingCount} Open`,
    color: "var(--warn)",
    tone: "ready",
  };
}
