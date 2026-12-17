import { describe, expect, it } from "vitest";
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
import {
  startFreshSpeechRecognition,
  stopActiveSpeechRecognition,
  type SpeechRecognitionLike,
} from "../client/speechDictation";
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

  it("creates a fresh SpeechRecognition instance and cleans up across consecutive start/stop cycles", () => {
    const instances: FakeRecognition[] = [];
    class FakeRecognition implements SpeechRecognitionLike {
      continuous = false;
      interimResults = false;
      lang = "";
      onresult: SpeechRecognitionLike["onresult"] = null;
      onerror: SpeechRecognitionLike["onerror"] = null;
      onend: SpeechRecognitionLike["onend"] = null;
      started = 0;
      stopped = 0;
      aborted = 0;
      constructor() {
        instances.push(this);
      }
      start() {
        this.started += 1;
      }
      stop() {
        this.stopped += 1;
        this.onend?.();
      }
      abort() {
        this.aborted += 1;
      }
    }

    const recognitionRef: { current: SpeechRecognitionLike | null } = { current: null };
    const transcripts: string[] = [];
    let finishedCount = 0;

    // Cycle 1: start -> result -> stop
    const ok1 = startFreshSpeechRecognition({
      RecognitionCtor: FakeRecognition,
      recognitionRef,
      onTranscript: (t) => transcripts.push(t),
      onFinish: () => {
        finishedCount += 1;
      },
    });
    expect(ok1).toBe(true);
    expect(instances).toHaveLength(1);
    expect(recognitionRef.current).toBe(instances[0]);
    instances[0].onresult?.({ results: [[{ transcript: "First note" }]] });
    stopActiveSpeechRecognition(recognitionRef);
    expect(instances[0].stopped).toBe(1);
    expect(recognitionRef.current).toBeNull();

    // Cycle 2: start again -> result -> natural onend
    const ok2 = startFreshSpeechRecognition({
      RecognitionCtor: FakeRecognition,
      recognitionRef,
      onTranscript: (t) => transcripts.push(t),
      onFinish: () => {
        finishedCount += 1;
      },
    });
    expect(ok2).toBe(true);
    expect(instances).toHaveLength(2);
    expect(instances[1]).not.toBe(instances[0]);
    expect(recognitionRef.current).toBe(instances[1]);
    instances[1].onresult?.({ results: [[{ transcript: "Second note" }]] });
    instances[1].onend?.();
    expect(recognitionRef.current).toBeNull();
    expect(transcripts).toEqual(["First note", "Second note"]);
    expect(finishedCount).toBe(1);
  });
});
