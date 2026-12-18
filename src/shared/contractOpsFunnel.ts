import type {
  CompTierKey,
  ContractOpsDispatchWave,
  ContractOpsFunnel,
  ContractOpsFunnelLead,
  ContractOpsFunnelStage,
  ContractOpsTierCounts,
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

export type TurnState = "NEXT" | "WAIT";

export function resolveCardTurnState(
  card: Pick<PasteCard, "turn_state" | "history" | "status">
): TurnState {
  const explicit = String(card.turn_state || "").trim().toUpperCase();
  if (explicit === "NEXT" || explicit === "WAIT") {
    return explicit;
  }
  const hist = Array.isArray(card.history) ? card.history : [];
  if (hist.length === 0) return "NEXT";
  const last = hist[hist.length - 1];
  const dir = normalizeHistoryDirection(last?.direction);
  const st = String(card.status || "").trim().toUpperCase();
  if (dir === "OUTBOUND" && !st.includes("FOLLOWUP")) {
    return "WAIT";
  }
  return "NEXT";
}

export function isEmailZoneWorkflow(wf: CardWorkflowType): boolean {
  return wf === "EMAIL_REPLY" || wf === "EMAIL_OUTREACH" || wf === "INFO_SETUP";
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
    const turnA = resolveCardTurnState(a) === "NEXT" ? 0 : 1;
    const turnB = resolveCardTurnState(b) === "NEXT" ? 0 : 1;
    if (turnA !== turnB) return turnA - turnB;
    if (deckTier(a) === 0) {
      const tierDiff = computeDealUrgencyTier(a) - computeDealUrgencyTier(b);
      if (tierDiff !== 0) return tierDiff;
    }
    const scoreDiff = Number(b.score ?? 0) - Number(a.score ?? 0);
    if (scoreDiff !== 0) return scoreDiff;
    return String(a.company || "").localeCompare(String(b.company || ""));
  });
}

export type EngagementTrack = "CONTRACT" | "W2";
export type ScoreTier = "QUALIFIED_75_PLUS" | "BACKFILL_65_74";

const CONTRACT_TRACK_RE =
  /\b(contract|c2c|corp[- ]to[- ]corp|1099|sprint|advisory|fractional|freelance|consultant|consulting|interim|part[- ]time|hourly|staffing|solutions|talent|recruiting|recruitment)\b/i;
const W2_TRACK_RE = /\b(w-?2|full[- ]time|fte|salaried|permanent)\b/i;

export function resolveScoreTier(
  card: Pick<PasteCard, "score" | "status" | "tier_badge" | "score_tier">
): ScoreTier {
  const explicit = String(card.score_tier || "").trim().toUpperCase();
  if (explicit === "QUALIFIED_75_PLUS" || explicit === "BACKFILL_65_74") {
    return explicit;
  }
  return isLowOrStaleCard(card) ? "BACKFILL_65_74" : "QUALIFIED_75_PLUS";
}

export function resolveEngagementTrack(
  card: Pick<
    PasteCard,
    "engagement_track" | "card_type" | "company" | "role" | "title" | "assist_reason" | "next_action" | "deal_value" | "url"
  >
): EngagementTrack {
  const explicit = String(card.engagement_track || "").trim().toUpperCase();
  if (explicit === "CONTRACT" || explicit === "W2") {
    return explicit;
  }
  const ct = String(card.card_type || "").trim().toUpperCase();
  const comp = String(card.company || "").toLowerCase();
  if (
    ct === "DEAL_REPLY" ||
    ct === "INFO_ACTION" ||
    comp.includes("flywheel") ||
    comp.includes("contra") ||
    comp.includes("a.team") ||
    comp.includes("micro1") ||
    comp.includes("dualtee")
  ) {
    return "CONTRACT";
  }
  const meta = [
    card.company,
    card.role,
    card.title,
    card.assist_reason,
    card.next_action,
    card.deal_value,
    card.url,
  ]
    .filter(Boolean)
    .join(" ");
  const hasContract = CONTRACT_TRACK_RE.test(meta);
  const hasW2 = W2_TRACK_RE.test(meta);
  if (hasW2 && !hasContract) {
    return "W2";
  }
  return "CONTRACT";
}

