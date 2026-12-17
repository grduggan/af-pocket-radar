import { describe, expect, it } from "vitest";
import {
  cleanFunnelText,
  computeContractOpsStatusStrip,
  filterFunnelLeadsByStage,
  formatHistoryChannelLabel,
  FUNNEL_STAGES,
  getFunnelStageCount,
  isCardPending,
  normalizeHistoryDirection,
  partitionContractOpsCards,
  resolveCardWorkflowType,
  resolveDealBadgeTone,
  resolveLeadHref,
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
});
