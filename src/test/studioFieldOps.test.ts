import { describe, expect, it } from "vitest";
import { resolveFactoryHealth } from "../shared/factoryHealth";
import {
  buildAppleMapsUrl,
  countOpenFieldOpsTargets,
  extractTelHref,
  fieldOpsStatusLabel,
  mergeFieldNotesIntoTargets,
  normalizeFieldOpsStatus,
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
});
