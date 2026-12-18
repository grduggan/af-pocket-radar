import { describe, expect, it } from "vitest";
import {
  cleanFunnelText,
  computeContractOpsStatusStrip,
  filterFunnelLeadsByStage,
  formatHistoryChannelLabel,
  FUNNEL_STAGES,
  getFunnelPillExplanation,
  getFunnelStageCount,
  isCardPending,
  isLowOrStaleCard,
  normalizeHistoryDirection,
  partitionContractOpsCards,
  partitionDeckZones,
  partitionStructuredDeck,
  resolveCardTurnState,
  resolveEngagementTrack,
  resolveScoreTier,
  resolveCardWorkflowType,
  resolveDealBadgeTone,
  resolveExecTelemetryBoard,
  resolveLeadHref,
  sortDealsByUrgency,
  sortPocketRadarDeck,
} from "../shared/contractOpsFunnel";
import { statusForChoice } from "../shared/outbox";
import type { ContractOpsFunnel, ContractOpsFunnelLead, PasteCard } from "../shared/types";

const SAMPLE_LEADS: ContractOpsFunnelLead[] = [
  {
    id: "#1",
    company: "Alpha AI",
    role: "**Founding Engineer**",
    score: 92,
    channel: "Direct Email",
    route: "EMAIL_DIRECT",
    status: "ACCEPTED",
    submitted_at: "2026-12-16 09:00",
    last_followup_at: null,
    reply_status: "Accepted sprint",
    url: "https://alpha.example/jobs/1",
  },
  {
    id: "#2",
    company: "Beta Corp",
    role: "Staff Platform Engineer",
    score: 81,
    channel: "Greenhouse ATS",
    route: "ATS_PLAYWRIGHT",
    status: "APPLIED",
    submitted_at: "2026-12-16 10:15",
    last_followup_at: "2026-12-17 08:00",
    reply_status: "Submitted",
    url: "",
  },
  {
    id: "#3",
    company: "Gamma Labs",
    role: "Principal Architect",
    score: 85,
    channel: "Portal Form",
    route: "PORTAL_ASSIST",
    status: "QUEUED",
    submitted_at: null,
    last_followup_at: null,
    reply_status: "",
    url: "javascript:alert(1)",
  },
  {
    id: "#4",
    company: "Delta Co",
    role: "Junior Dev",
    score: 52,
    channel: "Portal Form",
    route: "PORTAL_ASSIST",
    status: "REPLIED",
    submitted_at: "2026-12-15 14:00",
    last_followup_at: null,
    reply_status: "Replied with call link",
    url: "http://delta.example/role",
  },
];

const SAMPLE_FUNNEL: ContractOpsFunnel = {
  schema_version: "1.0",
  generated_at: "2026-12-17T05:00:00Z",
  min_dispatch_score: 75,
  summary: {
    scraped_total: 55,
    qualified_75_plus: 29,
    emailed_count: 10,
    auto_posted_ats_count: 2,
    portal_assist_pending: 28,
    followups_sent: 1,
    followups_queued: 2,
    replies_hot: 2,
    daily_cap_used: 7,
    daily_cap_limit: 25,
  },
  leads: SAMPLE_LEADS,
};

