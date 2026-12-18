import type { LaunchDeskEvent, LaunchDeskItem } from "./types";

export function isLaunchItemDone(item: LaunchDeskItem): boolean {
  const status = String(item.status ?? "open").trim().toLowerCase();
  const turn = String(item.turn_state ?? "").trim().toUpperCase();
  return status === "done" || turn === "DONE";
}

export function countOpenLaunchItems(items: LaunchDeskItem[]): number {
  return items.filter((item) => !isLaunchItemDone(item)).length;
}

export function formatPlatformLabel(platform: string): string {
  const p = String(platform ?? "").trim().toLowerCase();
  if (p === "hn") return "HN";
  if (p === "linkedin") return "LinkedIn";
  if (p === "reddit") return "Reddit";
  return p ? p.toUpperCase() : "POST";
}

export function mergeLaunchDeskEvents(
  items: LaunchDeskItem[],
  events: LaunchDeskEvent[]
): LaunchDeskItem[] {
  if (!events.length) return items;
  const sorted = [...events].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const byId = new Map<string, LaunchDeskItem>(items.map((item) => [item.id, { ...item }]));
  for (const ev of sorted) {
    const existing = byId.get(ev.id);
    if (!existing) continue;
    if (ev.action === "done") {
      existing.status = "done";
      existing.turn_state = "DONE";
      existing.done_at = ev.created_at;
      existing.updated_at = ev.created_at;
    } else if (ev.action === "reopen") {
      existing.status = "open";
      existing.turn_state = "NEXT";
      existing.done_at = null;
      existing.updated_at = ev.created_at;
    } else if (ev.action === "prefill") {
      existing.prefill_requested_at = ev.created_at;
      existing.updated_at = ev.created_at;
    }
  }
  return Array.from(byId.values());
}

export function applyLaunchDeskDone(
  items: LaunchDeskItem[],
  id: string,
  timestamp: string
): LaunchDeskItem[] {
  return mergeLaunchDeskEvents(items, [{ id, action: "done", created_at: timestamp }]);
}

export function applyLaunchDeskPrefill(
  items: LaunchDeskItem[],
  id: string,
  timestamp: string
): LaunchDeskItem[] {
  return mergeLaunchDeskEvents(items, [{ id, action: "prefill", created_at: timestamp }]);
}
