import type {
  ContractOpsDispatchWave,
  ContractOpsFunnel,
  ContractOpsFunnelLead,
  ContractOpsFunnelStage,
  PasteCard,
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

export function getQuarantinedCount(funnel: ContractOpsFunnel | undefined): number {
  const s = funnel?.summary;
  if (!s) return 0;
  if (typeof s.quarantined_low_score === "number" && Number.isFinite(s.quarantined_low_score)) {
    return Math.max(0, s.quarantined_low_score);
  }
  const scraped = Number(s.scraped_total ?? 0) || 0;
  const qualified = Number(s.qualified_75_plus ?? 0) || 0;
  return Math.max(0, scraped - qualified);
}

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

const TERMINAL_CARD_STATUSES = new Set([
  "applied",
  "skipped",
  "sent",
  "done",
  "closed",
  "replied",
  "held_3d",
  "snoozed_3d",
  "followup_3d",
  "snoozed",
]);

export type CardWorkflowType =
  | "EMAIL_REPLY"
  | "EMAIL_OUTREACH"
  | "PORTAL_PLATFORM"
  | "PORTAL_ASSIST"
  | "INFO_SETUP";

export function resolveCardWorkflowType(
  card: Pick<PasteCard, "workflow_type" | "card_type" | "channel" | "imap_ref">
): CardWorkflowType {
  const explicit = String(card.workflow_type || "").trim().toUpperCase();
  if (
    explicit === "EMAIL_REPLY" ||
    explicit === "EMAIL_OUTREACH" ||
    explicit === "PORTAL_PLATFORM" ||
    explicit === "PORTAL_ASSIST" ||
    explicit === "INFO_SETUP"
  ) {
    return explicit;
  }
  const cardType = String(card.card_type || "").trim().toUpperCase();
  if (cardType === "INFO_ACTION") {
    return "INFO_SETUP";
  }
  if (cardType === "EMAIL_OUTREACH") {
    return "EMAIL_OUTREACH";
  }
  if (cardType !== "DEAL_REPLY") {
    return "PORTAL_ASSIST";
  }
  const ch = String(card.channel || "").trim().toLowerCase();
  if (ch === "portal") return "PORTAL_PLATFORM";
  return card.imap_ref ? "EMAIL_REPLY" : "PORTAL_PLATFORM";
}

export function isLowOrStaleCard(
  card: Pick<PasteCard, "score" | "status" | "tier_badge">
): boolean {
  const st = String(card.status || "").trim().toUpperCase();
  const tb = String(card.tier_badge || "").trim().toUpperCase();
  const sc = card.score != null ? Number(card.score) : NaN;
  return (
    (!Number.isNaN(sc) && sc > 0 && sc < 75) ||
    st === "LOW" ||
    st === "STALE" ||
    st === "COLD" ||
    tb.includes("LOW") ||
    tb.includes("STALE")
  );
}

export function computeDealUrgencyTier(
  card: Pick<PasteCard, "company" | "next_action" | "status" | "workflow_type" | "imap_ref">
): number {
  const comp = String(card.company || "").toLowerCase();
  const nextAct = String(card.next_action || "").toLowerCase();
  const status = String(card.status || "").toUpperCase();
  const wf = resolveCardWorkflowType(card as PasteCard);

  if (comp.includes("half radiation") || nextAct.includes("repo access") || nextAct.includes("accepted")) {
    return 1;
  }
  if (comp.includes("a.team") || (status === "HOT" && nextAct.includes("inbound"))) {
    return 2;
  }
  if (comp.includes("dualtee") || comp.includes("micro1") || (wf === "EMAIL_REPLY" && comp !== "hn")) {
    return 3;
  }
  if (comp.includes("flywheel") || nextAct.includes("assessment")) {
    return 4;
  }
  if (comp.includes("contra") || wf === "PORTAL_PLATFORM") {
    return 5;
  }
  return 6;
}

export function sortDealsByUrgency(cards: readonly PasteCard[]): PasteCard[] {
  return [...cards].sort((a, b) => {
    const tierDiff = computeDealUrgencyTier(a) - computeDealUrgencyTier(b);
    if (tierDiff !== 0) return tierDiff;
    const scoreDiff = Number(b.score ?? 0) - Number(a.score ?? 0);
    if (scoreDiff !== 0) return scoreDiff;
    return String(a.company || "").localeCompare(String(b.company || ""));
  });
}

export function sortPocketRadarDeck(cards: readonly PasteCard[]): PasteCard[] {
  const deckTier = (card: PasteCard): number => {
    if (isLowOrStaleCard(card)) return 3;
    const wf = resolveCardWorkflowType(card);
    const ct = String(card.card_type || "").trim().toUpperCase();
    if (ct === "DEAL_REPLY" && wf === "EMAIL_REPLY") return 0;
    if (wf === "EMAIL_OUTREACH") return 1;
    return 2;
  };
  return [...cards].sort((a, b) => {
    const dtDiff = deckTier(a) - deckTier(b);
    if (dtDiff !== 0) return dtDiff;
    if (deckTier(a) === 0) {
      const tierDiff = computeDealUrgencyTier(a) - computeDealUrgencyTier(b);
      if (tierDiff !== 0) return tierDiff;
    }
    const scoreDiff = Number(b.score ?? 0) - Number(a.score ?? 0);
    if (scoreDiff !== 0) return scoreDiff;
    return String(a.company || "").localeCompare(String(b.company || ""));
  });
}

export function normalizeHistoryDirection(direction?: string): "INBOUND" | "OUTBOUND" {
  return String(direction || "").trim().toLowerCase() === "inbound" ? "INBOUND" : "OUTBOUND";
}

export function formatHistoryChannelLabel(channel?: string): string {
  const norm = String(channel || "").trim().toLowerCase();
  if (norm.includes("playwright") || norm === "ats") return "🤖 Playwright";
  if (norm.includes("portal")) return "🌐 Portal";
  return "✉️ Email";
}

export function isCardPending(card: Pick<PasteCard, "status">): boolean {
  return !TERMINAL_CARD_STATUSES.has(String(card.status || "").trim().toLowerCase());
}

export function partitionContractOpsCards(cards: readonly PasteCard[] | undefined): {
  dealReplies: PasteCard[];
  portalAssists: PasteCard[];
} {
  const dealReplies: PasteCard[] = [];
  const portalAssists: PasteCard[] = [];
  for (const card of cards ?? []) {
    if (!isCardPending(card)) continue;
    const type = String(card.card_type || "PORTAL_ASSIST").trim().toUpperCase();
    if (type === "DEAL_REPLY" || type === "EMAIL_OUTREACH" || type === "INFO_ACTION") {
      dealReplies.push(card);
    } else {
      portalAssists.push(card);
    }
  }
  return { dealReplies: sortDealsByUrgency(dealReplies), portalAssists };
}

export function resolveDealBadgeTone(status?: string): "hot" | "warm" | "neutral" {
  const norm = String(status || "").trim().toUpperCase();
  if (norm === "HOT" || norm.includes("HOT")) return "hot";
  if (norm === "WARM" || norm.includes("WARM")) return "warm";
  return "neutral";
}

export interface ContractOpsStatusStrip {
  sentToday: string;
  hotDeals: number;
  buffer: string;
  nextWave: string;
}

export function computeContractOpsStatusStrip(
  funnel: ContractOpsFunnel | undefined,
  wave: ContractOpsDispatchWave | undefined,
  dealReplies: readonly PasteCard[],
  now: Date = new Date()
): ContractOpsStatusStrip {
  const capUsed = funnel?.summary?.daily_cap_used ?? 0;
  const capLimit = funnel?.summary?.daily_cap_limit ?? 25;
  const bufferReady = wave?.ready_count ?? 0;

  // Next scheduled wave window (08:30, 11:30, 14:30, 17:30 PST)
  const pstMinutes = ((now.getUTCHours() - 8 + 24) % 24) * 60 + now.getUTCMinutes();
  const windows = [
    { mins: 8 * 60 + 30, label: "08:30" },
    { mins: 11 * 60 + 30, label: "11:30" },
    { mins: 14 * 60 + 30, label: "14:30" },
    { mins: 17 * 60 + 30, label: "17:30" },
  ];
  const next = windows.find((w) => w.mins > pstMinutes) ?? windows[0];

  return {
    sentToday: `${capUsed}/${capLimit}`,
    hotDeals: dealReplies.length,
    buffer: `${Math.min(bufferReady, 15)}/15`,
    nextWave: `${next.label} PST`,
  };
}
