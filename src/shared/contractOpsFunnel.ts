import type {
  ContractOpsFunnel,
  ContractOpsFunnelLead,
  ContractOpsFunnelStage,
} from "./types";

export interface FunnelStageMeta {
  id: ContractOpsFunnelStage;
  label: string;
}

export const FUNNEL_STAGES: readonly FunnelStageMeta[] = [
  { id: "scraped", label: "Scraped" },
  { id: "qualified", label: "Qualified 75+" },
  { id: "emailed", label: "Emailed" },
  { id: "auto_posted", label: "Auto-Posted" },
  { id: "manual_assist", label: "Manual Assist" },
  { id: "followups", label: "Follow-Ups" },
  { id: "hot_replies", label: "Hot Replies" },
];

export function getFunnelStageCount(
  funnel: ContractOpsFunnel | undefined,
  stage: ContractOpsFunnelStage
): number {
  const s = funnel?.summary;
  if (!s) return 0;
  switch (stage) {
    case "scraped":
      return s.scraped_total ?? 0;
    case "qualified":
      return s.qualified_75_plus ?? 0;
    case "emailed":
      return s.emailed_count ?? 0;
    case "auto_posted":
      return s.auto_posted_ats_count ?? 0;
    case "manual_assist":
      return s.portal_assist_pending ?? 0;
    case "followups":
      return (s.followups_sent ?? 0) + (s.followups_queued ?? 0);
    case "hot_replies":
      return s.replies_hot ?? 0;
  }
}

export function filterFunnelLeadsByStage(
  leads: readonly ContractOpsFunnelLead[],
  stage: ContractOpsFunnelStage,
  minDispatchScore = 75
): ContractOpsFunnelLead[] {
  return leads.filter((lead) => {
    const route = String(lead.route || "").toUpperCase();
    const status = String(lead.status || "").toUpperCase();
    const replyStatus = String(lead.reply_status || "");
    switch (stage) {
      case "scraped":
        return true;
      case "qualified":
        return typeof lead.score === "number" && lead.score >= minDispatchScore;
      case "emailed":
        return route === "EMAIL_DIRECT";
      case "auto_posted":
        return route === "ATS_PLAYWRIGHT";
      case "manual_assist":
        return (
          route === "PORTAL_ASSIST" &&
          status !== "APPLIED" &&
          status !== "REPLIED" &&
          status !== "ACCEPTED" &&
          status !== "CLOSED"
        );
      case "followups":
        return Boolean(lead.last_followup_at) || /followup/i.test(status);
      case "hot_replies":
        return (
          status === "REPLIED" ||
          status === "ACCEPTED" ||
          /replied|accepted/i.test(replyStatus)
        );
    }
  });
}

export function resolveLeadHref(lead: ContractOpsFunnelLead): string | null {
  const raw = String(lead.url || "").trim();
  if (/^https?:\/\/\S+$/i.test(raw)) {
    return raw;
  }
  return null;
}

export function cleanFunnelText(raw: string | undefined | null): string {
  if (!raw) return "";
  return raw.replace(/\*\*|`/g, "").trim();
}