describe("Contract-Ops Funnel Helpers", () => {
  it("exposes all 7 funnel stages and reads summary counts", () => {
    expect(FUNNEL_STAGES.map((s) => s.id)).toEqual([
      "scraped",
      "qualified",
      "emailed",
      "auto_posted",
      "manual_assist",
      "followups",
      "hot_replies",
    ]);
    expect(getFunnelStageCount(SAMPLE_FUNNEL, "scraped")).toBe(55);
    expect(getFunnelStageCount(SAMPLE_FUNNEL, "qualified")).toBe(29);
    expect(getFunnelStageCount(SAMPLE_FUNNEL, "emailed")).toBe(10);
    expect(getFunnelStageCount(SAMPLE_FUNNEL, "auto_posted")).toBe(2);
    expect(getFunnelStageCount(SAMPLE_FUNNEL, "manual_assist")).toBe(28);
    expect(getFunnelStageCount(SAMPLE_FUNNEL, "followups")).toBe(3);
    expect(getFunnelStageCount(SAMPLE_FUNNEL, "hot_replies")).toBe(2);
    expect(getFunnelStageCount(undefined, "scraped")).toBe(0);
  });

  it("filters leads accurately across all 7 drill-down stages", () => {
    expect(filterFunnelLeadsByStage(SAMPLE_LEADS, "scraped").map((l) => l.id)).toEqual([
      "#1",
      "#2",
      "#3",
      "#4",
    ]);
    expect(filterFunnelLeadsByStage(SAMPLE_LEADS, "qualified", 75).map((l) => l.id)).toEqual([
      "#1",
      "#2",
      "#3",
    ]);
    expect(filterFunnelLeadsByStage(SAMPLE_LEADS, "emailed").map((l) => l.id)).toEqual(["#1"]);
    expect(filterFunnelLeadsByStage(SAMPLE_LEADS, "auto_posted").map((l) => l.id)).toEqual(["#2"]);
    expect(filterFunnelLeadsByStage(SAMPLE_LEADS, "manual_assist").map((l) => l.id)).toEqual([
      "#3",
    ]);
    expect(filterFunnelLeadsByStage(SAMPLE_LEADS, "followups").map((l) => l.id)).toEqual(["#2"]);
    expect(filterFunnelLeadsByStage(SAMPLE_LEADS, "hot_replies").map((l) => l.id)).toEqual([
      "#1",
      "#4",
    ]);
  });

  it("validates external links and cleans markdown tokens", () => {
    expect(resolveLeadHref(SAMPLE_LEADS[0])).toBe("https://alpha.example/jobs/1");
    expect(resolveLeadHref(SAMPLE_LEADS[1])).toBeNull();
    expect(resolveLeadHref(SAMPLE_LEADS[2])).toBeNull();
    expect(resolveLeadHref(SAMPLE_LEADS[3])).toBe("http://delta.example/role");
    expect(cleanFunnelText("**Founding `Engineer`**")).toBe("Founding Engineer");
  });

  it("partitions DEAL_REPLY vs PORTAL_ASSIST cards and filters terminal statuses", () => {
    const cards: PasteCard[] = [
      {
        id: "d1",
        card_type: "DEAL_REPLY",
        title: "Apex Systems",
        company: "Apex Systems",
        role: "Architect",
        url: "https://example.com/1",
        paste_pitch: "Pitch",
        guided_reply: "Guided reply",
        deal_value: "$240-$280/hr",
        next_action: "Confirm call",
        imap_ref: "ref-1",
        status: "HOT",
      },
      {
        id: "d2",
        card_type: "DEAL_REPLY",
        title: "Done Deal",
        company: "Done Co",
        role: "Architect",
        url: "",
        paste_pitch: "",
        status: "sent",
      },
      {
        id: "p1",
        card_type: "PORTAL_ASSIST",
        title: "Orbital Compute",
        company: "Orbital",
        role: "Staff AI",
        url: "https://example.com/2",
        paste_pitch: "Portal pitch",
        status: "pending",
      },
    ];
    const { dealReplies, portalAssists } = partitionContractOpsCards(cards);
    expect(dealReplies.map((c) => c.id)).toEqual(["d1"]);
    expect(portalAssists.map((c) => c.id)).toEqual(["p1"]);
    expect(resolveDealBadgeTone("HOT")).toBe("hot");
    expect(resolveDealBadgeTone("WARM")).toBe("warm");
    expect(statusForChoice("Mark Sent")).toBe("sent");
    expect(statusForChoice("Mark Done")).toBe("done");

    const strip = computeContractOpsStatusStrip(
      SAMPLE_FUNNEL,
      { queue_file: "q.json", email_direct_count: 3, ats_count: 1, portal_assist_count: 1, ready_count: 4 },
      dealReplies,
      new Date("2026-12-17T18:00:00Z") // 10:00 PST -> next wave 11:30 PST
    );
    expect(strip).toEqual({
      sentToday: "7/25",
      hotDeals: 1,
      buffer: "4/15",
      nextWave: "11:30 PST",
    });
  });

  it("differentiates workflow_type, lifecycle transitions, and history labels", () => {
    expect(
      resolveCardWorkflowType({
        workflow_type: "EMAIL_REPLY",
        card_type: "DEAL_REPLY",
        channel: "email",
        imap_ref: "gmail:abc",
      })
    ).toBe("EMAIL_REPLY");
    expect(
      resolveCardWorkflowType({
        workflow_type: "PORTAL_PLATFORM",
        card_type: "DEAL_REPLY",
        channel: "portal",
        imap_ref: "imap:INBOX:133169",
      })
    ).toBe("PORTAL_PLATFORM");
    expect(
      resolveCardWorkflowType({
        card_type: "PORTAL_ASSIST",
        channel: "portal",
      })
    ).toBe("PORTAL_ASSIST");

    expect(statusForChoice("Mark Replied")).toBe("replied");
    expect(statusForChoice("Follow Up 3d")).toBe("followup_3d");
    expect(statusForChoice("Pass")).toBe("closed");

    expect(isCardPending({ status: "HOT" })).toBe(true);
    expect(isCardPending({ status: "replied" })).toBe(false);
    expect(isCardPending({ status: "followup_3d" })).toBe(false);
    expect(isCardPending({ status: "closed" })).toBe(false);

    expect(normalizeHistoryDirection("Inbound")).toBe("INBOUND");
    expect(normalizeHistoryDirection("OUTBOUND")).toBe("OUTBOUND");
    expect(formatHistoryChannelLabel("Email")).toBe("✉️ Email");
    expect(formatHistoryChannelLabel("Portal")).toBe("🌐 Portal");
    expect(formatHistoryChannelLabel("Playwright")).toBe("🤖 Playwright");
  });

  it("sorts active deal cards by urgency-first order and re-indexes after archive", () => {
    const unsorted: PasteCard[] = [
      {
        id: "hn",
        card_type: "DEAL_REPLY",
        workflow_type: "EMAIL_REPLY",
        title: "HN",
        company: "HN",
        role: "CTO Launch Post",
        url: "https://news.ycombinator.com/item?id=50910047",
        paste_pitch: "Follow up",
        status: "WARM",
        score: 90,
        next_action: "Await role scope details",
        imap_ref: "gmail:1a27eb9c643f91f0",
      },
      {
        id: "contra",
        card_type: "DEAL_REPLY",
        workflow_type: "PORTAL_PLATFORM",
        title: "Contra",
        company: "Contra",
        role: "Audit Sprint",
        url: "https://contra.com",
        paste_pitch: "Confirm scope",
        status: "WARM",
        score: 100,
        next_action: "Check Contra WARM inbound",
      },
      {
        id: "wtf",
        card_type: "DEAL_REPLY",
        workflow_type: "PORTAL_PLATFORM",
        title: "We The Flywheel",
        company: "We The Flywheel",
        role: "AI-Native Tech & Growth Director",
        url: "https://wetheflywheel.com",
        paste_pitch: "Confirm receipt",
        status: "HOT",
        score: 87,
        next_action: "Complete 30-min timed assessment",
      },
      {
        id: "dualtee",
        card_type: "DEAL_REPLY",
        workflow_type: "EMAIL_REPLY",
        title: "Dualtee / micro1",
        company: "Dualtee / micro1",
        role: "AI Design Docs",
        url: "https://www.micro1.ai",
        paste_pitch: "Reply",
        status: "WARM",
        score: 88,
        channel: "email",
        imap_ref: "imap:INBOX:133169",
        next_action: "Review Dualtee / micro1 details",
      },
      {
        id: "ateam",
        card_type: "DEAL_REPLY",
        workflow_type: "PORTAL_PLATFORM",
        title: "A.Team",
        company: "A.Team",
        role: "Builder Network",
        url: "https://platform.a.team",
        paste_pitch: "Reply",
        status: "HOT",
        score: 95,
        next_action: "Read HOT inbound in platform.a.team",
      },
      {
        id: "halfrad",
        card_type: "DEAL_REPLY",
        workflow_type: "EMAIL_REPLY",
        title: "half radiation llc",
        company: "half radiation llc",
        role: "Security Audit",
        url: "",
        paste_pitch: "Repo nudge",
        status: "HOT",
        score: 90,
        channel: "email",
        imap_ref: "gmail:1a27b344b9aa4eab",
        next_action: "Await read-only repo access (grduggan) to start 3-4h audit",
        history: [
          { timestamp: "2026-12-15 09:24", direction: "OUTBOUND", channel: "Email", summary: "Initial outreach" },
          { timestamp: "2026-12-15 09:31", direction: "INBOUND", channel: "Email", summary: "Inbound reply" },
          { timestamp: "2026-12-15 11:35", direction: "OUTBOUND", channel: "Email", summary: "Accepted $450" },
        ],
      },
    ];

    const { dealReplies } = partitionContractOpsCards(unsorted);
    expect(dealReplies.map((c) => c.company)).toEqual([
      "half radiation llc",
      "A.Team",
      "Dualtee / micro1",
      "We The Flywheel",
      "Contra",
      "HN",
    ]);
    expect(dealReplies[0].history).toHaveLength(3);
    expect(resolveCardWorkflowType(dealReplies[2])).toBe("EMAIL_REPLY");
    expect(
      resolveCardWorkflowType({
        ...dealReplies[1],
        workflow_type: undefined,
        channel: undefined,
        imap_ref: "imap:INBOX:133142",
      })
    ).toBe("EMAIL_REPLY");
    expect(
      resolveCardWorkflowType({
        ...dealReplies[3],
        workflow_type: undefined,
        channel: undefined,
        imap_ref: "gmail:1a27b4b41f76407f",
      })
    ).toBe("EMAIL_REPLY");
    expect(
      resolveCardWorkflowType({
        ...dealReplies[5],
        workflow_type: undefined,
        channel: "portal",
        imap_ref: undefined,
      })
    ).toBe("PORTAL_PLATFORM");

    // Archive #1 -> #2 (A.Team) dynamically becomes #1
    const remaining = sortDealsByUrgency(dealReplies.filter((c) => c.id !== "halfrad"));
    expect(remaining[0].company).toBe("A.Team");
    expect(remaining).toHaveLength(5);
  });

  it("sorts 4 tiers deterministically: EMAIL_REPLY -> EMAIL_OUTREACH -> PORTAL -> LOW / STALE", () => {
    const cards: PasteCard[] = [
      {
        id: "low-1",
        card_type: "PORTAL_ASSIST",
        workflow_type: "PORTAL_ASSIST",
        company: "LowCo",
        role: "Platform Eng",
        title: "LowCo — Platform Eng",
        url: "https://low.example",
        score: 70,
        status: "LOW",
        tier_badge: "LOW / STALE",
        paste_pitch: "Hi there",
      },
      {
        id: "portal-1",
        card_type: "PORTAL_ASSIST",
        workflow_type: "PORTAL_ASSIST",
        company: "PortalCo",
        role: "AI Engineer",
        title: "PortalCo — AI Engineer",
        url: "https://portal.example",
        score: 82,
        status: "READY",
        paste_pitch: "Hi there",
      },
      {
        id: "outreach-1",
        card_type: "EMAIL_OUTREACH",
        workflow_type: "EMAIL_OUTREACH",
        company: "OutreachCo",
        role: "Staff AI Architect",
        title: "OutreachCo — Staff AI Architect",
        url: "",
        score: 85,
        status: "READY",
        paste_pitch: "Hi there\n\nBest,\nGreg",
        guided_reply: "Hi there\n\nBest,\nGreg",
        imap_ref: "outreach:outreachco",
      },
      {
        id: "reply-1",
        card_type: "DEAL_REPLY",
        workflow_type: "EMAIL_REPLY",
        company: "A.Team",
        role: "Builder",
        title: "A.Team — Builder",
        url: "",
        score: 95,
        status: "HOT",
        paste_pitch: "Hi there\n\nBest,\nGreg",
        guided_reply: "Hi there\n\nBest,\nGreg",
        imap_ref: "imap:INBOX:133142",
      },
    ];
    const sorted = sortPocketRadarDeck(cards);
    expect(sorted.map((c) => c.id)).toEqual(["reply-1", "outreach-1", "portal-1", "low-1"]);
    expect(resolveCardWorkflowType(cards[2])).toBe("EMAIL_OUTREACH");
    expect(isLowOrStaleCard(cards[0])).toBe(true);
    expect(isLowOrStaleCard(cards[2])).toBe(false);
  });

  it("routes INFO_ACTION / INFO_SETUP platform setup cards into dealReplies with INFO_SETUP workflow", () => {
    const cards: PasteCard[] = [
      {
        id: "setup-contra",
        card_type: "INFO_ACTION",
        workflow_type: "INFO_SETUP",
        company: "Contra",
        role: "Wallet & Payout Setup",
        title: "Contra — Wallet & Payout Setup",
        url: "https://contra.com",
        portal_url: "https://contra.com",
        score: 82,
        status: "INFO",
        paste_pitch: "",
        next_action: "Complete Contra wallet & payout setup so you're cleared to receive sprint payments.",
      },
    ];
    expect(resolveCardWorkflowType(cards[0])).toBe("INFO_SETUP");
    const { dealReplies, portalAssists } = partitionContractOpsCards(cards);
    expect(dealReplies.map((c) => c.id)).toEqual(["setup-contra"]);
    expect(portalAssists).toHaveLength(0);
  });

  it("computes NEXT vs WAIT turn_state from history and sorts NEXT strictly above WAIT within each zone", () => {
    const cards: PasteCard[] = [
      {
        id: "hn-wait",
        card_type: "DEAL_REPLY",
        workflow_type: "EMAIL_REPLY",
        company: "HN",
        role: "Dec 2026 Thread",
        title: "HN — Dec 2026 Thread",
        url: "",
        score: 90,
        status: "WARM",
        paste_pitch: "Hi",
        history: [
          { timestamp: "2026-12-16", direction: "INBOUND", channel: "Email", summary: "Inbound" },
          { timestamp: "2026-12-16", direction: "OUTBOUND", channel: "Email", summary: "Sent resume" },
        ],
      },
      {
        id: "flywheel-next",
        card_type: "DEAL_REPLY",
        workflow_type: "EMAIL_REPLY",
        company: "We The Flywheel",
        role: "AI Engineer",
        title: "We The Flywheel — AI Engineer",
        url: "",
        score: 87,
        status: "HOT",
        paste_pitch: "Hi",
        history: [
          { timestamp: "2026-12-15", direction: "OUTBOUND", channel: "Email", summary: "Applied" },
          { timestamp: "2026-12-15", direction: "INBOUND", channel: "Email", summary: "Assessment invite" },
        ],
      },
      {
        id: "portal-low",
        card_type: "PORTAL_ASSIST",
        workflow_type: "PORTAL_ASSIST",
        company: "LowPortal",
        role: "Eng",
        title: "LowPortal — Eng",
        url: "https://low.example",
        score: 70,
        status: "LOW",
        tier_badge: "LOW / STALE",
        paste_pitch: "Hi",
      },
      {
        id: "portal-ready",
        card_type: "PORTAL_ASSIST",
        workflow_type: "PORTAL_ASSIST",
        company: "ReadyPortal",
        role: "Staff Eng",
        title: "ReadyPortal — Staff Eng",
        url: "https://ready.example",
        score: 83,
        status: "READY",
        paste_pitch: "Hi",
      },
    ];
    expect(resolveCardTurnState(cards[0])).toBe("WAIT");
    expect(resolveCardTurnState(cards[1])).toBe("NEXT");
    expect(resolveCardTurnState(cards[3])).toBe("NEXT");

    const { emailLeads, portalLeads } = partitionDeckZones(cards);
    expect(emailLeads.map((c) => c.id)).toEqual(["flywheel-next"]);
    expect(portalLeads.map((c) => c.id)).toEqual(["portal-ready", "portal-low"]);

    const structured = partitionStructuredDeck([
      ...cards,
      {
        id: "w2-ready",
        card_type: "PORTAL_ASSIST",
        workflow_type: "PORTAL_ASSIST",
        company: "Acme Corp",
        role: "Staff AI Engineer (Full-Time W2)",
        title: "Acme Corp — Staff AI Engineer (Full-Time W2)",
        url: "https://linkedin.com/jobs/view/123",
        score: 80,
        status: "READY",
        paste_pitch: "Hi",
      },
    ]);
    expect(structured.emailLeads.map((c) => c.id)).toEqual(["flywheel-next"]);
    expect(structured.waitingDoneLeads.map((c) => c.id)).toEqual(["hn-wait"]);
    expect(structured.contractLeads.map((c) => c.id)).toEqual(["portal-ready"]);
    expect(structured.w2Leads.map((c) => c.id)).toEqual(["w2-ready"]);
    expect(structured.backfillLeads.map((c) => c.id)).toEqual(["portal-low"]);
    expect(resolveEngagementTrack(structured.w2Leads[0])).toBe("W2");
    expect(resolveScoreTier(structured.backfillLeads[0])).toBe("BACKFILL_65_74");
  });

  it("formats tappable funnel pill explanations with real PST timestamps", () => {
    const funnel: ContractOpsFunnel = {
      schema_version: "1.0",
      generated_at: "2026-12-17T22:31:00Z",
      last_scraped_at: "2026-12-17T22:31:00Z",
      last_wave_at: "2026-12-17T23:45:00Z",
      summary: {
        scraped_total: 50,
        qualified_75_plus: 30,
        quarantined_low_score: 20,
        emailed_count: 11,
        auto_posted_ats_count: 2,
        portal_assist_pending: 14,
        followups_sent: 0,
        replies_hot: 1,
        daily_cap_used: 0,
        daily_cap_limit: 25,
      },
      leads: [],
    };
    const q = getFunnelPillExplanation("quarantined", funnel);
    expect(q.title).toContain("Quarantined");
    expect(q.description).toContain("70-point");
    expect(q.timestampLabel).toContain("2026-12-17 14:31 PST");

    const s = getFunnelPillExplanation("sent_today", funnel);
    expect(s.title).toBe("Sent Today");
    expect(s.timestampLabel).toContain("2026-12-17 15:45 PST");
  });

  it("computes deterministic Executive Telemetry Board fallbacks without undefined values", () => {
    const board = resolveExecTelemetryBoard({
      funnel: undefined,
      deckCards: [
        {
          id: "c1",
          title: "Alpha",
          company: "Alpha",
          role: "Principal AI Architect",
          url: "https://example.com/1",
          comp_tier: "T4_150_PLUS",
          turn_state: "NEXT",
          paste_pitch: "Pitch",
          status: "HOT",
        },
        {
          id: "c2",
          title: "Beta",
          company: "Beta",
          role: "Senior Engineer",
          url: "https://example.com/2",
          comp_tier: "T3_115_149",
          turn_state: "NEXT",
          paste_pitch: "Pitch",
          status: "WARM",
        },
      ],
      sentDoneDeals: [
        {
          id: "c3",
          title: "Gamma",
          company: "Gamma",
          role: "Contract Dev",
          url: "https://example.com/3",
          comp_tier: "T2_90_114",
          turn_state: "WAIT",
          paste_pitch: "Pitch",
          status: "WARM",
        },
        {
          id: "c4",
          title: "Delta",
          company: "Delta",
          role: "Quick Strike",
          url: "https://example.com/4",
          comp_tier: "T1_75_89",
          is_done: true,
          paste_pitch: "Pitch",
          status: "SENT_ACKED",
        },
      ],
      resolveTier: (c) => (c.comp_tier as "T4_150_PLUS") || "T2_90_114",
      snapshotGeneratedAt: "2026-12-18T18:30:00Z",
      now: new Date("2026-12-18T18:30:00Z"),
    });
    expect(board.lastWaveAt).toBe("10:30");
    expect(board.nextWaveAt).toBe("11:30");
    expect(board.tierCounts).toEqual({
      T4_150_PLUS: 1,
      T3_115_149: 1,
      T2_90_114: 0,
      T1_75_89: 0,
    });
    expect(board.awaitingYouNext).toBe(2);
    expect(board.awaitingReplyWait).toBe(1);
    expect(board.closedDone).toBe(1);
    expect(board.recentRuns.length).toBeGreaterThanOrEqual(1);
  });
});