export function partitionDeckZones(cards: readonly PasteCard[]): {
  emailLeads: PasteCard[];
  portalLeads: PasteCard[];
} {
  const emailRaw: PasteCard[] = [];
  const portalRaw: PasteCard[] = [];
  for (const card of cards) {
    const wf = resolveCardWorkflowType(card);
    if (isEmailZoneWorkflow(wf)) {
      if (resolveCardTurnState(card) === "NEXT" && card.zone !== "DONE") {
        emailRaw.push(card);
      }
    } else {
      portalRaw.push(card);
    }
  }
  const sortZone = (list: PasteCard[]): PasteCard[] =>
    [...list].sort((a, b) => {
      const lowA = isLowOrStaleCard(a) ? 1 : 0;
      const lowB = isLowOrStaleCard(b) ? 1 : 0;
      if (lowA !== lowB) return lowA - lowB;
      const turnA = resolveCardTurnState(a) === "NEXT" ? 0 : 1;
      const turnB = resolveCardTurnState(b) === "NEXT" ? 0 : 1;
      if (turnA !== turnB) return turnA - turnB;
      const flyA = String(a.company || "").toLowerCase().includes("flywheel") ? 0 : 1;
      const flyB = String(b.company || "").toLowerCase().includes("flywheel") ? 0 : 1;
      if (flyA !== flyB) return flyA - flyB;
      const wfA = resolveCardWorkflowType(a);
      const wfB = resolveCardWorkflowType(b);
      const wfRank = (wf: CardWorkflowType): number => {
        if (wf === "EMAIL_REPLY") return 0;
        if (wf === "EMAIL_OUTREACH") return 1;
        if (wf === "INFO_SETUP") return 2;
        if (wf === "PORTAL_PLATFORM") return 0;
        return 1;
      };
      const wrDiff = wfRank(wfA) - wfRank(wfB);
      if (wrDiff !== 0) return wrDiff;
      if (wfA === "EMAIL_REPLY" && wfB === "EMAIL_REPLY") {
        const urgDiff = computeDealUrgencyTier(a) - computeDealUrgencyTier(b);
        if (urgDiff !== 0) return urgDiff;
      }
      const scoreDiff = Number(b.score ?? 0) - Number(a.score ?? 0);
      if (scoreDiff !== 0) return scoreDiff;
      return String(a.company || "").localeCompare(String(b.company || ""));
    });

  return {
    emailLeads: sortZone(emailRaw),
    portalLeads: sortZone(portalRaw),
  };
}

export function partitionStructuredDeck(cards: readonly PasteCard[]): {
  emailLeads: PasteCard[];
  contractLeads: PasteCard[];
  w2Leads: PasteCard[];
  backfillLeads: PasteCard[];
  waitingDoneLeads: PasteCard[];
} {
  const emailRaw: PasteCard[] = [];
  const contractRaw: PasteCard[] = [];
  const w2Raw: PasteCard[] = [];
  const backfillRaw: PasteCard[] = [];
  const waitingDoneRaw: PasteCard[] = [];

  for (const card of cards) {
    const st = String(card.status || "").trim().toUpperCase();
    const turn = resolveCardTurnState(card);
    const isWaitOrDone =
      Boolean(card.is_done || card.sent_at || st === "SENT_ACKED" || card.zone === "DONE") ||
      turn === "WAIT";
    if (isWaitOrDone) {
      waitingDoneRaw.push(card);
      continue;
    }
    const wf = resolveCardWorkflowType(card);
    if (isEmailZoneWorkflow(wf)) {
      emailRaw.push(card);
      continue;
    }
    if (resolveScoreTier(card) === "BACKFILL_65_74") {
      backfillRaw.push(card);
      continue;
    }
    if (resolveEngagementTrack(card) === "W2") {
      w2Raw.push(card);
    } else {
      contractRaw.push(card);
    }
  }

  const sortPortal = (list: PasteCard[]): PasteCard[] =>
    [...list].sort((a, b) => {
      const flyA = String(a.company || "").toLowerCase().includes("flywheel") ? 0 : 1;
      const flyB = String(b.company || "").toLowerCase().includes("flywheel") ? 0 : 1;
      if (flyA !== flyB) return flyA - flyB;
      const scoreDiff = Number(b.score ?? 0) - Number(a.score ?? 0);
      if (scoreDiff !== 0) return scoreDiff;
      return String(a.company || "").localeCompare(String(b.company || ""));
    });

  return {
    emailLeads: partitionDeckZones(emailRaw).emailLeads,
    contractLeads: sortPortal(contractRaw),
    w2Leads: sortPortal(w2Raw),
    backfillLeads: sortPortal(backfillRaw),
    waitingDoneLeads: waitingDoneRaw,
  };
}

export type FunnelPillId =
  | "scraped"
  | "quarantined"
  | "qualified"
  | "emailed"
  | "hot_replies"
  | "sent_today";

export function formatFunnelTimestampPst(iso?: string): string {
  if (!iso) return "Pending sync";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const d = new Date(ms);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")} PST`;
}

