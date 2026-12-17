import { describe, expect, it } from "vitest";
import { LocalFactoryAckStore } from "../local/ackStore";
import {
  applyFactoryOrder,
  cleanDisplayText,
  computeFactoryDeltaBadge,
  factoryMonogram,
  formatFactoryTitle,
  MOUSE_DRAG_ACTIVATE_PX,
  resolveFactoryEmoji,
  resolveFactoryHealth,
  resolveSnapshotFreshness,
  shouldActivateMouseDrag,
  shouldCancelTouchHold,
  TOUCH_DRAG_HOLD_MS,
  TOUCH_SCROLL_CANCEL_PX,
} from "../shared/factoryHealth";
import type { FactoryTile, OutboxQueueItem } from "../shared/types";
import { evaluateRemoteQueueAction } from "../worker/queue-sync";

function makeTile(overrides: Partial<FactoryTile> = {}): FactoryTile {
  return {
    slug: "app-foundry",
    campus: "home",
    domain: "apps",
    status: "Steady",
    dirty_files: 0,
    leased: false,
    badge_count: 0,
    level: "clear",
    blockers: [],
    news: [],
    ...overrides,
  };
}

describe("Factory Home Grid Health & Badge Rollup", () => {
  it("resolves Red strictly for active blockers, Yellow for dirty Git / pending drafts / leased, and Green for idle", () => {
    // Clean & idle -> Green
    expect(resolveFactoryHealth(makeTile())).toMatchObject({
      health: "green",
      orb: "🟢",
      label: "Idle",
      tone: "clear",
    });

    // Dirty Git files -> Yellow
    expect(resolveFactoryHealth(makeTile({ dirty_files: 3 }))).toMatchObject({
      health: "yellow",
      orb: "🟡",
      label: "Dirty Git",
      tone: "ready",
      dirtyFiles: 3,
    });

    // Pending OutboxQueueItem -> Yellow
    const pendingDraft: OutboxQueueItem = {
      id: "q-1",
      factory: "app-foundry",
      target: "Recruiter",
      channel: "gmail_draft",
      body_hash: "abcdef1234567890",
      status: "pending",
    };
    expect(
      resolveFactoryHealth(makeTile(), { queueItems: [pendingDraft] })
    ).toMatchObject({
      health: "yellow",
      orb: "🟡",
      label: "1 Draft",
      tone: "ready",
      pendingQueueCount: 1,
    });

    // Leased / running -> Yellow
    expect(resolveFactoryHealth(makeTile({ leased: true }))).toMatchObject({
      health: "yellow",
      orb: "🟡",
      label: "Leased",
      tone: "ready",
      leased: true,
    });

    // Active FactoryBlocker -> Red (overrides dirty_files & leased)
    const tileWithBlocker = makeTile({
      dirty_files: 2,
      leased: true,
      blockers: [
        {
          id: "blk-1",
          lane: "ops",
          kind: "gate",
          title: "Approve deploy",
          detail: "Needs sign-off",
          options: ["Approve", "Hold"],
        },
      ],
    });
    expect(resolveFactoryHealth(tileWithBlocker)).toMatchObject({
      health: "red",
      orb: "🔴",
      label: "Blocker",
      tone: "critical",
      activeBlockers: 1,
    });

    // Once blocker is decided, health drops from Red to Yellow (because dirty_files=2)
    expect(
      resolveFactoryHealth(tileWithBlocker, { decisions: { "blk-1": { choice: "Approve" } } })
    ).toMatchObject({
      health: "yellow",
      orb: "🟡",
      label: "Dirty Git",
      activeBlockers: 0,
    });

    // Active ADR-010 lease in blockers[] -> Yellow (NEVER Red Blocker)
    const tileWithLease = makeTile({
      leased: true,
      blockers: [
        {
          id: "lease-1",
          lane: "in_flight",
          kind: "active_lease",
          title: "Active ADR-010 Lease — contract-ops",
          detail: "Active session · 1h 35m left",
          options: [],
        },
      ],
    });
    expect(resolveFactoryHealth(tileWithLease)).toMatchObject({
      health: "yellow",
      orb: "🟡",
      label: "Leased",
      tone: "ready",
      activeBlockers: 0,
    });
  });

  it("computes unread delta badge counts relative to last_seen_at", () => {
    const tile = makeTile({
      blockers: [
        {
          id: "b1",
          lane: "ops",
          kind: "gate",
          title: "Gate 1",
          detail: "Details",
          options: ["Approve"],
          created_at: "2026-12-16T10:00:00.000Z",
        },
      ],
      news: [
        {
          id: "n1",
          date: "2026-12-16",
          kind: "milestone",
          headline: "Shipped v1",
          detail: "Details",
          created_at: "2026-12-16T09:00:00.000Z",
        },
        {
          id: "n2",
          date: "2026-12-16",
          kind: "commit",
          headline: "Hotfix",
          detail: "Details",
          created_at: "2026-12-16T13:00:00.000Z",
        },
      ],
    });
    const queueItems: OutboxQueueItem[] = [
      {
        id: "q1",
        factory: "app-foundry",
        target: "Acme",
        channel: "gmail_draft",
        status: "pending",
        created_at: "2026-12-16T14:00:00.000Z",
      },
    ];

    // Never seen -> all 4 items count
    expect(computeFactoryDeltaBadge(tile, { queueItems })).toBe(4);

    // Seen at 12:00Z -> only n2 (13:00Z) and q1 (14:00Z) are unread
    expect(
      computeFactoryDeltaBadge(tile, {
        lastSeenAt: "2026-12-16T12:00:00.000Z",
        queueItems,
      })
    ).toBe(2);

    // Seen at 15:00Z -> badge clears to 0
    expect(
      computeFactoryDeltaBadge(tile, {
        lastSeenAt: "2026-12-16T15:00:00.000Z",
        queueItems,
      })
    ).toBe(0);
  });

  it("handles /api/factories/:slug/ack store and clears delta badges", () => {
    const store = new LocalFactoryAckStore();
    expect(store.ack("../bad").ok).toBe(false);

    const acked = store.ack("app-foundry", "2026-12-16T12:30:00.000Z");
    expect(acked.ok).toBe(true);
    expect(acked.last_seen_at).toBe("2026-12-16T12:30:00.000Z");
    expect(store.get("app-foundry")).toBe("2026-12-16T12:30:00.000Z");

    const tile = makeTile({
      news: [
        {
          id: "n-old",
          date: "2026-12-16",
          kind: "milestone",
          headline: "Old",
          detail: "Old",
          created_at: "2026-12-16T11:00:00.000Z",
        },
      ],
    });
    expect(computeFactoryDeltaBadge(tile, { lastSeenAt: store.get("app-foundry") })).toBe(0);
  });

  it("preserves fail-closed body_hash validation for remote DO queue actions", () => {
    const draft: OutboxQueueItem = {
      id: "draft-99",
      factory: "getwork",
      target: "Hiring Lead",
      channel: "gmail_draft",
      body_hash: "1234567890abcdef",
      status: "pending",
    };

    const mismatch = evaluateRemoteQueueAction(draft, {
      slug: "getwork",
      id: "draft-99",
      choice: "Send Draft",
      bodyHash: "wronghash000000",
    });
    expect(mismatch.ok).toBe(false);
    expect(mismatch.statusCode).toBe(409);

    const validSend = evaluateRemoteQueueAction(draft, {
      slug: "getwork",
      id: "draft-99",
      choice: "Send Draft",
      bodyHash: "1234567890abcdef",
    });
    expect(validSend.ok).toBe(true);
    expect(validSend.nextStatus).toBe("send_queued");

    const hold = evaluateRemoteQueueAction(draft, {
      slug: "getwork",
      id: "draft-99",
      choice: "Hold 3d",
    });
    expect(hold.ok).toBe(true);
    expect(hold.nextStatus).toBe("held_3d");

    expect(factoryMonogram("app-foundry")).toBe("AF");
    expect(factoryMonogram("getwork")).toBe("GE");
  });

  it("handles edge cases: NaN dirty_files, corrupt last_seen_at, and stale snapshot timestamps", () => {
    expect(
      resolveFactoryHealth(makeTile({ dirty_files: Number.NaN }))
    ).toMatchObject({
      health: "green",
      dirtyFiles: 0,
    });

    const tile = makeTile({
      news: [
        {
          id: "n1",
          date: "2026-12-16",
          kind: "milestone",
          headline: "Update",
          detail: "Detail",
          created_at: "2026-12-16T10:00:00.000Z",
        },
      ],
    });
    expect(computeFactoryDeltaBadge(tile, { lastSeenAt: "not-a-date" })).toBe(0);

    const now = Date.parse("2026-12-16T14:00:00.000Z");
    expect(resolveSnapshotFreshness(undefined, now)).toEqual({
      label: "Not synced",
      stale: true,
    });
    expect(resolveSnapshotFreshness("2026-12-16T13:45:00.000Z", now)).toEqual({
      label: "Synced 15m ago",
      stale: false,
    });
    expect(resolveSnapshotFreshness("2026-12-16T13:44:00.000Z", now)).toEqual({
      label: "Synced 16m ago",
      stale: true,
    });
    expect(resolveSnapshotFreshness("2026-12-14T10:00:00.000Z", now)).toEqual({
      label: "Stale (2d ago)",
      stale: true,
    });
  });

  it("formats factory titles in Title Case and applies custom drag-and-drop order", () => {
    expect(formatFactoryTitle("galley")).toBe("Galley");
    expect(formatFactoryTitle("web-fleet")).toBe("Web Fleet");
    expect(formatFactoryTitle("auto-sales")).toBe("Auto Sales");
    expect(formatFactoryTitle("print-shop")).toBe("Print Shop");
    expect(formatFactoryTitle("app-foundry")).toBe("App Foundry");
    expect(formatFactoryTitle("contract-ops")).toBe("Contract Ops");

    const factories = [
      makeTile({ slug: "galley" }),
      makeTile({ slug: "home" }),
      makeTile({ slug: "web-fleet" }),
      makeTile({ slug: "app-foundry" }),
    ];

    // Custom order places app-foundry first, preserves future/unlisted factories at the end
    const reordered = applyFactoryOrder(factories, ["app-foundry", "galley", "unknown-slug"]);
    expect(reordered.map((f) => f.slug)).toEqual([
      "app-foundry",
      "galley",
      "home",
      "web-fleet",
    ]);
  });

  it("strips raw markdown backticks and ** wrappers with cleanDisplayText", () => {
    expect(cleanDisplayText("")).toBe("");
    expect(cleanDisplayText("**Deploy** `af-pocket-radar` to **Cloudflare**")).toBe(
      "Deploy af-pocket-radar to Cloudflare"
    );
    expect(cleanDisplayText("Check `intake/NEXT_PROMPT.md` and **verify**")).toBe(
      "Check intake/NEXT_PROMPT.md and verify"
    );
    expect(cleanDisplayText("Plain text without markdown")).toBe("Plain text without markdown");
  });

  it("enforces touch 280ms hold / 6px scroll-cancel and mouse 7px drag thresholds", () => {
    expect(TOUCH_DRAG_HOLD_MS).toBe(280);
    expect(TOUCH_SCROLL_CANCEL_PX).toBe(6);
    expect(MOUSE_DRAG_ACTIVATE_PX).toBe(7);

    // Touch hold stays armed within 6px movement
    expect(shouldCancelTouchHold(0, 0)).toBe(false);
    expect(shouldCancelTouchHold(3, 4)).toBe(false); // hypot = 5 <= 6
    expect(shouldCancelTouchHold(0, 6)).toBe(false);

    // Touch hold cancels immediately when vertical or total movement exceeds 6px
    expect(shouldCancelTouchHold(0, 7)).toBe(true);
    expect(shouldCancelTouchHold(0, -7)).toBe(true);
    expect(shouldCancelTouchHold(5, 5)).toBe(true); // hypot ~7.07 > 6

    // Mouse activates drag beyond 7px
    expect(shouldActivateMouseDrag(5, 4)).toBe(false); // hypot ~6.4 <= 7
    expect(shouldActivateMouseDrag(0, 7)).toBe(false);
    expect(shouldActivateMouseDrag(6, 5)).toBe(true); // hypot ~7.81 > 7
  });

  it("maps each factory slug to its logical emoji when icon is missing, generic, or a geometric shape", () => {
    const expected: Record<string, string> = {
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

    for (const [slug, emoji] of Object.entries(expected)) {
      expect(resolveFactoryEmoji(slug)).toBe(emoji);
      expect(resolveFactoryEmoji(slug, "")).toBe(emoji);
      expect(resolveFactoryEmoji(slug, "⚙️")).toBe(emoji);
      expect(resolveFactoryEmoji(slug, "🔵")).toBe(emoji);
      expect(resolveFactoryEmoji(slug, "🟩")).toBe(emoji);
      expect(resolveFactoryEmoji(slug, "🏭")).toBe(emoji);
    }

    expect(resolveFactoryEmoji("app-foundry", "🚀")).toBe("🚀");
    expect(resolveFactoryEmoji("unknown-factory")).toBe("⚙️");
  });
});
