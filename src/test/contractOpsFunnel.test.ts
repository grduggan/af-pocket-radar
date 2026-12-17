import { describe, expect, it } from "vitest";
import {
  cleanFunnelText,
  filterFunnelLeadsByStage,
  FUNNEL_STAGES,
  getFunnelStageCount,
  resolveLeadHref,
} from "../shared/contractOpsFunnel";
import type { ContractOpsFunnel, ContractOpsFunnelLead } from "../shared/types";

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
});