export function getFunnelPillExplanation(
  pillId: FunnelPillId,
  funnel: ContractOpsFunnel | undefined
): { title: string; description: string; timestampLabel: string } {
  const scrapedTs = formatFunnelTimestampPst(funnel?.last_scraped_at || funnel?.generated_at);
  const waveTs = formatFunnelTimestampPst(funnel?.last_wave_at || funnel?.generated_at);
  switch (pillId) {
    case "scraped":
      return {
        title: "Scraped",
        description: "Total raw contract leads parsed across HN, ATS boards, and job feeds.",
        timestampLabel: `Last scan: ${scrapedTs}`,
      };
    case "quarantined":
      return {
        title: "Quarantined (<70)",
        description: "Automatically filtered out because they scored below your 70-point fit threshold.",
        timestampLabel: `Last scan: ${scrapedTs}`,
      };
    case "qualified":
      return {
        title: "Qualified (70+)",
        description: "Leads meeting your 70+ fit & rate floor, prioritized with 75+ at the top.",
        timestampLabel: `Last scan: ${scrapedTs}`,
      };
    case "emailed":
      return {
        title: "Emailed",
        description: "Leads routed to direct founder/recruiter email outreach or reply.",
        timestampLabel: `Last wave: ${waveTs}`,
      };
    case "hot_replies":
      return {
        title: "Hot Replies",
        description: "Active inbound email or platform threads with high-intent responses.",
        timestampLabel: `Last wave: ${waveTs}`,
      };
    case "sent_today":
      return {
        title: "Sent Today",
        description: "Outbound emails and applications dispatched today against your daily safety cap.",
        timestampLabel: `Last wave: ${waveTs}`,
      };
  }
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

  // Next scheduled wave window (05:30, 06:30, 07:30, 08:30, 11:30, 14:30, 16:30, 19:30 PST)
  const pstMinutes = ((now.getUTCHours() - 8 + 24) % 24) * 60 + now.getUTCMinutes();
  const windows = [
    { mins: 5 * 60 + 30, label: "05:30" },
    { mins: 6 * 60 + 30, label: "06:30" },
    { mins: 7 * 60 + 30, label: "07:30" },
    { mins: 8 * 60 + 30, label: "08:30" },
    { mins: 11 * 60 + 30, label: "11:30" },
    { mins: 14 * 60 + 30, label: "14:30" },
    { mins: 16 * 60 + 30, label: "16:30" },
    { mins: 19 * 60 + 30, label: "19:30" },
  ];
  const next = windows.find((w) => w.mins > pstMinutes) ?? windows[0];

  return {
    sentToday: `${capUsed}/${capLimit}`,
    hotDeals: dealReplies.length,
    buffer: `${Math.min(bufferReady, 15)}/15`,
    nextWave: `${next.label} PST`,
  };
}

export interface ExecTelemetryBoard {
  lastWaveAt: string;
  nextWaveAt: string;
  dailyCapUsed: number;
  dailyCapLimit: number;
  tierCounts: ContractOpsTierCounts;
  awaitingYouNext: number;
  awaitingReplyWait: number;
  followUpsSent: number;
  closedDone: number;
  hotReplies: number;
  filteredHeld: number;
  recentRuns: string[];
}

