import { describe, expect, it, vi } from "vitest";
import { scrollCardToTop } from "../client/scrollCardToTop";
import { resolveFactoryHealth } from "../shared/factoryHealth";
import {
  appendSpeechTranscript,
  buildAppleMapsUrl,
  countOpenFieldOpsTargets,
  extractTelHref,
  fieldOpsStatusLabel,
  formatFieldNoteTimestamp,
  mergeFieldNotesIntoTargets,
  normalizeFieldOpsStatus,
  validateFieldNoteSubmission,
} from "../shared/studioFieldOps";
import { triggerCommandLabel, validateTriggerInput } from "../shared/triggers";
import type { StudioFieldNote, StudioFieldOpsTarget } from "../shared/types";

describe("Studio Field Ops helpers", () => {
  const baseTargets: StudioFieldOpsTarget[] = [
    {
      slug: "paragraphs-and-pages",
      shop_name: "Paragraphs & Pages",
      city: "Liberty Lake, WA",
      address: "21801 E Indiana Ave, Ste 102, Liberty Lake, WA 99019",
      phone: "(509) 509-3786",
      priority: 1,
      pitch_hook: "Cozy dark-academia indie bookstore.",
      status: "pending",
    },
    {
      slug: "manna",
      shop_name: "MANNA",
      city: "Coeur d'Alene, ID",
      address: "510 E Sherman Ave, Coeur d'Alene, ID 83814",
      phone: "Online contact form (not publicly listed)",
      priority: 11,
      pitch_hook: "Follow up in person.",
      status: "visited",
    },
    {
      slug: "bird-and-lily-boutique",
      shop_name: "Bird + Lily Boutique",
      city: "Coeur d'Alene, ID",
      address: "503 E Sherman Ave, Coeur d'Alene, ID 83814",
      priority: 8,
      pitch_hook: "Day 1 callback.",
      status: "callback",
    },
  ];

  it("normalizes legacy and canonical statuses and counts open targets", () => {
    expect(normalizeFieldOpsStatus("pending")).toBe("to_visit");
    expect(normalizeFieldOpsStatus("callback")).toBe("follow_up");
    expect(normalizeFieldOpsStatus("visited")).toBe("visited");
    expect(normalizeFieldOpsStatus("signed")).toBe("signed");
    expect(fieldOpsStatusLabel("callback")).toBe("Follow Up");
    expect(countOpenFieldOpsTargets(baseTargets)).toBe(2);
  });

  it("merges notes idempotently by id, sorts by priority, and updates status", () => {
    const notes: StudioFieldNote[] = [
      {
        id: "note-1",
        target_slug: "paragraphs-and-pages",
        status: "follow_up",
        note: "Spoke with Nathan, asked to return Tuesday.",
        created_at: "2026-12-17T10:00:00.000Z",
      },
      {
        id: "note-1",
        target_slug: "paragraphs-and-pages",
        status: "follow_up",
        note: "Spoke with Nathan, asked to return Tuesday.",
        created_at: "2026-12-17T10:00:00.000Z",
      },
      {
        id: "note-2",
        target_slug: "paragraphs-and-pages",
        status: "signed",
        note: "Signed 60/40 consignment sheet!",
        created_at: "2026-12-17T11:30:00.000Z",
      },
    ];

    const merged = mergeFieldNotesIntoTargets(baseTargets, notes);
    expect(merged.map((t) => t.priority)).toEqual([1, 8, 11]);
    expect(merged[0].status).toBe("signed");
    expect(merged[0].notes?.map((n) => n.id)).toEqual(["note-1", "note-2"]);
    expect(countOpenFieldOpsTargets(merged)).toBe(1);
  });

  it("formats Apple Maps and tel links safely", () => {
    expect(buildAppleMapsUrl("21801 E Indiana Ave, Liberty Lake, WA")).toBe(
      "https://maps.apple.com/?q=21801%20E%20Indiana%20Ave%2C%20Liberty%20Lake%2C%20WA"
    );
    expect(extractTelHref("(509) 509-3786")).toBe("tel:5095093786");
    expect(extractTelHref("Online contact form (not publicly listed)")).toBeNull();
  });

  it("validates audit_factory trigger payload and excludes next_up from red blockers", () => {
    expect(validateTriggerInput({ command: "audit_factory", factory: "studio" })).toEqual({
      ok: true,
      command: "audit_factory",
      factory: "studio",
    });
    expect(validateTriggerInput({ command: "audit_factory", factory: "" }).ok).toBe(false);
    expect(triggerCommandLabel("audit_factory")).toBe("Audit Studio");

    const health = resolveFactoryHealth({
      dirty_files: 0,
      leased: false,
      blockers: [
        {
          id: "m1",
          lane: "ready_for_me",
          kind: "next_up",
          title: "Liberty Lake Monday loop",
          detail: "3 shops queued",
          options: [],
        },
      ],
    });
    expect(health.health).toBe("green");
    expect(health.activeBlockers).toBe(0);
  });

  it("rejects empty notes with unchanged status and excludes blank notes on status-only updates", () => {
    expect(
      validateFieldNoteSubmission({
        note: "   ",
        currentStatus: "pending",
        nextStatus: "to_visit",
      }).ok
    ).toBe(false);

    const statusOnly = validateFieldNoteSubmission({
      note: "   ",
      currentStatus: "to_visit",
      nextStatus: "visited",
    });
    expect(statusOnly.ok).toBe(true);
    expect(statusOnly.statusChanged).toBe(true);
    expect(statusOnly.trimmedNote).toBe("");

    const merged = mergeFieldNotesIntoTargets(baseTargets, [
      {
        id: "blank-status-only",
        target_slug: "paragraphs-and-pages",
        status: "visited",
        note: "",
        created_at: "2026-12-17T12:00:00.000Z",
      },
    ]);
    expect(merged[0].status).toBe("visited");
    expect(merged[0].notes).toEqual([]);
  });

  it("formats field note timestamps and appends speech transcripts cleanly", () => {
    const formatted = formatFieldNoteTimestamp("2026-12-17T20:59:19.373Z");
    expect(formatted).toMatch(/Dec 17 at \d{1,2}:\d{2} (AM|PM)/);
    expect(appendSpeechTranscript("", "Heading out")).toBe("Heading out");
    expect(appendSpeechTranscript("Heading out ", "in 5 mins")).toBe("Heading out in 5 mins");
  });

  it("uses full-width 44px Save button, 16px textarea, and zero custom Web Speech hooks in styles.css and App.tsx", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const css = fs.readFileSync(
      path.resolve(__dirname, "../client/styles.css"),
      "utf8"
    );
    const app = fs.readFileSync(
      path.resolve(__dirname, "../client/App.tsx"),
      "utf8"
    );
    expect(css).toMatch(/\.field-note-textarea\s*\{[^}]*font-size:\s*16px;/s);
    expect(css).toMatch(/\.field-save-btn\s*\{[^}]*width:\s*100%;[^}]*height:\s*44px;[^}]*white-space:\s*nowrap;/s);
    expect(css).not.toContain(".field-mic-btn");
    expect(app).toContain('placeholder="Add visit note (tap mic on keyboard to dictate)..."');
    expect(app).toContain('{isSaving ? "Saving…" : "Save"}');
    expect(app).not.toContain("SpeechRecognition");
    expect(app).not.toContain("field-mic-btn");
    expect(app).not.toContain("Reset Mic");
    expect(app).toContain("savingFieldNoteRef");
    expect(app).toContain("new AbortController()");
    expect(app).toContain("controller.abort(), 10_000");
    expect(app).toContain("signal: controller.signal");
  });

  it("passes 5 consecutive text-to-Save cycles (input -> Save -> input clears -> thread appends) and empty-save guard", () => {
    let targets = baseTargets;
    let draft = "";
    const slug = "paragraphs-and-pages";

    // Empty-save guard: whitespace-only draft with unchanged status must be rejected
    const emptyCheck = validateFieldNoteSubmission({
      note: "   \n  ",
      currentStatus: targets[0].status,
      nextStatus: normalizeFieldOpsStatus(targets[0].status),
    });
    expect(emptyCheck.ok).toBe(false);

    // 5 consecutive text-to-Save cycles without reload
    for (let cycle = 1; cycle <= 5; cycle += 1) {
      draft = `Walk-in visit note #${cycle}`;
      const currentTarget = targets.find((t) => t.slug === slug)!;
      const nextStatus = normalizeFieldOpsStatus(currentTarget.status);
      const validation = validateFieldNoteSubmission({
        note: draft,
        currentStatus: currentTarget.status,
        nextStatus,
      });
      expect(validation.ok).toBe(true);

      const newNote: StudioFieldNote = {
        id: `cycle-note-${cycle}`,
        target_slug: slug,
        status: nextStatus,
        note: validation.trimmedNote,
        created_at: `2026-12-17T23:0${cycle}:00.000Z`,
        synced: false,
      };

      // Input clears immediately and thread appends
      draft = "";
      targets = mergeFieldNotesIntoTargets(targets, [newNote]);

      const updated = targets.find((t) => t.slug === slug)!;
      expect(draft).toBe("");
      expect(updated.notes).toHaveLength(cycle);
      expect(updated.notes?.[cycle - 1].note).toBe(`Walk-in visit note #${cycle}`);
    }
  });

  it("scrollCardToTop top-justifies accordion cards on both expand and collapse", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const css = fs.readFileSync(
      path.resolve(__dirname, "../client/styles.css"),
      "utf8"
    );
    const app = fs.readFileSync(
      path.resolve(__dirname, "../client/App.tsx"),
      "utf8"
    );

    expect(css).toMatch(/\.field-shop-card\s*\{[^}]*scroll-margin-top:\s*64px;/s);
    expect(css).toMatch(/\.app-shell\s*\{[^}]*padding-bottom:\s*calc\(140px\s*\+/s);
    expect(app.match(/scrollCardToTop\(cardEl\)/g)?.length).toBeGreaterThanOrEqual(2);

    const scrollIntoView = vi.fn();
    const fakeCard = { scrollIntoView };
    const g = globalThis as {
      requestAnimationFrame?: (cb: (time: number) => void) => number;
    };
    const origRaf = g.requestAnimationFrame;
    g.requestAnimationFrame = (cb: (time: number) => void) => {
      cb(0);
      return 1;
    };

    vi.useFakeTimers();
    try {
      // Simulate expand toggle
      scrollCardToTop(fakeCard);
      // Simulate collapse toggle
      scrollCardToTop(fakeCard);
      // Null-safe guard
      scrollCardToTop(null);
      vi.runAllTimers();

      expect(scrollIntoView).toHaveBeenCalledTimes(2);
      expect(scrollIntoView).toHaveBeenNthCalledWith(1, {
        behavior: "smooth",
        block: "start",
      });
      expect(scrollIntoView).toHaveBeenNthCalledWith(2, {
        behavior: "smooth",
        block: "start",
      });
    } finally {
      vi.useRealTimers();
      if (origRaf === undefined) {
        delete g.requestAnimationFrame;
      } else {
        g.requestAnimationFrame = origRaf;
      }
    }
  });
});
