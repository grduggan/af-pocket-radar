import type { StudioFieldNote, StudioFieldOpsTarget } from "./types";

export type CanonicalFieldOpsStatus = "to_visit" | "visited" | "follow_up" | "signed";

export const FIELD_OPS_STATUS_OPTIONS: readonly {
  value: CanonicalFieldOpsStatus;
  label: string;
}[] = [
  { value: "to_visit", label: "To Visit" },
  { value: "visited", label: "Visited" },
  { value: "follow_up", label: "Follow Up" },
  { value: "signed", label: "Signed" },
];

/**
 * Normalizes legacy and canonical field-ops status strings to one of the four UI buckets.
 */
export function normalizeFieldOpsStatus(raw: string | undefined | null): CanonicalFieldOpsStatus {
  const s = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (s === "visited") return "visited";
  if (s === "callback" || s === "follow_up" || s === "followup") return "follow_up";
  if (s === "signed" || s === "closed_won") return "signed";
  return "to_visit";
}

export function fieldOpsStatusLabel(raw: string | undefined | null): string {
  const norm = normalizeFieldOpsStatus(raw);
  return FIELD_OPS_STATUS_OPTIONS.find((o) => o.value === norm)?.label ?? "To Visit";
}

/**
 * Counts open field-ops targets (`To Visit` + `Follow Up`).
 */
export function countOpenFieldOpsTargets(targets: readonly Pick<StudioFieldOpsTarget, "status">[]): number {
  let count = 0;
  for (const t of targets) {
    const norm = normalizeFieldOpsStatus(t.status);
    if (norm === "to_visit" || norm === "follow_up") {
      count += 1;
    }
  }
  return count;
}

/**
 * Extracts callable digits from a phone string; returns null when no valid phone digits exist.
 */
export function extractTelHref(phone: string | undefined | null): string | null {
  const digits = String(phone ?? "").replace(/\D+/g, "");
  if (digits.length < 7) return null;
  return `tel:${digits}`;
}

/**
 * Builds an Apple Maps search URL for a shop address.
 */
export function buildAppleMapsUrl(address: string): string {
  return `https://maps.apple.com/?q=${encodeURIComponent(address.trim())}`;
}

/**
 * Validates whether a Field Ops note/status submission has an actual change.
 */
export function validateFieldNoteSubmission(input: {
  note: string | undefined | null;
  currentStatus: string | undefined | null;
  nextStatus: string | undefined | null;
}): { ok: boolean; trimmedNote: string; statusChanged: boolean; error?: string } {
  const trimmedNote = String(input.note ?? "").trim();
  const statusChanged =
    normalizeFieldOpsStatus(input.nextStatus) !== normalizeFieldOpsStatus(input.currentStatus);
  if (!trimmedNote && !statusChanged) {
    return {
      ok: false,
      trimmedNote,
      statusChanged,
      error: "Enter a note or change status before saving.",
    };
  }
  return { ok: true, trimmedNote, statusChanged };
}

/**
 * Appends dictated speech text to an existing draft without double spaces.
 */
export function appendSpeechTranscript(existingDraft: string, transcript: string): string {
  const base = existingDraft.trimEnd();
  const clean = transcript.trim();
  if (!clean) return base;
  return base ? `${base} ${clean}` : clean;
}

/**
 * Formats an ISO timestamp into compact field-thread style: "Dec 17 at 12:59 PM".
 */
export function formatFieldNoteTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const datePart = d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const timePart = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return `${datePart} at ${timePart}`;
}

/**
 * Merges persisted/unsynced StudioFieldNote rows into StudioFieldOpsTarget items,
 * deduplicating notes by `id`, filtering empty-text notes from the thread,
 * sorting chronologically, and applying the latest note status.
 */
export function mergeFieldNotesIntoTargets(
  targets: readonly StudioFieldOpsTarget[],
  notes: readonly StudioFieldNote[]
): StudioFieldOpsTarget[] {
  const bySlug = new Map<string, StudioFieldNote[]>();
  for (const n of notes) {
    if (!n?.target_slug) continue;
    const list = bySlug.get(n.target_slug) ?? [];
    list.push(n);
    bySlug.set(n.target_slug, list);
  }

  return [...targets]
    .sort((a, b) => Number(a.priority ?? 999) - Number(b.priority ?? 999))
    .map((target) => {
      const existing = Array.isArray(target.notes) ? target.notes : [];
      const incoming = bySlug.get(target.slug) ?? [];
      const dedupedMap = new Map<string, StudioFieldNote>();
      for (const item of [...existing, ...incoming]) {
        if (!item?.id) continue;
        if (String(item.note ?? "").trim().length === 0) continue;
        dedupedMap.set(item.id, item);
      }
      const mergedNotes = Array.from(dedupedMap.values()).sort((a, b) =>
        String(a.created_at ?? "").localeCompare(String(b.created_at ?? ""))
      );

      let nextStatus = target.status;
      if (incoming.length > 0) {
        const sortedIncoming = [...incoming].sort((a, b) =>
          String(a.created_at ?? "").localeCompare(String(b.created_at ?? ""))
        );
        const latest = sortedIncoming[sortedIncoming.length - 1];
        if (latest?.status) {
          nextStatus = latest.status;
        }
      }

      return {
        ...target,
        status: nextStatus,
        notes: mergedNotes,
      };
    });
}
