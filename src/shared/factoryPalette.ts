import type { CampusType, FactoryTile } from "./types";

export interface CampusTheme {
  surface: string;
  border: string;
  barIdle: string;
  highlight: string;
}

/**
 * Calm, cool two-campus visual system:
 * - Zero warm/amber/red background hues so traffic-light status orbs (🔴/🟡/🟢) carry 100% of urgency.
 * - Home Campus: App-Foundry Sky Blue (#38bdf8) over deep cool slate-blue.
 * - Enterprise Campus: Deep Royal Purple background (#18132b / #6d28d9) lighting up to Vivid Purple (#a855f7) when selected.
 */
export const CAMPUS_THEMES: Record<CampusType, CampusTheme> = {
  home: {
    surface: "#101e2e",
    border: "#254a6b",
    barIdle: "#1d6fa3",
    highlight: "#38bdf8",
  },
  enterprise: {
    surface: "#18132b",
    border: "#3c2a69",
    barIdle: "#6d28d9",
    highlight: "#a855f7",
  },
};

export function factoryBadge(tile: Pick<FactoryTile, "badge">): string {
  const b = (tile.badge ?? "").trim();
  return b || "⚙️";
}

export function campusTheme(campus: CampusType | string | undefined): CampusTheme {
  return campus === "home" ? CAMPUS_THEMES.home : CAMPUS_THEMES.enterprise;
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