export function formatWaveHHMM(val?: string | null): string {
  const raw = String(val || "").trim();
  if (!raw) return "--:--";
  const hmMatch = raw.match(/^(\d{1,2}):(\d{2})$/);
  if (hmMatch) {
    return `${hmMatch[1].padStart(2, "0")}:${hmMatch[2]}`;
  }
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) return "--:--";
  const d = new Date(ms);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const hh = parts.find((p) => p.type === "hour")?.value ?? "00";
  const mm = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${hh === "24" ? "00" : hh}:${mm}`;
}

export function computeNextWavePstHHMM(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const hh = Number(parts.find((p) => p.type === "hour")?.value ?? "0") % 24;
  const mm = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  const curMins = hh * 60 + mm;
  const slots = [
    { mins: 8 * 60 + 30, label: "08:30" },
    { mins: 11 * 60 + 30, label: "11:30" },
    { mins: 14 * 60 + 30, label: "14:30" },
    { mins: 17 * 60 + 30, label: "17:30" },
  ];
  return (slots.find((s) => s.mins > curMins) ?? slots[0]).label;
}

export function resolveExecTelemetryBoard(params: {
  funnel: ContractOpsFunnel | undefined;
  deckCards: readonly PasteCard[];
  sentDoneDeals: readonly PasteCard[];
  resolveTier: (card: PasteCard) => CompTierKey;
  snapshotGeneratedAt?: string;
  now?: Date;
}): ExecTelemetryBoard {
  const { funnel, deckCards, sentDoneDeals, resolveTier, snapshotGeneratedAt, now = new Date() } = params;
  const lastWaveAt =
    formatWaveHHMM(funnel?.last_wave_at) !== "--:--"
      ? formatWaveHHMM(funnel?.last_wave_at)
      : formatWaveHHMM(funnel?.generated_at || snapshotGeneratedAt);
  const nextWaveAt =
    formatWaveHHMM(funnel?.next_wave_at) !== "--:--"
      ? formatWaveHHMM(funnel?.next_wave_at)
      : computeNextWavePstHHMM(now);
  const dailyCapUsed = Number(funnel?.summary?.daily_cap_used ?? 0) || 0;
  const dailyCapLimit = Number(funnel?.summary?.daily_cap_limit ?? 25) || 25;

  const computedTiers: ContractOpsTierCounts = {
    T4_150_PLUS: 0,
    T3_115_149: 0,
    T2_90_114: 0,
    T1_75_89: 0,
  };
  for (const c of deckCards) {
    const t = resolveTier(c);
    computedTiers[t] += 1;
  }
  const hasCanonicalCards = deckCards.length > 0 || sentDoneDeals.length > 0;
  const tierCounts: ContractOpsTierCounts = hasCanonicalCards
    ? computedTiers
    : funnel?.tier_counts
      ? {
          T4_150_PLUS: Number(funnel.tier_counts.T4_150_PLUS ?? computedTiers.T4_150_PLUS) || 0,
          T3_115_149: Number(funnel.tier_counts.T3_115_149 ?? computedTiers.T3_115_149) || 0,
          T2_90_114: Number(funnel.tier_counts.T2_90_114 ?? computedTiers.T2_90_114) || 0,
          T1_75_89: Number(funnel.tier_counts.T1_75_89 ?? computedTiers.T1_75_89) || 0,
        }
      : computedTiers;

  const computedNext = deckCards.filter((c) => resolveCardTurnState(c) === "NEXT").length;
  const computedWait = sentDoneDeals.filter(
    (c) => resolveCardTurnState(c) === "WAIT" && !c.is_done && !c.sent_at
  ).length;
  const computedDone = sentDoneDeals.filter(
    (c) =>
      Boolean(
        c.is_done ||
          c.sent_at ||
          ["SENT_ACKED", "CLOSED", "DONE", "PASSED", "CLOSED_REJECTED"].includes(
            String(c.status || "").toUpperCase()
          )
      )
  ).length;
  const computedHot = deckCards.filter(
    (c) =>
      resolveCardWorkflowType(c) === "EMAIL_REPLY" ||
      String(c.status || "").toUpperCase().includes("HOT")
  ).length;

  const awaitingYouNext = hasCanonicalCards
    ? computedNext
    : typeof funnel?.awaiting_you_next === "number"
      ? funnel.awaiting_you_next
      : computedNext;
  const awaitingReplyWait = hasCanonicalCards
    ? computedWait
    : typeof funnel?.awaiting_reply_wait === "number"
      ? funnel.awaiting_reply_wait
      : computedWait;
  const followUpsSent =
    typeof funnel?.follow_ups_sent === "number"
      ? funnel.follow_ups_sent
      : Number(funnel?.summary?.followups_sent ?? 0) || 0;
  const closedDone = hasCanonicalCards
    ? computedDone
    : typeof funnel?.closed_done === "number"
      ? funnel.closed_done
      : computedDone;
  const hotReplies = hasCanonicalCards
    ? computedHot
    : typeof funnel?.hot_replies === "number"
      ? funnel.hot_replies
      : Number(funnel?.summary?.replies_hot ?? 0) || 0;
  const filteredHeld =
    typeof funnel?.filtered_held === "number"
      ? funnel.filtered_held
      : getQuarantinedCount(funnel);

  const qualifiedCount = Number(funnel?.summary?.qualified_75_plus ?? deckCards.length) || 0;
  const recentRuns =
    Array.isArray(funnel?.recent_runs) && funnel.recent_runs.length > 0
      ? funnel.recent_runs.slice(0, 3)
      : [
          `${lastWaveAt !== "--:--" ? lastWaveAt : "Latest"} Wave · ${dailyCapUsed}/${dailyCapLimit} sent · +${qualifiedCount} qualified`,
        ];

  return {
    lastWaveAt,
    nextWaveAt,
    dailyCapUsed,
    dailyCapLimit,
    tierCounts,
    awaitingYouNext,
    awaitingReplyWait,
    followUpsSent,
    closedDone,
    hotReplies,
    filteredHeld,
    recentRuns,
  };
}
