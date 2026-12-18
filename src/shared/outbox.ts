import type { OutboxQueueItem } from "./types";

export const DEFAULT_CHANNEL_CHOICES: Record<string, string[]> = {
  gmail_draft: ["Send Draft", "Hold 3d", "Skip"],
  linkedin: ["Copy + Open", "Applied", "Link 404", "Skip"],
  hn: ["Copy + Open", "Applied", "Link 404", "Skip"],
};

export const STATUS_PILL_MAP: Record<string, string> = {
  Applied: "applied",
  "Mark Applied": "applied",
  "Mark Sent": "sent",
  "Mark Replied": "replied",
  "Mark Done": "done",
  "Mark Sent / Done": "done",
  Done: "done",
  "Link 404": "link_404",
  "Hold 3d": "held_3d",
  "Snooze 3d": "snoozed_3d",
  "Follow Up 3d": "followup_3d",
  Skip: "skipped",
  Pass: "closed",
  Archive: "closed",
};

export function resolveQueueChoices(item: Pick<OutboxQueueItem, "channel" | "choices">): string[] {
  if (Array.isArray(item.choices) && item.choices.length > 0) {
    return item.choices;
  }
  return DEFAULT_CHANNEL_CHOICES[item.channel] ?? ["Skip"];
}

export function statusForChoice(choice: string): string | null {
  return STATUS_PILL_MAP[choice] ?? null;
}

export function countPendingQueueItems(items: readonly Pick<OutboxQueueItem, "status">[]): number {
  let count = 0;
  for (const item of items) {
    if (item.status === "pending") count += 1;
  }
  return count;
}
