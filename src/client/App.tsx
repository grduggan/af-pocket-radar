import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { scrollCardToTop } from "./scrollCardToTop";

export { scrollCardToTop };
import {
  applyFactoryOrder,
  cleanDisplayText,
  computeFactoryDeltaBadge,
  formatFactoryTitle,
  resolveFactoryEmoji,
  resolveFactoryHealth,
  resolveSnapshotFreshness,
  shouldActivateMouseDrag,
  shouldCancelTouchHold,
  TOUCH_DRAG_HOLD_MS,
} from "../shared/factoryHealth";
import { campusTheme } from "../shared/factoryPalette";
import {
  isLowOrStaleCard,
  normalizeHistoryDirection,
  partitionContractOpsCards,
  partitionStructuredDeck,
  resolveCardTurnState,
  resolveCardWorkflowType,
  resolveDealBadgeTone,
  resolveExecTelemetryBoard,
  sortPocketRadarDeck,
} from "../shared/contractOpsFunnel";
import {
  applyLaunchDeskDone,
  applyLaunchDeskPrefill,
  countOpenLaunchItems,
  formatPlatformLabel,
  isLaunchItemDone,
  mergeLaunchDeskEvents,
} from "../shared/launchDesk";
import { resolveQueueChoices } from "../shared/outbox";
import {
  buildAppleMapsUrl,
  countOpenFieldOpsTargets,
  extractTelHref,
  FIELD_OPS_STATUS_OPTIONS,
  fieldOpsStatusLabel,
  formatFieldNoteTimestamp,
  mergeFieldNotesIntoTargets,
  normalizeFieldOpsStatus,
  validateFieldNoteSubmission,
  type CanonicalFieldOpsStatus,
} from "../shared/studioFieldOps";
import {
  findActiveTrigger,
  triggerCommandLabel,
} from "../shared/triggers";
import type {
  AutoSalesVehicle,
  FactoryTile,
  LaunchDeskItem,
  OutboxQueueItem,
  PasteCard,
  PocketRadarState,
  RemoteTrigger,
  CardHistoryEntry,
  StudioFieldNote,
  StudioFieldOpsTarget,
  TriggerCommand,
} from "../shared/types";

const FACTORY_ORDER_STORAGE_KEY = "pocket-radar:factory-order:v1";

function loadLocalFactoryOrder(): string[] {
  try {
    const raw = window.localStorage.getItem(FACTORY_ORDER_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

function saveLocalFactoryOrder(order: string[]): void {
  try {
    window.localStorage.setItem(FACTORY_ORDER_STORAGE_KEY, JSON.stringify(order));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

function RadarScreenIcon() {
  return (
    <svg
      className="radar-header-icon"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9.5" stroke="currentColor" strokeWidth="1.75" opacity="0.9" />
      <circle cx="12" cy="12" r="5.5" stroke="currentColor" strokeWidth="1.25" opacity="0.45" />
      <circle cx="12" cy="12" r="1.75" fill="currentColor" />
      <path d="M12 12L18.2 6.8" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      <circle cx="16.2" cy="8.5" r="1.5" fill="#34d399" />
    </svg>
  );
}

type TabId = "board" | "radar" | "done";

function isGoogleMapsUrl(url?: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    return (
      parsed.hostname === "maps.google.com" ||
      parsed.hostname.endsWith(".maps.google.com")
    );
  } catch {
    return false;
  }
}

interface AuthStatus {
  authenticated: boolean;
  mode: string;
  userLabel: string;
}

const TOMBSTONE_STORAGE_KEY = "pr_tombstones_v1";

function loadTombstones(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(TOMBSTONE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function saveTombstones(map: Record<string, string>): void {
  try {
    window.localStorage.setItem(TOMBSTONE_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

function formatSentTimeHHMM(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

type CompTierKey = "T4_150_PLUS" | "T3_115_149" | "T2_90_114" | "T1_75_89";

const CO_TIER_META: Array<{
  key: CompTierKey;
  icon: string;
  title: string;
  range: string;
  cls: string;
}> = [
  { key: "T4_150_PLUS", icon: "💎", title: "Principal & Sprints", range: "$150+/hr", cls: "is-t4" },
  { key: "T3_115_149", icon: "🚀", title: "Senior & Core", range: "$115–$149/hr", cls: "is-t3" },
  { key: "T2_90_114", icon: "⚡", title: "Steady Contract", range: "$90–$114/hr", cls: "is-t2" },
  { key: "T1_75_89", icon: "⏱️", title: "Quick-Strike", range: "$75–$89/hr", cls: "is-t1" },
];

function resolveCardCompTier(card: PasteCard): CompTierKey {
  const explicit = String(card.comp_tier || "").trim().toUpperCase();
  if (
    explicit === "T4_150_PLUS" ||
    explicit === "T3_115_149" ||
    explicit === "T2_90_114" ||
    explicit === "T1_75_89"
  ) {
    return explicit;
  }
  const blob = `${card.deal_value || ""} ${card.role || ""} ${card.title || ""} ${card.company || ""}`;
  const mHr = blob.match(/\$(\d{2,3})(?:\s*[-–to]+\s*\$?(\d{2,3}))?\s*\/?\s*(?:hr|hour)\b/i);
  if (mHr) {
    const val = Math.max(Number(mHr[1]), mHr[2] ? Number(mHr[2]) : Number(mHr[1]));
    if (val >= 150) return "T4_150_PLUS";
    if (val >= 115) return "T3_115_149";
    if (val >= 90) return "T2_90_114";
    return "T1_75_89";
  }
  const mFix = blob.match(/\$(\d[\d,]{3,})/);
  if (mFix) {
    const val = Number(mFix[1].replace(/,/g, ""));
    if (val >= 4500) return "T4_150_PLUS";
    if (val >= 1500) return "T3_115_149";
    return "T2_90_114";
  }
  const low = blob.toLowerCase();
  if (/principal|ai architect|fractional|head of ai|distinguished/.test(low)) return "T4_150_PLUS";
  if (/senior|staff|lead|architect/.test(low)) return "T3_115_149";
  if (/quick-strike|part-time|short-term|75-89|75\/hr|80\/hr|85\/hr/.test(low)) return "T1_75_89";
  return "T2_90_114";
}

export function App() {
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [passcode, setPasscode] = useState("");
  const [showCode, setShowCode] = useState(false);
  const [authError, setAuthError] = useState("");
  const [loggingIn, setLoggingIn] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [state, setState] = useState<PocketRadarState | null>(null);
  const [queues, setQueues] = useState<Record<string, OutboxQueueItem[]>>({});
  const [triggers, setTriggers] = useState<RemoteTrigger[]>([]);
  const [lastSeenMap, setLastSeenMap] = useState<Record<string, string>>({});
  const [tab, setTab] = useState<TabId>("board");
  const [focusedSlug, setFocusedSlug] = useState<string | null>(null);
  const [expandedNewsId, setExpandedNewsId] = useState<string | null>(null);
  const [expandedDealCardId, setExpandedDealCardId] = useState<string | null | undefined>(undefined);
  const [waitingDoneOpen, setWaitingDoneOpen] = useState(false);
  const [tierEmailOpen, setTierEmailOpen] = useState<Record<string, boolean>>({});
  const [tierPortalOpen, setTierPortalOpen] = useState<Record<string, boolean>>({});
  const [expandedDoneCardId, setExpandedDoneCardId] = useState<string | null>(null);
  const [expandedReplyIds, setExpandedReplyIds] = useState<Record<string, boolean>>({});
  const [expandedHistoryIds, setExpandedHistoryIds] = useState<Record<string, boolean>>({});
  const [editedReplies, setEditedReplies] = useState<Record<string, string>>({});
  const [attachResumeOverrides, setAttachResumeOverrides] = useState<Record<string, boolean>>({});
  const [sendingCardIds, setSendingCardIds] = useState<Record<string, boolean>>({});
  const [timedOutSendIds, setTimedOutSendIds] = useState<Record<string, boolean>>({});
  const [dismissedErrorActionIds, setDismissedErrorActionIds] = useState<Record<string, boolean>>({});
  const [tombstonedIds, setTombstonedIds] = useState<Record<string, string>>(() => loadTombstones());
  const [copiedCardId, setCopiedCardId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [chatText, setChatText] = useState("");
  const [remText, setRemText] = useState("");
  const [remDue, setRemDue] = useState("In 30 min");
  const [doneText, setDoneText] = useState("");
  const [statusBanner, setStatusBanner] = useState("");
  const [promptDrawerOpen, setPromptDrawerOpen] = useState(false);
  const [promptWorkspace, setPromptWorkspace] = useState("core");
  const [promptBody, setPromptBody] = useState("");
  const [customOrder, setCustomOrder] = useState<string[]>(() => loadLocalFactoryOrder());
  const [dragSlug, setDragSlug] = useState<string | null>(null);
  const [dragOverSlug, setDragOverSlug] = useState<string | null>(null);

  const [studioSubApp, setStudioSubApp] = useState<"grid" | "field-ops">("grid");
  const [webFleetSubApp, setWebFleetSubApp] = useState<"grid" | "launch-desk">("grid");
  const [launchDoneOpen, setLaunchDoneOpen] = useState<boolean>(false);
  const [launchCopiedId, setLaunchCopiedId] = useState<string | null>(null);
  const [launchPrefillId, setLaunchPrefillId] = useState<string | null>(null);
  const [autoSalesVehicleSlug, setAutoSalesVehicleSlug] = useState<string | null>(null);
  const [appFoundrySubApp, setAppFoundrySubApp] = useState<
    "grid" | "git-ops" | "pocket-radar" | "fleet-studio"
  >("grid");
  const [coTierSlug, setCoTierSlug] = useState<CompTierKey | null>(null);
  const [coHubGlanceOpen, setCoHubGlanceOpen] = useState<boolean>(false);
  const [coTierGlanceOpen, setCoTierGlanceOpen] = useState<Record<string, boolean>>({});
  const [coHubMetric, setCoHubMetric] = useState<
    "next" | "wait" | "followups" | "done" | "hot" | "filtered" | null
  >(null);
  const [coTierMetric, setCoTierMetric] = useState<
    "next" | "wait" | "followups" | "done" | "hot" | "filtered" | null
  >(null);
  const [aiAvailable, setAiAvailable] = useState<boolean>(true);
  const [rewritingCardIds, setRewritingCardIds] = useState<Record<string, boolean>>({});
  const [autoSalesSpecsOpen, setAutoSalesSpecsOpen] = useState<boolean>(true);
  const [openAutoSnippetIds, setOpenAutoSnippetIds] = useState<Record<string, boolean>>({});
  const [fieldOpsFilter, setFieldOpsFilter] = useState<"all" | CanonicalFieldOpsStatus>("all");
  const [expandedShopSlug, setExpandedShopSlug] = useState<string | null>(null);
  const [fieldNoteDrafts, setFieldNoteDrafts] = useState<Record<string, string>>({});
  const savingFieldNoteRef = useRef<string | null>(null);
  const dragMetaRef = useRef<{
    slug: string;
    startX: number;
    startY: number;
    dragging: boolean;
  } | null>(null);
  const suppressClickSlugRef = useRef<string | null>(null);
  const latestOrderRef = useRef<string[]>(customOrder);

  const loadQueues = useCallback(async (slugs: string[]) => {
    if (slugs.length === 0) return;
    try {
      const res = await fetch(`/api/queue?slugs=${encodeURIComponent(slugs.join(","))}`, {
        credentials: "same-origin",
      });
      if (!res.ok) return;
      const data = (await res.json()) as { queues?: Record<string, OutboxQueueItem[]> };
      if (data.queues) {
        setQueues(data.queues);
      }
    } catch {
      // Graceful fallback when local queue endpoint is unavailable
    }
  }, []);

  const loadTriggers = useCallback(async () => {
    try {
      const res = await fetch("/api/triggers", { credentials: "same-origin" });
      if (!res.ok) return;
      const data = (await res.json()) as { triggers?: RemoteTrigger[] };
      if (Array.isArray(data.triggers)) {
        setTriggers(data.triggers);
      }
    } catch {
      // Graceful fallback when local trigger endpoint is unavailable
    }
  }, []);

  const loadState = useCallback(async () => {
    const res = await fetch("/api/state", { credentials: "same-origin" });
    if (res.status === 401) {
      setAuth({ authenticated: false, mode: "passcode", userLabel: "Guest" });
      return;
    }
    if (!res.ok) return;
    const data = (await res.json()) as PocketRadarState;
    setState(data);
    if (data.last_seen_at) {
      setLastSeenMap((prev) => ({ ...prev, ...data.last_seen_at }));
    }
    if (data.queues) {
      setQueues((prev) => ({ ...prev, ...data.queues }));
    }
    if (Array.isArray(data.triggers)) {
      setTriggers(data.triggers);
    }
    if (Array.isArray(data.factory_order) && data.factory_order.length > 0) {
      setCustomOrder((prev) => {
        if (prev.length > 0) return prev;
        saveLocalFactoryOrder(data.factory_order!);
        return data.factory_order!;
      });
    }
    void loadQueues((data.snapshot.factories ?? []).map((f) => f.slug));
    void loadTriggers();
  }, [loadQueues, loadTriggers]);

  const checkAuth = useCallback(async () => {
    const res = await fetch("/api/auth/status", { credentials: "same-origin" });
    const data = (await res.json()) as AuthStatus;
    setAuth(data);
    try {
      const hRes = await fetch("/api/health", { credentials: "same-origin" });
      if (hRes.ok) {
        const hData = (await hRes.json()) as { ai_enabled?: boolean };
        if (hData.ai_enabled === false) setAiAvailable(false);
      }
    } catch {
      // ignore health probe errors
    }
    if (data.authenticated) {
      await loadState();
    }
  }, [loadState]);

  useEffect(() => {
    void checkAuth();
  }, [checkAuth]);

  // Poll /api/state every 5s while any deal reply is queued, and enforce a 90s client timeout
  useEffect(() => {
    const events = state?.deal_reply_events ?? {};
    const queuedEntries = Object.entries(events).filter(([, ev]) => ev?.status === "queued");
    const hasLocalSending = Object.values(sendingCardIds).some(Boolean);
    if (queuedEntries.length === 0 && !hasLocalSending) return;

    const BRIDGE_SEND_TIMEOUT_MS = 90_000;
    const checkTimeouts = () => {
      const now = Date.now();
      const newlyTimedOut: string[] = [];
      for (const [cardId, ev] of queuedEntries) {
        const createdMs = Date.parse(ev.created_at || "");
        if (!Number.isNaN(createdMs) && now - createdMs >= BRIDGE_SEND_TIMEOUT_MS && !timedOutSendIds[cardId]) {
          newlyTimedOut.push(cardId);
        }
      }
      if (newlyTimedOut.length > 0) {
        setTimedOutSendIds((prev) => {
          const next = { ...prev };
          for (const id of newlyTimedOut) next[id] = true;
          return next;
        });
        setSendingCardIds((prev) => {
          const next = { ...prev };
          for (const id of newlyTimedOut) next[id] = false;
          return next;
        });
      }
    };

    checkTimeouts();
    const timer = window.setInterval(() => {
      checkTimeouts();
      void loadState();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [state?.deal_reply_events, sendingCardIds, timedOutSendIds, loadState]);

  const bannerTimerRef = useRef<number | null>(null);
  const showBanner = useCallback((msg: string) => {
    setStatusBanner(msg);
    if (bannerTimerRef.current !== null) {
      window.clearTimeout(bannerTimerRef.current);
    }
    bannerTimerRef.current = window.setTimeout(() => {
      setStatusBanner("");
      bannerTimerRef.current = null;
    }, 2800);
  }, []);

  const handleRefresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await loadState();
    } catch {
      showBanner("Failed to refresh board");
    } finally {
      setRefreshing(false);
    }
  }, [loadState, refreshing, showBanner]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loggingIn) return;
    setAuthError("");
    setLoggingIn(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ passcode }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setAuthError(err.error || "Sign-in failed.");
        return;
      }
      setPasscode("");
      await checkAuth();
    } catch {
      setAuthError("Network error while unlocking.");
    } finally {
      setLoggingIn(false);
    }
  };

  const handleDecision = async (
    itemId: string,
    factorySlug: string,
    title: string,
    choice: string
  ) => {
    setBusyId(itemId);
    try {
      const res = await fetch("/api/decisions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          item_id: itemId,
          factory_slug: factorySlug,
          title,
          choice,
          mark_completed: choice.toLowerCase() === "done",
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { state: PocketRadarState };
        setState(data.state);
        const normChoice = choice.trim().toLowerCase();
        if (normChoice === "done" || normChoice === "snooze 3d" || normChoice === "skip") {
          setTombstonedIds((prev) => {
            const next = { ...prev, [itemId]: choice };
            saveTombstones(next);
            return next;
          });
          setStatusBanner(normChoice === "snooze 3d" ? "Snoozed 3d" : "Marked Done");
        } else {
          setStatusBanner(`Queued: "${choice}"`);
        }
        window.setTimeout(() => setStatusBanner(""), 2200);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleQueueAction = async (
    factorySlug: string,
    item: OutboxQueueItem,
    choice: string
  ) => {
    setBusyId(item.id);
    try {
      const res = await fetch("/api/queue/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          slug: item.factory || factorySlug,
          id: item.id,
          choice,
          body_hash: item.body_hash,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        items?: OutboxQueueItem[];
        state?: PocketRadarState;
      };
      if (res.ok && data.ok) {
        if (data.state) {
          setState(data.state);
        }
        if (Array.isArray(data.items)) {
          const targetSlug = item.factory || factorySlug;
          setQueues((prev) => ({ ...prev, [targetSlug]: data.items! }));
        }
        const normChoice = choice.trim().toLowerCase();
        if (
          normChoice === "done" ||
          normChoice === "snooze 3d" ||
          normChoice === "hold 3d" ||
          normChoice === "skip" ||
          normChoice === "mark sent" ||
          normChoice === "mark done" ||
          normChoice === "mark sent / done" ||
          normChoice === "mark applied"
        ) {
          setTombstonedIds((prev) => {
            const next = { ...prev, [item.id]: choice };
            saveTombstones(next);
            return next;
          });
        }
        if (normChoice === "snooze 3d" || normChoice === "hold 3d") {
          setStatusBanner("Snoozed 3d");
        } else if (normChoice === "done" || normChoice === "mark done" || normChoice === "mark sent / done") {
          setStatusBanner("Marked Done");
        } else {
          setStatusBanner(choice === "Copy + Open" ? "Copied & opened" : `${choice}: ${item.target}`);
        }
      } else {
        setStatusBanner(data.error || `Failed: ${choice}`);
      }
      window.setTimeout(() => setStatusBanner(""), 2600);
    } finally {
      setBusyId(null);
    }
  };

  const shouldAttachResumeForCard = (card: PasteCard): boolean => {
    if (Object.prototype.hasOwnProperty.call(attachResumeOverrides, card.id)) {
      return Boolean(attachResumeOverrides[card.id]);
    }
    if (card.resume_sent_on_thread) return false;
    return Boolean(card.will_attach_resume && card.attachment_verified !== false);
  };

  const handleSendDealReply = async (card: PasteCard) => {
    const editedBody = (editedReplies[card.id] ?? card.guided_reply ?? card.paste_pitch ?? "").trim();
    const imapRef = (card.imap_ref || "").trim();
    if (!editedBody || !imapRef) {
      setStatusBanner("Missing reply text or email reference.");
      window.setTimeout(() => setStatusBanner(""), 2400);
      return;
    }
    const attachResume = shouldAttachResumeForCard(card);
    const priorActionId = state?.deal_reply_events?.[card.id]?.action_id;
    if (priorActionId) {
      setDismissedErrorActionIds((prev) => ({ ...prev, [priorActionId]: true }));
    }
    const nowIso = new Date().toISOString();
    // Optimistically flip card to WAIT + is_done and append Outbound history (<150ms UI)
    setState((prev) => {
      if (!prev) return prev;
      const nextEvents = { ...(prev.deal_reply_events ?? {}) };
      if (nextEvents[card.id]?.status === "failed") {
        delete nextEvents[card.id];
      }
      const nextFactories = prev.snapshot.factories.map((fac) => {
        if (fac.slug !== "contract-ops" || !Array.isArray(fac.paste_cards)) return fac;
        return {
          ...fac,
          paste_cards: fac.paste_cards.map((c) => {
            if (c.id !== card.id) return c;
            const hist = Array.isArray(c.history) ? [...c.history] : [];
            hist.push({
              timestamp: nowIso,
              direction: "Outbound",
              channel: "Email",
              summary: editedBody.slice(0, 140),
            });
            return {
              ...c,
              turn_state: "WAIT",
              is_done: true,
              sent_at: nowIso,
              history: hist,
            };
          }),
        };
      });
      return {
        ...prev,
        deal_reply_events: nextEvents,
        snapshot: { ...prev.snapshot, factories: nextFactories },
      };
    });
    const actionId = `send-${card.id}-${Date.now()}`;
    setExpandedReplyIds((prev) => ({ ...prev, [card.id]: false }));
    setTimedOutSendIds((prev) => ({ ...prev, [card.id]: false }));
    setSendingCardIds((prev) => ({ ...prev, [card.id]: true }));
    try {
      const res = await fetch("/api/deal-reply/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          action_id: actionId,
          card_id: card.id,
          imap_ref: imapRef,
          edited_body: editedBody,
          attach_resume: attachResume,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        state?: PocketRadarState;
      };
      if (res.ok && data.ok) {
        if (data.state) setState(data.state);
        setSendingCardIds((prev) => ({ ...prev, [card.id]: false }));
        setStatusBanner("Email queued for send");
      } else if (res.status === 409 && data.error === "already_sent") {
        if (data.state) setState(data.state);
        setSendingCardIds((prev) => ({ ...prev, [card.id]: false }));
        setStatusBanner("Already sent");
      } else {
        setSendingCardIds((prev) => ({ ...prev, [card.id]: false }));
        setStatusBanner(data.error || "Send failed");
      }
    } catch {
      setSendingCardIds((prev) => ({ ...prev, [card.id]: false }));
      setStatusBanner("Network error queuing email");
    }
    window.setTimeout(() => setStatusBanner(""), 2600);
  };

  const handleTightenReply = async (card: PasteCard) => {
    const currentBody = (editedReplies[card.id] ?? card.staged_reply ?? card.guided_reply ?? card.paste_pitch ?? "").trim();
    if (!currentBody) return;
    setRewritingCardIds((prev) => ({ ...prev, [card.id]: true }));
    try {
      const res = await fetch("/api/deal-reply/rewrite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          reply_text: currentBody,
          company: card.company,
          role: card.role,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; rewritten?: string; error?: string };
      if (res.status === 503) {
        setAiAvailable(false);
        setStatusBanner("AI rewrite unavailable");
      } else if (res.ok && data.ok && data.rewritten) {
        setEditedReplies((prev) => ({ ...prev, [card.id]: data.rewritten! }));
        setExpandedReplyIds((prev) => ({ ...prev, [card.id]: true }));
        setStatusBanner("Reply tightened");
      } else {
        setStatusBanner(data.error || "Tighten failed");
      }
    } catch {
      setStatusBanner("Network error tightening reply");
    } finally {
      setRewritingCardIds((prev) => ({ ...prev, [card.id]: false }));
      window.setTimeout(() => setStatusBanner(""), 2200);
    }
  };

  const handleCopyText = async (text: string, target: string, cardId?: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      if (cardId) {
        setCopiedCardId(cardId);
        window.setTimeout(() => {
          setCopiedCardId((prev) => (prev === cardId ? null : prev));
        }, 2200);
      }
      setStatusBanner(`Copied: ${target}`);
    } catch {
      setStatusBanner("Copy failed");
    }
    window.setTimeout(() => setStatusBanner(""), 2600);
  };

  const handleOpenFactory = async (slug: string) => {
    setFocusedSlug(slug);
    setStudioSubApp("grid");
    setWebFleetSubApp("grid");
    setAutoSalesVehicleSlug(null);
    setExpandedNewsId(null);
    const optimisticNow = new Date().toISOString();
    setLastSeenMap((prev) => ({ ...prev, [slug]: optimisticNow }));
    try {
      const res = await fetch(`/api/factories/${encodeURIComponent(slug)}/ack`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ seen_at: optimisticNow }),
      });
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          last_seen_at?: string;
          state?: PocketRadarState;
        };
        if (data.last_seen_at) {
          setLastSeenMap((prev) => ({ ...prev, [slug]: data.last_seen_at! }));
        }
        if (data.state) {
          setState(data.state);
        }
      }
    } catch {
      // Keep optimistic ack on transient network error
    }
  };

  const handleTrigger = async (command: TriggerCommand, factory?: string, compTier?: CompTierKey) => {
    const key = compTier
      ? `trigger:${command}:${compTier}`
      : factory
      ? `trigger:${command}:${factory}`
      : `trigger:${command}`;
    setBusyId(key);
    try {
      const res = await fetch("/api/triggers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          command,
          ...(factory ? { factory } : {}),
          ...(compTier ? { comp_tier: compTier } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        trigger?: RemoteTrigger;
        triggers?: RemoteTrigger[];
        state?: PocketRadarState;
      };
      if (res.ok && data.ok) {
        if (data.state) {
          setState(data.state);
          if (Array.isArray(data.state.triggers)) {
            setTriggers(data.state.triggers);
          }
        } else if (Array.isArray(data.triggers)) {
          setTriggers(data.triggers);
        } else if (data.trigger) {
          setTriggers((prev) => [data.trigger!, ...prev.filter((t) => t.id !== data.trigger!.id)]);
        }
        const label = triggerCommandLabel(command);
        setStatusBanner(factory ? `Queued: ${label} (${factory})` : `Queued: ${label}`);
      } else {
        setStatusBanner(data.error || "Failed to queue trigger");
      }
      window.setTimeout(() => setStatusBanner(""), 2600);
    } finally {
      setBusyId(null);
    }
  };

  const handleCopyLaunchText = async (item: LaunchDeskItem) => {
    try {
      await navigator.clipboard.writeText(item.copy_text);
      setLaunchCopiedId(item.id);
      window.setTimeout(() => {
        setLaunchCopiedId((cur) => (cur === item.id ? null : cur));
      }, 2000);
    } catch {
      setStatusBanner("Clipboard copy unavailable — select text to copy.");
      window.setTimeout(() => setStatusBanner(""), 2400);
    }
  };

  const handleLaunchDeskDone = async (item: LaunchDeskItem, done: boolean) => {
    const nowIso = new Date().toISOString();
    setState((prev) => {
      if (!prev) return prev;
      const existing = prev.snapshot.launch_desk ?? [];
      const updated = done
        ? applyLaunchDeskDone(existing, item.id, nowIso)
        : mergeLaunchDeskEvents(existing, [{ id: item.id, action: "reopen", created_at: nowIso }]);
      return {
        ...prev,
        snapshot: {
          ...prev.snapshot,
          launch_desk: updated,
        },
      };
    });
    try {
      const res = await fetch("/api/launch-desk/done", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ id: item.id, done, created_at: nowIso }),
      });
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { state?: PocketRadarState };
        if (data.state) setState(data.state);
      }
    } catch {
      setStatusBanner("Queued locally — will sync when online.");
      window.setTimeout(() => setStatusBanner(""), 2400);
    }
  };

  const handleLaunchDeskPrefill = async (item: LaunchDeskItem) => {
    const nowIso = new Date().toISOString();
    setLaunchPrefillId(item.id);
    setState((prev) => {
      if (!prev) return prev;
      const existing = prev.snapshot.launch_desk ?? [];
      return {
        ...prev,
        snapshot: {
          ...prev.snapshot,
          launch_desk: applyLaunchDeskPrefill(existing, item.id, nowIso),
        },
      };
    });
    try {
      const res = await fetch("/api/launch-desk/prefill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ id: item.id, created_at: nowIso }),
      });
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { state?: PocketRadarState };
        if (data.state) setState(data.state);
        setStatusBanner("Pre-Fill queued for Mac (human gate enforced).");
      }
    } catch {
      setStatusBanner("Pre-Fill request failed — retry when online.");
    } finally {
      window.setTimeout(() => setLaunchPrefillId((cur) => (cur === item.id ? null : cur)), 2000);
      window.setTimeout(() => setStatusBanner(""), 2600);
    }
  };

  const handleSaveFieldNote = async (target: StudioFieldOpsTarget) => {
    const lockKey = `field-note:${target.slug}`;
    if (savingFieldNoteRef.current === lockKey || busyId === lockKey) return;
    const nextStatus = normalizeFieldOpsStatus(target.status);
    const validation = validateFieldNoteSubmission({
      note: fieldNoteDrafts[target.slug],
      currentStatus: target.status,
      nextStatus,
    });
    if (!validation.ok) return;

    savingFieldNoteRef.current = lockKey;
    setBusyId(lockKey);
    const previousDraft = fieldNoteDrafts[target.slug] ?? "";
    const noteText = validation.trimmedNote;
    const newNote: StudioFieldNote = {
      id: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `fn-${Date.now()}`,
      target_slug: target.slug,
      status: nextStatus,
      note: noteText,
      created_at: new Date().toISOString(),
      synced: false,
    };

    // Optimistic UI update & immediate input reset
    setFieldNoteDrafts((prev) => ({ ...prev, [target.slug]: "" }));
    setState((prev) => {
      if (!prev) return prev;
      const existingTargets = prev.snapshot.studio_field_ops ?? [];
      return {
        ...prev,
        snapshot: {
          ...prev.snapshot,
          studio_field_ops: mergeFieldNotesIntoTargets(existingTargets, [newNote]),
        },
      };
    });

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetch("/api/studio/field-ops/note", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        signal: controller.signal,
        body: JSON.stringify({
          id: newNote.id,
          target_slug: newNote.target_slug,
          status: newNote.status,
          note: newNote.note,
          created_at: newNote.created_at,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        state?: PocketRadarState;
      };
      if (res.ok && data.ok) {
        if (data.state) setState(data.state);
        setStatusBanner(`Saved: ${target.shop_name} (${fieldOpsStatusLabel(nextStatus)})`);
      } else {
        setStatusBanner(data.error || "Failed to save field note");
      }
      window.setTimeout(() => setStatusBanner(""), 2600);
    } catch (err) {
      setFieldNoteDrafts((prev) => (prev[target.slug] ? prev : { ...prev, [target.slug]: previousDraft }));
      const isTimeout = err instanceof DOMException && err.name === "AbortError";
      setStatusBanner(isTimeout ? "Save timed out — tap Save to retry" : "Network error saving field note");
      window.setTimeout(() => setStatusBanner(""), 2600);
    } finally {
      window.clearTimeout(timeoutId);
      if (savingFieldNoteRef.current === lockKey) {
        savingFieldNoteRef.current = null;
      }
      setBusyId((curr) => (curr === lockKey ? null : curr));
    }
  };

  const handleQueuePrompt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!promptBody.trim()) return;
    setBusyId("prompt-queue");
    try {
      const res = await fetch("/api/prompts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          workspace: promptWorkspace,
          prompt: promptBody.trim(),
          source: "pocket-radar",
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        state?: PocketRadarState;
      };
      if (res.ok && data.ok) {
        if (data.state) setState(data.state);
        setPromptBody("");
        setPromptDrawerOpen(false);
        setStatusBanner(`Prompt queued -> ${promptWorkspace}`);
      } else {
        setStatusBanner(data.error || "Failed to queue prompt");
      }
      window.setTimeout(() => setStatusBanner(""), 2800);
    } finally {
      setBusyId(null);
    }
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatText.trim() || busyId === "chat") return;
    setBusyId("chat");
    try {
      const res = await fetch("/api/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ body: chatText.trim() }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        showBanner(err.error || "Failed to send message");
        return;
      }
      const data = (await res.json()) as { state: PocketRadarState };
      setState(data.state);
      setChatText("");
    } catch {
      showBanner("Network error sending message");
    } finally {
      setBusyId(null);
    }
  };

  const handleAddReminder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!remText.trim() || busyId === "reminder-add") return;
    setBusyId("reminder-add");
    try {
      const res = await fetch("/api/reminders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ text: remText.trim(), due_at: remDue.trim() || "Soon" }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        showBanner(err.error || "Failed to add reminder");
        return;
      }
      const data = (await res.json()) as { state: PocketRadarState };
      setState(data.state);
      setRemText("");
    } catch {
      showBanner("Network error adding reminder");
    } finally {
      setBusyId(null);
    }
  };

  const handleCompleteReminder = async (id: string) => {
    const lockKey = `reminder:${id}`;
    if (busyId === lockKey) return;
    setBusyId(lockKey);
    try {
      const res = await fetch(`/api/reminders/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ status: "done" }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        showBanner(err.error || "Failed to complete reminder");
        return;
      }
      const data = (await res.json()) as { state: PocketRadarState };
      setState(data.state);
    } catch {
      showBanner("Network error completing reminder");
    } finally {
      setBusyId(null);
    }
  };

  const handleLogWin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!doneText.trim() || busyId === "win-add") return;
    setBusyId("win-add");
    try {
      const res = await fetch("/api/completed", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ title: doneText.trim(), area: "Home", done_by: "ME" }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        showBanner(err.error || "Failed to log win");
        return;
      }
      const data = (await res.json()) as { state: PocketRadarState };
      setState(data.state);
      setDoneText("");
    } catch {
      showBanner("Network error logging win");
    } finally {
      setBusyId(null);
    }
  };

  const allFactories = useMemo(() => state?.snapshot.factories ?? [], [state]);
  const orderedFactories = useMemo(
    () => applyFactoryOrder(allFactories, customOrder),
    [allFactories, customOrder]
  );
  latestOrderRef.current = orderedFactories.map((f) => f.slug);
  const selectedFactory: FactoryTile | undefined = useMemo(
    () => (focusedSlug ? allFactories.find((f) => f.slug === focusedSlug) : undefined),
    [allFactories, focusedSlug]
  );

  const persistFactoryOrder = useCallback((order: string[]) => {
    saveLocalFactoryOrder(order);
    void fetch("/api/factories/order", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ order }),
    }).catch(() => {
      // LocalStorage already persisted; Worker sync is best-effort
    });
  }, []);

  const handleTilePointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>, slug: string) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      const isTouch = e.pointerType === "touch";
      let holdTimer: number | null = null;
      let holdCancelled = false;

      dragMetaRef.current = {
        slug,
        startX: e.clientX,
        startY: e.clientY,
        dragging: false,
      };

      const clearHoldTimer = () => {
        if (holdTimer !== null) {
          window.clearTimeout(holdTimer);
          holdTimer = null;
        }
      };

      if (isTouch) {
        holdTimer = window.setTimeout(() => {
          holdTimer = null;
          const meta = dragMetaRef.current;
          if (!meta || holdCancelled || meta.slug !== slug) return;
          meta.dragging = true;
          setDragSlug(meta.slug);
          suppressClickSlugRef.current = meta.slug;
        }, TOUCH_DRAG_HOLD_MS);
      }

      const onPointerMove = (moveEvt: PointerEvent) => {
        const meta = dragMetaRef.current;
        if (!meta) return;
        const dx = moveEvt.clientX - meta.startX;
        const dy = moveEvt.clientY - meta.startY;
        if (!meta.dragging) {
          if (isTouch) {
            if (shouldCancelTouchHold(dx, dy)) {
              holdCancelled = true;
              clearHoldTimer();
            }
            return;
          }
          if (shouldActivateMouseDrag(dx, dy)) {
            meta.dragging = true;
            setDragSlug(meta.slug);
            suppressClickSlugRef.current = meta.slug;
          } else {
            return;
          }
        }
        moveEvt.preventDefault();
        const el = document
          .elementFromPoint(moveEvt.clientX, moveEvt.clientY)
          ?.closest("[data-factory-slug]") as HTMLElement | null;
        const targetSlug = el?.dataset.factorySlug;
        if (targetSlug && targetSlug !== meta.slug) {
          setDragOverSlug(targetSlug);
          const current = [...latestOrderRef.current];
          const fromIdx = current.indexOf(meta.slug);
          const toIdx = current.indexOf(targetSlug);
          if (fromIdx !== -1 && toIdx !== -1 && fromIdx !== toIdx) {
            current.splice(fromIdx, 1);
            current.splice(toIdx, 0, meta.slug);
            latestOrderRef.current = current;
            setCustomOrder(current);
          }
        } else {
          setDragOverSlug(null);
        }
      };

      const onPointerEnd = () => {
        clearHoldTimer();
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerEnd);
        window.removeEventListener("pointercancel", onPointerEnd);
        const meta = dragMetaRef.current;
        dragMetaRef.current = null;
        setDragSlug(null);
        setDragOverSlug(null);
        if (meta?.dragging) {
          persistFactoryOrder(latestOrderRef.current);
          window.setTimeout(() => {
            if (suppressClickSlugRef.current === meta.slug) {
              suppressClickSlugRef.current = null;
            }
          }, 80);
        }
      };

      window.addEventListener("pointermove", onPointerMove, { passive: false });
      window.addEventListener("pointerup", onPointerEnd);
      window.addEventListener("pointercancel", onPointerEnd);
    },
    [persistFactoryOrder]
  );

  if (!auth) {
    return (
      <div className="app-shell">
        <div className="main-content">
          <div className="card">Connecting to Pocket Radar…</div>
        </div>
      </div>
    );
  }

  if (!auth.authenticated) {
    return (
      <div className="app-shell">
        <header className="topbar topbar-centered">
          <div className="brand">
            <RadarScreenIcon />
            <span>Pocket Radar</span>
          </div>
        </header>
        <main className="main-content">
          <div className="card">
            <div style={{ fontWeight: 700, fontSize: 18 }}>Enter Pilot Passcode</div>
            <div className="muted">
              {auth.mode === "unconfigured-closed"
                ? "This deployment is fail-closed until RADAR_ACCESS_CODE or Cloudflare Access is set."
                : "Sign in once — stays unlocked for 30 days on your iPhone."}
            </div>
            {auth.mode !== "unconfigured-closed" && (
              <form onSubmit={handleLogin} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div className="passcode-input-wrap">
                  <input
                    className="input-field"
                    type={showCode ? "text" : "password"}
                    autoCapitalize="none"
                    autoCorrect="off"
                    placeholder="Pilot passcode"
                    value={passcode}
                    onChange={(e) => setPasscode(e.target.value)}
                  />
                  {passcode.length > 0 && (
                    <button
                      type="button"
                      className="clear-passcode-btn"
                      aria-label="Clear passcode"
                      onClick={() => setPasscode("")}
                    >
                      ×
                    </button>
                  )}
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    type="submit"
                    className="primary-btn"
                    style={{ flex: 1 }}
                    disabled={loggingIn}
                  >
                    {loggingIn ? "Unlocking…" : "Unlock Radar"}
                  </button>
                  <button
                    type="button"
                    className="ghost-btn"
                    onClick={() => setShowCode((v) => !v)}
                  >
                    {showCode ? "Hide" : "Show"}
                  </button>
                </div>
                {authError && <div style={{ color: "var(--danger)", fontSize: 13 }}>{authError}</div>}
              </form>
            )}
          </div>
        </main>
      </div>
    );
  }

  const decisions = state?.decisions ?? {};
  const freshness = resolveSnapshotFreshness(state?.snapshot.generated_at);
  const remainingBlockers = (f: FactoryTile) =>
    f.blockers.filter(
      (b) =>
        !decisions[b.id] &&
        b.kind !== "next_up" &&
        b.kind !== "active_lease" &&
        b.kind !== "dirty_worktree" &&
        b.lane !== "in_flight"
    ).length;

  const renderFactoryTile = (f: FactoryTile) => {
    const factoryQueue = queues[f.slug] ?? [];
    const health = resolveFactoryHealth(f, {
      decisions,
      queueItems: factoryQueue,
    });
    const deltaCount = computeFactoryDeltaBadge(f, {
      lastSeenAt: lastSeenMap[f.slug],
      decisions,
      queueItems: factoryQueue,
    });
    const theme = campusTheme(f.campus);
    const badge = resolveFactoryEmoji(f.slug, f.icon ?? f.badge);
    const title = formatFactoryTitle(f.slug);
    const isSelected = selectedFactory?.slug === f.slug;
    const isDragging = dragSlug === f.slug;
    const isDragOver = dragOverSlug === f.slug;
    const showUnreadBadge = deltaCount > 0 && health.health !== "green";

    return (
      <button
        key={f.slug}
        type="button"
        data-factory-slug={f.slug}
        data-campus={f.campus}
        data-health={health.health}
        className={`iphone-tile factory-tile campus-${f.campus} health-${health.health} ${
          isSelected ? "active" : ""
        } ${isDragging ? "is-dragging" : ""} ${isDragOver ? "is-drag-over" : ""}`}
        style={
          {
            "--tile-surface": theme.surface,
            "--tile-border": theme.border,
            "--tile-bar": theme.barIdle,
            "--tile-highlight": theme.highlight,
          } as React.CSSProperties
        }
        onPointerDown={(e) => handleTilePointerDown(e, f.slug)}
        onClick={() => {
          if (suppressClickSlugRef.current === f.slug) {
            suppressClickSlugRef.current = null;
            return;
          }
          void handleOpenFactory(f.slug);
        }}
      >
        <div className="iphone-app-icon">
          {showUnreadBadge && (
            <span
              className="ios-badge"
              data-testid={`delta-badge-${f.slug}`}
              aria-label={`${deltaCount} unread updates`}
            >
              {deltaCount > 99 ? "99+" : deltaCount}
            </span>
          )}
          <span className="iphone-emoji" aria-hidden="true">
            {badge}
          </span>
        </div>
        <div className="iphone-tile-name">{title}</div>
      </button>
    );
  };

  return (
    <div className="app-shell">
      <header className="topbar topbar-centered">
        <div className="brand">
          <RadarScreenIcon />
          <span>Pocket Radar</span>
        </div>
      </header>

      <main className="main-content">
        {tab === "board" && (
          <>
            {!state || (state.snapshot.factories ?? []).length === 0 ? (
              <div className="card">
                <div style={{ fontWeight: 700 }}>Waiting for First Home Vault Sync</div>
                <div className="muted">
                  Run <code>pocket_sync.py --push</code> from your Mac to load all registered
                  factories, news feeds, and redacted bulletin items here.
                </div>
              </div>
            ) : !selectedFactory ? (
              <div className="home-board-wrap">
                <div className="board-sync-bar" data-testid="board-sync-bar">
                  <span
                    className={`freshness-pill ${freshness.stale ? "is-stale" : ""}`}
                    data-testid="board-freshness-pill"
                  >
                    {freshness.label}
                  </span>
                  <button
                    type="button"
                    className={`refresh-icon-btn ${refreshing ? "is-spinning" : ""}`}
                    data-testid="board-refresh-btn"
                    aria-label="Refresh board"
                    disabled={refreshing}
                    onClick={() => void handleRefresh()}
                  >
                    ↻
                  </button>
                </div>
                <div className="iphone-grid" data-testid="unified-factory-grid">
                  {orderedFactories.map(renderFactoryTile)}
                </div>
                <div className="home-status-legend" data-testid="home-status-legend">
                  <span className="legend-item">
                    <span className="legend-swatch is-red" aria-hidden="true" />
                    <span>Red = Blocker</span>
                  </span>
                  <span className="legend-item">
                    <span className="legend-swatch is-yellow" aria-hidden="true" />
                    <span>Yellow = Active</span>
                  </span>
                </div>
              </div>
            ) : (
              <>
                {(() => {
                  const selTheme = campusTheme(selectedFactory.campus);
                  const selBadge = resolveFactoryEmoji(
                    selectedFactory.slug,
                    selectedFactory.icon ?? selectedFactory.badge
                  );
                  const factoryQueue = queues[selectedFactory.slug] ?? [];
                  const selHealth = resolveFactoryHealth(selectedFactory, {
                    decisions,
                    queueItems: factoryQueue,
                  });
                  const pendingQueue = factoryQueue.filter((it) => it.status === "pending");
                  return (
                  <section
                    className="card detail-card"
                    style={
                      {
                        "--tile-surface": selTheme.surface,
                        "--tile-border": selTheme.border,
                        "--tile-highlight": selTheme.highlight,
                      } as React.CSSProperties
                    }
                  >
                    {selectedFactory.slug === "studio" ||
                    selectedFactory.slug === "web-fleet" ||
                    selectedFactory.slug === "auto-sales" ||
                    selectedFactory.slug === "app-foundry" ||
                    (selectedFactory.slug === "contract-ops" && Boolean(coTierSlug)) ? (
                      <div
                        className="studio-compact-topbar"
                        data-testid={
                          selectedFactory.slug === "studio"
                            ? "studio-topbar"
                            : selectedFactory.slug === "web-fleet"
                            ? "web-fleet-topbar"
                            : selectedFactory.slug === "app-foundry"
                            ? "app-foundry-topbar"
                            : "auto-sales-topbar"
                        }
                      >
                        {selectedFactory.slug === "web-fleet" ? (
                          <>
                            <button
                              type="button"
                              className="compact-back-btn"
                              aria-label={webFleetSubApp === "grid" ? "Back to Home" : "Back to Web Fleet"}
                              data-testid="web-fleet-back-btn"
                              onClick={() => {
                                if (webFleetSubApp !== "grid") {
                                  setWebFleetSubApp("grid");
                                } else {
                                  setFocusedSlug(null);
                                }
                              }}
                            >
                              «
                            </button>
                            <h2 className="studio-topbar-title">
                              <span aria-hidden="true">
                                {webFleetSubApp === "launch-desk" ? "🚀" : selBadge}
                              </span>
                              <span>
                                {webFleetSubApp === "launch-desk"
                                  ? "Web Fleet / Launch Desk"
                                  : formatFactoryTitle(selectedFactory.slug)}
                              </span>
                            </h2>
                            <span
                              className={`freshness-pill ${freshness.stale ? "is-stale" : ""}`}
                              style={{ marginLeft: "auto", fontSize: 11 }}
                              data-testid="web-fleet-synced-pill"
                            >
                              Synced {freshness.label}
                            </span>
                          </>
                        ) : selectedFactory.slug === "app-foundry" ? (
                          <>
                            <button
                              type="button"
                              className="compact-back-btn"
                              aria-label={appFoundrySubApp === "grid" ? "Back to Home" : "Back to App Foundry"}
                              data-testid="app-foundry-back-btn"
                              onClick={() => {
                                if (appFoundrySubApp !== "grid") {
                                  setAppFoundrySubApp("grid");
                                } else {
                                  setFocusedSlug(null);
                                }
                              }}
                            >
                              «
                            </button>
                            <h2 className="studio-topbar-title">
                              <span aria-hidden="true">
                                {appFoundrySubApp === "git-ops"
                                  ? "🔀"
                                  : appFoundrySubApp === "pocket-radar"
                                  ? "📡"
                                  : appFoundrySubApp === "fleet-studio"
                                  ? "🎛️"
                                  : selBadge}
                              </span>
                              <span>
                                {appFoundrySubApp === "git-ops"
                                  ? "App Foundry / Git Ops"
                                  : appFoundrySubApp === "pocket-radar"
                                  ? "App Foundry / Pocket Radar"
                                  : appFoundrySubApp === "fleet-studio"
                                  ? "App Foundry / Fleet Studio"
                                  : formatFactoryTitle(selectedFactory.slug)}
                              </span>
                            </h2>
                            <span
                              className={`freshness-pill ${freshness.stale ? "is-stale" : ""}`}
                              style={{ marginLeft: "auto", fontSize: 11 }}
                              data-testid="app-foundry-synced-pill"
                            >
                              Synced {freshness.label}
                            </span>
                          </>
                        ) : selectedFactory.slug === "studio" && studioSubApp === "field-ops" ? (
                          <>
                            <button
                              type="button"
                              className="compact-back-btn"
                              aria-label="Back to Studio"
                              onClick={() => setStudioSubApp("grid")}
                            >
                              «
                            </button>
                            <h2 className="studio-topbar-title">Studio / Field Ops</h2>
                          </>
                        ) : selectedFactory.slug === "auto-sales" && autoSalesVehicleSlug ? (
                          <>
                            <button
                              type="button"
                              className="compact-back-btn"
                              aria-label="Back to Auto Sales"
                              data-testid="auto-sales-back-btn"
                              onClick={() => setAutoSalesVehicleSlug(null)}
                            >
                              «
                            </button>
                            <h2 className="studio-topbar-title">
                              <span aria-hidden="true">
                                {(state?.snapshot.auto_sales ?? []).find((v) => v.slug === autoSalesVehicleSlug)?.emoji || "🪲"}
                              </span>
                              <span>
                                {(state?.snapshot.auto_sales ?? []).find((v) => v.slug === autoSalesVehicleSlug)?.headline || "Vehicle"}
                              </span>
                            </h2>
                          </>
                        ) : selectedFactory.slug === "contract-ops" && coTierSlug ? (
                          <>
                            <button
                              type="button"
                              className="compact-back-btn"
                              aria-label="Back to Contract Ops"
                              data-testid="co-tier-back-btn"
                              onClick={() => setCoTierSlug(null)}
                            >
                              «
                            </button>
                            <h2 className="studio-topbar-title">
                              <span aria-hidden="true">
                                {CO_TIER_META.find((t) => t.key === coTierSlug)?.icon || "💎"}
                              </span>
                              <span>
                                {CO_TIER_META.find((t) => t.key === coTierSlug)?.range} ·{" "}
                                {CO_TIER_META.find((t) => t.key === coTierSlug)?.title}
                              </span>
                            </h2>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="compact-back-btn"
                              aria-label="Back to Home"
                              onClick={() => {
                                setCoTierSlug(null);
                                setFocusedSlug(null);
                              }}
                            >
                              «
                            </button>
                            <h2 className="studio-topbar-title">
                              <span aria-hidden="true">{selBadge}</span>
                              <span>{formatFactoryTitle(selectedFactory.slug)}</span>
                            </h2>
                          </>
                        )}
                      </div>
                    ) : (
                      <>
                        {selectedFactory.slug !== "contract-ops" && (
                          <div className="detail-nav-row">
                            <span className="muted" style={{ fontSize: 12 }}>
                              {selectedFactory.domain}
                            </span>
                            <div className="detail-nav-actions">
                              <span className="muted">{selectedFactory.domain}</span>
                              {(() => {
                                const factoryTrigger = findActiveTrigger(
                                  triggers,
                                  "run_factory_round",
                                  selectedFactory.slug
                                );
                                const isTriggerBusy =
                                  busyId === `trigger:run_factory_round:${selectedFactory.slug}`;
                                return (
                                  <button
                                    type="button"
                                    data-testid="trigger-run_factory_round"
                                    disabled={isTriggerBusy || Boolean(factoryTrigger)}
                                    className={`recon-btn recon-btn-compact ${
                                      factoryTrigger ? `is-${factoryTrigger.status}` : ""
                                    }`}
                                    onClick={() =>
                                      void handleTrigger("run_factory_round", selectedFactory.slug)
                                    }
                                  >
                                    {factoryTrigger && (
                                      <span className="recon-dot" aria-hidden="true" />
                                    )}
                                    <span>
                                      {factoryTrigger
                                        ? factoryTrigger.status === "running"
                                          ? "Running…"
                                          : "Queued…"
                                        : "Run Recon"}
                                    </span>
                                  </button>
                                );
                              })()}
                            </div>
                          </div>
                        )}
                        {selectedFactory.slug !== "contract-ops" && (
                          <div className="detail-head">
                            <div style={{ minWidth: 0 }}>
                              <div className="detail-title">
                                <span aria-hidden="true">{selBadge}</span>
                                <span>{formatFactoryTitle(selectedFactory.slug)}</span>
                              </div>
                              <div className="muted">{selectedFactory.status}</div>
                            </div>
                            <div className="detail-pills">
                              <span className={`status-pill tone-${selHealth.tone}`}>
                                <span aria-hidden="true">{selHealth.orb}</span>
                                <span>{selHealth.label}</span>
                              </span>
                              <span className="campus-pill">{selectedFactory.campus}</span>
                            </div>
                          </div>
                        )}
                      </>
                    )}

                    {(selectedFactory.slug === "core" ||
                      selectedFactory.slug === "home") && (
                      <div className="detail-recon-actions" data-testid="factory-relocated-actions">
                        {selectedFactory.slug === "core" && (
                          <>
                            {(() => {
                              const active = findActiveTrigger(triggers, "run_rounds");
                              const isBusy = busyId === "trigger:run_rounds";
                              return (
                                <button
                                  type="button"
                                  data-testid="trigger-run_rounds"
                                  disabled={isBusy || Boolean(active)}
                                  className={`recon-btn recon-btn-compact ${
                                    active ? `is-${active.status}` : ""
                                  }`}
                                  onClick={() => void handleTrigger("run_rounds")}
                                >
                                  {active && <span className="recon-dot" aria-hidden="true" />}
                                  <span>
                                    {active
                                      ? active.status === "running"
                                        ? "Rounds Running…"
                                        : "Rounds Queued…"
                                      : "Run Rounds"}
                                  </span>
                                </button>
                              );
                            })()}
                            <button
                              type="button"
                              data-testid="open-queue-prompt"
                              className={`recon-btn recon-btn-compact ${
                                promptDrawerOpen ? "is-running" : ""
                              }`}
                              onClick={() => setPromptDrawerOpen((prev) => !prev)}
                            >
                              <span>Queue Prompt</span>
                            </button>
                          </>
                        )}
                        {selectedFactory.slug === "home" && (
                          <>
                            {(
                              [
                                { command: "check_email", label: "Check Email" },
                                { command: "scan_contract_ops", label: "Scan Leads" },
                              ] as const
                            ).map((act) => {
                              const active = findActiveTrigger(triggers, act.command);
                              const isBusy = busyId === `trigger:${act.command}`;
                              return (
                                <button
                                  key={act.command}
                                  type="button"
                                  data-testid={`trigger-${act.command}`}
                                  disabled={isBusy || Boolean(active)}
                                  className={`recon-btn recon-btn-compact ${
                                    active ? `is-${active.status}` : ""
                                  }`}
                                  onClick={() => void handleTrigger(act.command)}
                                >
                                  {active && <span className="recon-dot" aria-hidden="true" />}
                                  <span>
                                    {active
                                      ? active.status === "running"
                                        ? `${act.label}…`
                                        : "Queued…"
                                      : act.label}
                                  </span>
                                </button>
                              );
                            })}
                          </>
                        )}
                        <span className="muted bridge-status-note" data-testid="mac-bridge-status">
                          Mac bridge: {freshness.label}
                        </span>
                      </div>
                    )}

                    {(selectedFactory.slug === "app-foundry" ||
                      selectedFactory.slug === "core") &&
                      promptDrawerOpen && (
                        <form
                          className="prompt-drawer"
                          onSubmit={(e) => void handleQueuePrompt(e)}
                        >
                          <div className="prompt-drawer-head">
                            <div>
                              <span className="section-label" style={{ margin: 0 }}>
                                Queue Next Prompt
                              </span>
                              <div className="muted" style={{ fontSize: 11 }}>
                                intake/NEXT_PROMPT.md
                              </div>
                            </div>
                            <button
                              type="button"
                              className="ghost-btn"
                              onClick={() => setPromptDrawerOpen(false)}
                            >
                              Close
                            </button>
                          </div>
                          <div className="prompt-drawer-row">
                            <label className="muted" htmlFor="prompt-workspace-select">
                              Target
                            </label>
                            <select
                              id="prompt-workspace-select"
                              className="prompt-select"
                              value={promptWorkspace}
                              onChange={(e) => setPromptWorkspace(e.target.value)}
                            >
                              <option value="core">core (Root)</option>
                              {(state.snapshot.factories ?? []).map((f) => (
                                <option key={f.slug} value={f.slug}>
                                  {f.slug}
                                </option>
                              ))}
                            </select>
                          </div>
                          <textarea
                            className="prompt-textarea"
                            rows={4}
                            placeholder="Paste prompt from sounding board…"
                            value={promptBody}
                            onChange={(e) => setPromptBody(e.target.value)}
                          />
                          <div className="prompt-drawer-foot">
                            <span className="muted" style={{ fontSize: 11 }}>
                              Syncs to Mac on next 45s heartbeat
                            </span>
                            <button
                              type="submit"
                              className="pill-btn"
                              disabled={busyId === "prompt-queue" || !promptBody.trim()}
                            >
                              {busyId === "prompt-queue" ? "Queuing…" : "Stage Prompt"}
                            </button>
                          </div>
                          {(state.queued_prompts ?? []).length > 0 && (
                            <div className="prompt-recent">
                              {(state.queued_prompts ?? []).slice(0, 2).map((qp) => (
                                <div key={qp.id} className="prompt-recent-item">
                                  <span className={`prompt-status-pill is-${qp.status}`}>
                                    {qp.status}
                                  </span>
                                  <span>{qp.workspace}</span>
                                  <span
                                    className="muted"
                                    style={{
                                      overflow: "hidden",
                                      textOverflow: "ellipsis",
                                      whiteSpace: "nowrap",
                                    }}
                                  >
                                    {qp.prompt}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </form>
                      )}

                    {selectedFactory.slug === "app-foundry" && (() => {
                      const gitAudit = state?.snapshot.git_ops_audit ?? null;
                      const gitRepos = gitAudit?.repos ?? [];
                      const gitTrigger = findActiveTrigger(triggers, "run_git_audit");
                      const isGitBusy = busyId === "trigger:run_git_audit";
                      const totalStars =
                        gitAudit?.total_stars ??
                        gitRepos.reduce((acc, r) => acc + (r.stars || 0), 0);
                      const overallStatus = String(gitAudit?.overall || "YELLOW").toUpperCase();
                      const overallOrb =
                        overallStatus === "GREEN"
                          ? "🟢"
                          : overallStatus === "RED"
                          ? "🔴"
                          : "🟡";

                      if (appFoundrySubApp === "git-ops") {
                        return (
                          <div className="auto-sales-detail" data-testid="app-foundry-git-ops-detail">
                            <div className="auto-summary-card" style={{ gap: 10 }}>
                              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                  <span style={{ fontWeight: 700, fontSize: 15 }}>
                                    {overallOrb} Git Ops ({overallStatus})
                                  </span>
                                  <span className="muted" style={{ fontSize: 12 }}>
                                    ★ {totalStars} · {gitRepos.length} public repos
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  data-testid="trigger-run_git_audit"
                                  disabled={isGitBusy || Boolean(gitTrigger)}
                                  className={`recon-btn recon-btn-compact ${
                                    gitTrigger ? `is-${gitTrigger.status}` : ""
                                  }`}
                                  onClick={() => void handleTrigger("run_git_audit")}
                                >
                                  {gitTrigger && <span className="recon-dot" aria-hidden="true" />}
                                  <span>
                                    {gitTrigger
                                      ? gitTrigger.status === "running"
                                        ? "Auditing…"
                                        : "Queued…"
                                      : "Run Git Audit"}
                                  </span>
                                </button>
                              </div>
                              {gitAudit && (
                                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", fontSize: 12 }}>
                                  <span className="auto-status-pill is-live">
                                    🟢 {gitAudit.counts.GREEN} Green
                                  </span>
                                  <span className="auto-status-pill">
                                    🟡 {gitAudit.counts.YELLOW} Yellow
                                  </span>
                                  <span className="auto-status-pill">
                                    🔴 {gitAudit.counts.RED} Red
                                  </span>
                                </div>
                              )}
                            </div>

                            {gitRepos.length === 0 ? (
                              <div className="item-box muted">
                                No Git Ops audit synced yet. Tap <strong>Run Git Audit</strong> or run <code>pocket_sync.py</code>.
                              </div>
                            ) : (
                              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                                {gitRepos.map((repo) => {
                                  const st = String(repo.status || "YELLOW").toUpperCase();
                                  const orb = st === "GREEN" ? "🟢" : st === "RED" ? "🔴" : "🟡";
                                  const reasons = [
                                    ...(repo.red_reasons ?? []),
                                    ...(repo.yellow_reasons ?? []),
                                  ];
                                  return (
                                    <a
                                      key={repo.name}
                                      href={repo.url || `https://github.com/grduggan/${repo.name}`}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="auto-vehicle-hero-tile"
                                      style={{ textDecoration: "none", color: "inherit", padding: "10px 12px" }}
                                    >
                                      <div className="auto-hero-body">
                                        <div className="auto-hero-title-row">
                                          <span className="auto-hero-title" style={{ fontSize: 14 }}>
                                            {orb} {repo.name}
                                          </span>
                                          <span className="muted" style={{ fontSize: 12, fontWeight: 600 }}>
                                            ★ {repo.stars}
                                          </span>
                                        </div>
                                        <div className="auto-hero-meta-row">
                                          <span className="muted" style={{ fontSize: 12 }}>
                                            {repo.parity}
                                            {repo.dirty_count > 0 ? ` · ${repo.dirty_count} dirty` : ""}
                                            {reasons.length > 0 ? ` · ${reasons.join(", ")}` : ""}
                                          </span>
                                        </div>
                                      </div>
                                      <span className="auto-hero-chevron" aria-hidden="true">↗</span>
                                    </a>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      }

                      if (appFoundrySubApp === "pocket-radar") {
                        const activeRounds = findActiveTrigger(triggers, "run_rounds");
                        const isRoundsBusy = busyId === "trigger:run_rounds";
                        return (
                          <div className="auto-sales-detail" data-testid="app-foundry-pocket-radar-detail">
                            <div className="auto-summary-card" style={{ gap: 10 }}>
                              <div className="auto-hero-title-row">
                                <span className="auto-hero-title">📡 Pocket Radar</span>
                                <span className="auto-status-pill is-live">LIVE</span>
                              </div>
                              <div className="muted" style={{ fontSize: 12 }}>
                                Mobile telemetry PWA on Cloudflare Workers + SQLite Durable Objects.
                              </div>
                              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                                <a
                                  href="https://af-pocket-radar.unclesquatch.workers.dev"
                                  target="_blank"
                                  rel="noreferrer"
                                  className="recon-btn recon-btn-compact"
                                  style={{ textDecoration: "none" }}
                                >
                                  Open Live ↗
                                </a>
                                <button
                                  type="button"
                                  data-testid="trigger-run_rounds"
                                  disabled={isRoundsBusy || Boolean(activeRounds)}
                                  className={`recon-btn recon-btn-compact ${
                                    activeRounds ? `is-${activeRounds.status}` : ""
                                  }`}
                                  onClick={() => void handleTrigger("run_rounds")}
                                >
                                  {activeRounds && <span className="recon-dot" aria-hidden="true" />}
                                  <span>
                                    {activeRounds
                                      ? activeRounds.status === "running"
                                        ? "Rounds Running…"
                                        : "Rounds Queued…"
                                      : "Run Rounds"}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  data-testid="open-queue-prompt"
                                  className={`recon-btn recon-btn-compact ${
                                    promptDrawerOpen ? "is-running" : ""
                                  }`}
                                  onClick={() => setPromptDrawerOpen((prev) => !prev)}
                                >
                                  <span>Queue Prompt</span>
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      }

                      if (appFoundrySubApp === "fleet-studio") {
                        return (
                          <div className="auto-sales-detail" data-testid="app-foundry-fleet-studio-detail">
                            <div className="auto-summary-card" style={{ gap: 10 }}>
                              <div className="auto-hero-title-row">
                                <span className="auto-hero-title">🎛️ Fleet Studio</span>
                                <span className="auto-status-pill is-live">LIVE</span>
                              </div>
                              <div className="muted" style={{ fontSize: 12 }}>
                                Multi-agent & edge site fleet studio on Cloudflare Workers with spend caps & 1-tap rollback.
                              </div>
                              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                                <a
                                  href="https://af-fleet-studio.unclesquatch.workers.dev"
                                  target="_blank"
                                  rel="noreferrer"
                                  className="recon-btn recon-btn-compact"
                                  style={{ textDecoration: "none" }}
                                >
                                  Open Live ↗
                                </a>
                                <a
                                  href="https://github.com/grduggan/af-fleet-studio"
                                  target="_blank"
                                  rel="noreferrer"
                                  className="recon-btn recon-btn-compact"
                                  style={{ textDecoration: "none" }}
                                >
                                  GitHub ↗
                                </a>
                              </div>
                            </div>
                          </div>
                        );
                      }

                      return (
                        <div className="studio-subapp-section" data-testid="app-foundry-grid">
                          <div className="auto-vehicle-list">
                            <button
                              type="button"
                              className="auto-vehicle-hero-tile"
                              data-testid="app-foundry-tile-git-ops"
                              onClick={() => setAppFoundrySubApp("git-ops")}
                            >
                              <div className="auto-hero-icon" aria-hidden="true">🔀</div>
                              <div className="auto-hero-body">
                                <div className="auto-hero-title-row">
                                  <span className="auto-hero-title">Git Ops</span>
                                  <span className="auto-hero-price">{overallOrb} {overallStatus}</span>
                                </div>
                                <div className="auto-hero-meta-row">
                                  <span className="auto-status-pill is-live">
                                    {gitRepos.length} Public Repos
                                  </span>
                                  <span className="muted" style={{ fontSize: 12 }}>
                                    ★ {totalStars}
                                  </span>
                                </div>
                              </div>
                              <span className="auto-hero-chevron" aria-hidden="true">›</span>
                            </button>

                            <button
                              type="button"
                              className="auto-vehicle-hero-tile"
                              data-testid="app-foundry-tile-pocket-radar"
                              onClick={() => setAppFoundrySubApp("pocket-radar")}
                            >
                              <div className="auto-hero-icon" aria-hidden="true">📡</div>
                              <div className="auto-hero-body">
                                <div className="auto-hero-title-row">
                                  <span className="auto-hero-title">Pocket Radar</span>
                                  <span className="auto-status-pill is-live">LIVE</span>
                                </div>
                                <div className="auto-hero-meta-row">
                                  <span className="muted" style={{ fontSize: 12 }}>
                                    Cloudflare Workers · Durable Objects PWA
                                  </span>
                                </div>
                              </div>
                              <span className="auto-hero-chevron" aria-hidden="true">›</span>
                            </button>

                            <button
                              type="button"
                              className="auto-vehicle-hero-tile"
                              data-testid="app-foundry-tile-fleet-studio"
                              onClick={() => setAppFoundrySubApp("fleet-studio")}
                            >
                              <div className="auto-hero-icon" aria-hidden="true">🎛️</div>
                              <div className="auto-hero-body">
                                <div className="auto-hero-title-row">
                                  <span className="auto-hero-title">Fleet Studio</span>
                                  <span className="auto-status-pill is-live">LIVE</span>
                                </div>
                                <div className="auto-hero-meta-row">
                                  <span className="muted" style={{ fontSize: 12 }}>
                                    Edge Site Editor · Spend Caps & Rollback
                                  </span>
                                </div>
                              </div>
                              <span className="auto-hero-chevron" aria-hidden="true">›</span>
                            </button>
                          </div>
                        </div>
                      );
                    })()}

                    {selectedFactory.slug === "contract-ops" && (() => {
                      const coAllCards = selectedFactory.paste_cards ?? [];
                      const isSentDoneCard = (c: PasteCard): boolean => {
                        if (tombstonedIds[c.id]) return false;
                        const st = String(c.status || "").trim().toUpperCase();
                        if (st === "CLOSED" || st === "PASSED") return false;
                        const ev = state?.deal_reply_events?.[c.id];
                        return Boolean(
                          c.is_done ||
                            c.sent_at ||
                            st === "SENT_ACKED" ||
                            c.zone === "DONE" ||
                            resolveCardTurnState(c) === "WAIT" ||
                            ev?.status === "sent"
                        );
                      };
                      const sentDoneDeals = coAllCards.filter(isSentDoneCard);
                      const sentDoneIds = new Set(sentDoneDeals.map((c) => c.id));
                      const { dealReplies: rawDeals, portalAssists: rawPortals } = partitionContractOpsCards(
                        coAllCards
                      );
                      const dealReplies = rawDeals.filter((c) => !tombstonedIds[c.id] && !sentDoneIds.has(c.id));
                      const portalAssists = rawPortals.filter((c) => !tombstonedIds[c.id] && !sentDoneIds.has(c.id));
                      const deckCards = sortPocketRadarDeck([...dealReplies, ...portalAssists]).slice(0, 50);
                      const { emailLeads, contractLeads, w2Leads } =
                        partitionStructuredDeck(deckCards);
                      const firstActiveCard = emailLeads[0] ?? contractLeads[0] ?? w2Leads[0] ?? null;
                      const resolvedExpandedDealId =
                        expandedDealCardId === undefined
                          ? firstActiveCard?.id ?? null
                          : expandedDealCardId && deckCards.some((c) => c.id === expandedDealCardId)
                          ? expandedDealCardId
                          : expandedDealCardId === null
                          ? null
                          : firstActiveCard?.id ?? null;
                      const funnel = state?.snapshot.contract_ops_funnel;
                      const execBoard = resolveExecTelemetryBoard({
                        funnel,
                        deckCards,
                        sentDoneDeals,
                        resolveTier: resolveCardCompTier,
                        snapshotGeneratedAt: state?.snapshot.generated_at,
                      });

                      type GlanceMetricKey = "next" | "wait" | "followups" | "done" | "hot" | "filtered";
                      const formatCardItem = (c: PasteCard): string => {
                        const co = (c.company || "").trim();
                        const title = (c.role || c.title || "Opportunity").trim();
                        const next = (c.next_action || "").trim();
                        const label = co && !title.toLowerCase().includes(co.toLowerCase()) ? `${co} — ${title}` : title;
                        return next ? `${label} (${next})` : label;
                      };
                      const renderGlanceScorecard = (opts: {
                        scope: "hub" | "tier";
                        activeMetric: GlanceMetricKey | null;
                        onSelect: (m: GlanceMetricKey | null) => void;
                        counts: {
                          next: number;
                          wait: number;
                          followups: number;
                          done: number;
                          hot: number;
                          filtered: number;
                        };
                        scopedActiveCards: PasteCard[];
                        scopedSentDone: PasteCard[];
                      }) => {
                        const { scope, activeMetric, onSelect, counts, scopedActiveCards, scopedSentDone } = opts;
                        const prefix = scope === "hub" ? "exec" : "tier-exec";
                        const nextCards = scopedActiveCards.filter((c) => resolveCardTurnState(c) === "NEXT");
                        const waitCards = scopedSentDone.filter(
                          (c) => resolveCardTurnState(c) === "WAIT" && !c.is_done && !c.sent_at
                        );
                        const followupCards = scopedSentDone.filter((c) =>
                          String(c.status || "").toUpperCase().includes("FOLLOW")
                        );
                        const doneCards = scopedSentDone.filter((c) =>
                          Boolean(
                            c.is_done ||
                              c.sent_at ||
                              ["SENT_ACKED", "CLOSED", "DONE", "PASSED", "CLOSED_REJECTED"].includes(
                                String(c.status || "").toUpperCase()
                              )
                          )
                        );
                        const hotCards = scopedActiveCards.filter((c) => {
                          const wf = resolveCardWorkflowType(c);
                          return wf === "EMAIL_REPLY" || String(c.status || "").toUpperCase().includes("HOT");
                        });
                        const tiles: Array<{
                          key: GlanceMetricKey;
                          label: string;
                          count: number;
                          hot?: boolean;
                          title: string;
                          desc: string;
                          items: string[];
                        }> = [
                          {
                            key: "next",
                            label: "Your Turn",
                            count: counts.next,
                            title: "Your Turn (NEXT)",
                            desc: "Active opportunities waiting on your reply or application step.",
                            items: nextCards.slice(0, 4).map(formatCardItem),
                          },
                          {
                            key: "wait",
                            label: "Waiting",
                            count: counts.wait,
                            title: "Waiting (WAIT)",
                            desc: "Outreach sent and waiting on a recruiter or hiring manager reply.",
                            items: waitCards.slice(0, 4).map(formatCardItem),
                          },
                          {
                            key: "followups",
                            label: "Follow-Ups",
                            count: counts.followups,
                            title: "Follow-Ups Sent",
                            desc: "Scheduled or completed follow-up nudges sent on open threads.",
                            items: followupCards.slice(0, 4).map(formatCardItem),
                          },
                          {
                            key: "done",
                            label: "Closed",
                            count: counts.done,
                            title: "Closed / Done",
                            desc: "Submitted, replied, or closed-out items cleared from your active queue.",
                            items: doneCards.slice(0, 4).map(formatCardItem),
                          },
                          {
                            key: "hot",
                            label: "Hot Replies",
                            count: counts.hot,
                            hot: true,
                            title: "Hot Replies",
                            desc: "Inbound email replies or high-signal recruiter responses ready for action.",
                            items: hotCards.slice(0, 4).map(formatCardItem),
                          },
                          {
                            key: "filtered",
                            label: "Filtered",
                            count: counts.filtered,
                            title: "Filtered / Held",
                            desc: "Leads held below the dispatch quality floor or rate threshold.",
                            items: [],
                          },
                        ];
                        const selectedTile = activeMetric ? tiles.find((t) => t.key === activeMetric) : null;
                        return (
                          <>
                            <div className="co-exec-scorecard" data-testid={`co-${prefix}-scorecard`}>
                              {tiles.map((t) => {
                                const isSel = activeMetric === t.key;
                                return (
                                  <button
                                    key={t.key}
                                    type="button"
                                    aria-pressed={isSel}
                                    className={`co-funnel-cell${t.hot ? " is-hot" : ""}${isSel ? " is-selected" : ""}`}
                                    data-testid={`${prefix}-cell-${t.key}`}
                                    onClick={() => onSelect(isSel ? null : t.key)}
                                  >
                                    <span className="co-funnel-num">{t.count}</span>
                                    <span className="co-funnel-lbl">{t.label}</span>
                                  </button>
                                );
                              })}
                            </div>
                            {selectedTile && (
                              <div className="co-funnel-explain" data-testid={`${prefix}-explain-${selectedTile.key}`}>
                                <div className="co-funnel-explain-title">
                                  {selectedTile.title} · {selectedTile.count}
                                </div>
                                <div className="co-funnel-explain-desc">{selectedTile.desc}</div>
                                {selectedTile.items.length > 0 && (
                                  <ul className="co-funnel-explain-list">
                                    {selectedTile.items.map((item, idx) => (
                                      <li key={idx}>{item}</li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                            )}
                          </>
                        );
                      };

                      return (
                        <div className="co-shell" data-testid="contract-ops-view">
                          {!coTierSlug ? (
                            <>
                              {/* Collapsible Contract Ops · At a Glance Hub Tray */}
                              <div className="co-exec-board" data-testid="co-exec-board">
                                <button
                                  type="button"
                                  className="co-glance-toggle"
                                  aria-expanded={coHubGlanceOpen}
                                  data-testid="co-hub-glance-toggle"
                                  onClick={() => setCoHubGlanceOpen((v) => !v)}
                                >
                                  <span className="co-glance-title">Contract Ops · At a Glance</span>
                                  <span className="co-glance-right">
                                    <span className="co-glance-summary-badge" data-testid="co-hub-glance-badge">
                                      {execBoard.awaitingYouNext} NEXT · {execBoard.dailyCapUsed}/{execBoard.dailyCapLimit}
                                    </span>
                                    <span className="co-glance-chevron" aria-hidden="true">
                                      {coHubGlanceOpen ? "▾" : "▸"}
                                    </span>
                                  </span>
                                </button>

                                {coHubGlanceOpen && (
                                  <div className="co-exec-body" data-testid="co-hub-glance-body">
                                    <div className="co-exec-wave-strip" data-testid="co-exec-wave-strip">
                                      <span>Last Run: {execBoard.lastWaveAt}</span>
                                      <span aria-hidden="true">·</span>
                                      <span>Next: {execBoard.nextWaveAt}</span>
                                      <span aria-hidden="true">·</span>
                                      <span>
                                        Daily Cap: {execBoard.dailyCapUsed}/{execBoard.dailyCapLimit}
                                      </span>
                                    </div>

                                    <div className="co-exec-tier-strip" data-testid="co-exec-tier-strip">
                                      <span className="co-exec-tier-pill">
                                        $150+: {execBoard.tierCounts.T4_150_PLUS}
                                      </span>
                                      <span className="co-exec-tier-pill">
                                        $115–149: {execBoard.tierCounts.T3_115_149}
                                      </span>
                                      <span className="co-exec-tier-pill">
                                        $90–114: {execBoard.tierCounts.T2_90_114}
                                      </span>
                                      <span className="co-exec-tier-pill">
                                        $75–89: {execBoard.tierCounts.T1_75_89}
                                      </span>
                                    </div>

                                    {renderGlanceScorecard({
                                      scope: "hub",
                                      activeMetric: coHubMetric,
                                      onSelect: setCoHubMetric,
                                      counts: {
                                        next: execBoard.awaitingYouNext,
                                        wait: execBoard.awaitingReplyWait,
                                        followups: execBoard.followUpsSent,
                                        done: execBoard.closedDone,
                                        hot: execBoard.hotReplies,
                                        filtered: execBoard.filteredHeld,
                                      },
                                      scopedActiveCards: deckCards,
                                      scopedSentDone: sentDoneDeals,
                                    })}

                                    <div className="co-exec-recent" data-testid="co-exec-recent-runs">
                                      {execBoard.recentRuns.map((line, i) => (
                                        <div key={i} className="co-exec-recent-line">
                                          {line}
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                )}
                              </div>

                              <div className="co-tier-list" data-testid="co-tier-hub">
                                {CO_TIER_META.map((tier) => {
                                  const tierActive = deckCards.filter((c) => resolveCardCompTier(c) === tier.key);
                                  const tierNextCount = tierActive.filter((c) => resolveCardTurnState(c) === "NEXT").length;
                                  const tierEmailCount = tierActive.filter((c) => {
                                    const wf = resolveCardWorkflowType(c);
                                    return wf === "EMAIL_REPLY" || wf === "EMAIL_OUTREACH";
                                  }).length;
                                  const tierPortalCount = tierActive.length - tierEmailCount;
                                  return (
                                    <button
                                      key={tier.key}
                                      type="button"
                                      className={`co-tier-card ${tier.cls}`}
                                      data-testid={`co-tier-tile-${tier.key}`}
                                      onClick={() => {
                                        setWaitingDoneOpen(false);
                                        setCoTierSlug(tier.key);
                                      }}
                                    >
                                      <div className="co-tier-icon" aria-hidden="true">
                                        {tier.icon}
                                      </div>
                                      <div className="co-tier-body">
                                        <div className="co-tier-title">
                                          {tier.range} · {tier.title}
                                        </div>
                                        <div className="co-tier-meta">
                                          <span className="co-tier-pill is-next">{tierNextCount} NEXT</span>
                                          <span className="co-tier-pill">{tierActive.length} Active</span>
                                          <span>
                                            {tierEmailCount} ✉️ · {tierPortalCount} 🖥️
                                          </span>
                                        </div>
                                      </div>
                                      <span className="auto-hero-chevron" aria-hidden="true">
                                        ›
                                      </span>
                                    </button>
                                  );
                                })}
                                <div className="studio-bridge-row">
                                  <span
                                    className={`freshness-pill ${freshness.stale ? "is-stale" : ""}`}
                                    data-testid="co-mac-bridge"
                                  >
                                    Mac bridge: {freshness.label}
                                  </span>
                                </div>
                              </div>
                            </>
                          ) : (
                            <div className="field-ops-list" data-testid="co-deals-deck">
                              {(() => {
                                const renderActiveDeckCard = (card: PasteCard) => {
                                  const tone = resolveDealBadgeTone(card.status);
                                  const isLowStale = isLowOrStaleCard(card);
                                  const turnState = resolveCardTurnState(card);
                                  const baseReply =
                                    card.staged_reply || card.guided_reply || card.paste_pitch || "";
                                  const replyText = editedReplies[card.id] ?? baseReply;
                                  const isCardExpanded = resolvedExpandedDealId === card.id;
                                  const isComposerOpen = Boolean(expandedReplyIds[card.id]);
                                  const entityName = cleanDisplayText(card.company || card.title);
                                  const roleName = cleanDisplayText(card.role);
                                  const dealValue = cleanDisplayText(card.deal_value ?? "");
                                  const nextAction = cleanDisplayText(
                                    card.next_action || card.assist_reason || ""
                                  );
                                  const workflowType = resolveCardWorkflowType(card);
                                  const isInfoSetup = workflowType === "INFO_SETUP";
                                  const isEmailWorkflow =
                                    workflowType === "EMAIL_REPLY" || workflowType === "EMAIL_OUTREACH";
                                  const outboxEv = state?.deal_reply_events?.[card.id];
                                  const hasDuplicateSendBlocked = Boolean(
                                    card.duplicate_send_blocked || outboxEv?.error === "duplicate_send_blocked"
                                  );
                                  const canShowSendEmailButton = Boolean(
                                    isEmailWorkflow &&
                                      String(workflowType) !== "PORTAL_PLATFORM" &&
                                      replyText.trim().length > 0 &&
                                      !card.sent_at &&
                                      !card.is_done &&
                                      turnState === "NEXT" &&
                                      outboxEv?.status !== "sent" &&
                                      outboxEv?.status !== "queued" &&
                                      !hasDuplicateSendBlocked
                                  );
                                  const isRewriting = Boolean(rewritingCardIds[card.id]);
                                  const badgeTone = isInfoSetup ? "info" : tone;
                                  const portalHref = card.portal_url || card.url || "";
                                  const hasPortalUrl = /^https?:\/\//i.test(portalHref);
                                  const isAssessmentCard =
                                    Boolean(card.cta_label && /assessment/i.test(card.cta_label)) ||
                                    /apply\/test|assessment/i.test(`${portalHref} ${nextAction} ${roleName}`) ||
                                    entityName.toLowerCase().includes("flywheel");
                                  const portalCtaLabel =
                                    card.cta_label || (isAssessmentCard ? "Open Assessment" : "Open Portal & Copy");
                                  const createdMs = outboxEv?.created_at ? Date.parse(outboxEv.created_at) : NaN;
                                  const isTimedOut = Boolean(
                                    outboxEv?.status === "queued" &&
                                      (timedOutSendIds[card.id] ||
                                        (!Number.isNaN(createdMs) && Date.now() - createdMs >= 90_000))
                                  );
                                  const isSending = Boolean(
                                    !isTimedOut &&
                                      (sendingCardIds[card.id] || outboxEv?.status === "queued")
                                  );
                                  const isStalePortalErrorOnEmail = Boolean(
                                    isEmailWorkflow &&
                                      outboxEv?.status === "failed" &&
                                      /open portal/i.test(outboxEv.error || "")
                                  );
                                  const isErrorDismissed = Boolean(
                                    outboxEv?.action_id && dismissedErrorActionIds[outboxEv.action_id]
                                  );
                                  const sendFailedReason =
                                    outboxEv?.status === "failed" && !isStalePortalErrorOnEmail && !isErrorDismissed
                                      ? outboxEv.error || "Bridge dispatch failed — tap Retry or Copy"
                                      : isTimedOut
                                      ? "Bridge sync timed out — tap Retry or Copy"
                                      : "";
                                  const statusLabel = isInfoSetup
                                    ? "SETUP"
                                    : `${String(card.status || "WARM").toUpperCase()}${
                                        dealValue ? ` · ${dealValue}` : ""
                                      }`;

                                  const dedupeHistoryEntries = (items: CardHistoryEntry[]): CardHistoryEntry[] => {
                                    const seen = new Set<string>();
                                    const out: CardHistoryEntry[] = [];
                                    for (const item of items) {
                                      const ts = String(item.timestamp || "").trim();
                                      const body = String(item.detail || item.summary || item.subject || "").replace(/\s+/g, " ").trim();
                                      const key = `${ts}::${body}`;
                                      if (ts && body && seen.has(key)) continue;
                                      if (ts && body) seen.add(key);
                                      out.push(item);
                                    }
                                    return out;
                                  };

                                  const renderCardHistoryAccordion = (targetCard: PasteCard, cpName: string) => {
                                    const rawEntries: CardHistoryEntry[] = Array.isArray(targetCard.history) && targetCard.history.length > 0
                                      ? targetCard.history
                                      : Array.isArray(targetCard.thread_history)
                                      ? targetCard.thread_history.map((t) => ({
                                          timestamp: t[0] || "",
                                          direction: t[1] || "INBOUND",
                                          channel: targetCard.channel === "portal" ? "Portal" : "Email",
                                          counterparty: t[2] || cpName,
                                          subject: t[3] || "",
                                          detail: t[3] || "",
                                          summary: t[3] || "",
                                        }))
                                      : [];
                                    const entries = dedupeHistoryEntries(rawEntries);
                                    const historyExpanded = Boolean(expandedHistoryIds[targetCard.id]);
                                    return (
                                      <div className="co-history-wrap">
                                        <button
                                          type="button"
                                          className="co-history-toggle"
                                          aria-expanded={historyExpanded}
                                          data-testid={`history-toggle-${targetCard.id}`}
                                          onClick={() =>
                                            setExpandedHistoryIds((prev) => ({
                                              ...prev,
                                              [targetCard.id]: !prev[targetCard.id],
                                            }))
                                          }
                                        >
                                          <span>History ({entries.length})</span>
                                          <span aria-hidden="true">{historyExpanded ? "▾" : "▸"}</span>
                                        </button>
                                        {historyExpanded && (
                                          <div
                                            className="co-history-list"
                                            data-testid={`history-list-${targetCard.id}`}
                                          >
                                            {entries.length === 0 ? (
                                              <div className="muted" style={{ fontSize: 12 }}>
                                                No touchpoints logged yet.
                                              </div>
                                            ) : (
                                              entries.map((entry, idx) => {
                                                const normDir = normalizeHistoryDirection(entry.direction);
                                                const counterparty = cleanDisplayText(entry.counterparty || cpName);
                                                const subject = cleanDisplayText(entry.subject || "");
                                                const detail = cleanDisplayText(entry.detail || entry.summary || "");
                                                const atts = Array.isArray(entry.attachments) ? entry.attachments : [];
                                                return (
                                                  <div
                                                    key={idx}
                                                    className="co-history-turn-card"
                                                    data-testid={`history-turn-${targetCard.id}-${idx}`}
                                                  >
                                                    <div className="co-history-meta">
                                                      <span
                                                        className={`co-history-dir ${
                                                          normDir === "INBOUND" ? "is-in" : "is-out"
                                                        }`}
                                                      >
                                                        {normDir}
                                                      </span>
                                                      <span className="co-history-cp">{counterparty}</span>
                                                      <span className="co-history-ts">{entry.timestamp}</span>
                                                      {atts.length > 0 && (
                                                        <span
                                                          className="co-history-att-pill"
                                                          data-testid={`history-att-${targetCard.id}-${idx}`}
                                                        >
                                                          📎 {atts.join(", ")}
                                                        </span>
                                                      )}
                                                    </div>
                                                    {subject && (
                                                      <div className="co-history-subject">{subject}</div>
                                                    )}
                                                    {detail && (
                                                      <div
                                                        className="co-history-detail"
                                                        data-testid={`history-detail-${targetCard.id}-${idx}`}
                                                      >
                                                        {detail}
                                                      </div>
                                                    )}
                                                  </div>
                                                );
                                              })
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  };

                                  return (
                                    <div
                                      key={card.id}
                                      className={`item-box field-shop-card co-card is-${badgeTone} ${
                                        isCardExpanded ? "is-expanded" : ""
                                      } ${isLowStale ? "is-low-stale" : ""} ${
                                        turnState === "WAIT" ? "is-turn-wait" : "is-turn-next"
                                      }`}
                                      data-testid={`deal-card-${card.id}`}
                                      data-turn-state={turnState}
                                    >
                                      <button
                                        type="button"
                                        className="field-shop-header-btn"
                                        aria-expanded={isCardExpanded}
                                        data-testid={`deal-header-${card.id}`}
                                        onClick={(e) => {
                                          const cardEl = e.currentTarget.closest<HTMLElement>(".field-shop-card");
                                          setExpandedDealCardId(isCardExpanded ? null : card.id);
                                          scrollCardToTop(cardEl);
                                        }}
                                      >
                                        <div className="field-shop-head-left">
                                          <span
                                            className={`co-channel-badge ${
                                              isInfoSetup
                                                ? "co-channel-info"
                                                : isEmailWorkflow
                                                ? "co-channel-email"
                                                : "co-channel-portal"
                                            }`}
                                            aria-label={
                                              isInfoSetup
                                                ? "Platform Account Setup"
                                                : isEmailWorkflow
                                                ? "Direct Email Reply"
                                                : "Portal Copy & Paste"
                                            }
                                            data-testid={`deal-channel-${card.id}`}
                                          >
                                            {isInfoSetup ? "ℹ️" : isEmailWorkflow ? "✉️" : "🖥️"}
                                          </span>
                                          <div className="field-shop-title-wrap">
                                            <span className="field-shop-name">{entityName}</span>
                                            {roleName && (
                                              <span className="field-shop-city">{roleName}</span>
                                            )}
                                            <span
                                              className={`co-resume-badge ${
                                                card.resume_sent_on_thread
                                                  ? "is-on-file"
                                                  : shouldAttachResumeForCard(card)
                                                  ? "is-attached"
                                                  : "is-none"
                                              }`}
                                              data-testid={`resume-badge-${card.id}`}
                                            >
                                              {card.resume_sent_on_thread
                                                ? "✅ Resume On File"
                                                : shouldAttachResumeForCard(card)
                                                ? "📎 Greg_Duggan_Core_Resume.pdf (Attached)"
                                                : "No Attachment"}
                                            </span>
                                          </div>
                                        </div>
                                        <div className="field-shop-head-right">
                                          {isLowStale && (
                                            <span
                                              className="co-low-stale-badge"
                                              data-testid="deal-low-stale-badge"
                                            >
                                              LOW / STALE
                                            </span>
                                          )}
                                          <span
                                            className={`field-status-pill co-status-pill-${badgeTone}`}
                                            data-testid="deal-value-pill"
                                          >
                                            {statusLabel}
                                          </span>
                                          <span className="field-chevron" aria-hidden="true">
                                            {isCardExpanded ? "▾" : "▸"}
                                          </span>
                                        </div>
                                      </button>

                                      {isCardExpanded && (
                                        <div className="field-shop-body" data-testid={`deal-body-${card.id}`}>
                                          <div
                                            className={`co-next-step ${
                                              turnState === "WAIT" ? "is-wait" : "is-next"
                                            }`}
                                            data-testid="deal-next-action"
                                          >
                                            <div>
                                              <span className="co-next-label">
                                                {turnState === "WAIT" ? "WAIT:" : "NEXT:"}
                                              </span>{" "}
                                              {nextAction ||
                                                (turnState === "WAIT"
                                                  ? "Awaiting their response."
                                                  : isEmailWorkflow
                                                  ? "Ready to send email."
                                                  : "Open portal & submit pitch.")}
                                            </div>
                                            {turnState === "WAIT" && (
                                              <div className="co-wait-sub">
                                                Ball in their court — hold until reply or follow-up window
                                              </div>
                                            )}
                                          </div>
                                          {card.story_summary && (
                                            <div className="co-story-summary" data-testid="deal-story-summary">
                                              {cleanDisplayText(card.story_summary)}
                                            </div>
                                          )}
                                          {card.pilot_note && cleanDisplayText(card.pilot_note).trim() && (
                                            <div className="co-pilot-note" data-testid="deal-pilot-note">
                                              <span className="co-pilot-note-label">Pilot Note:</span>
                                              {cleanDisplayText(card.pilot_note)}
                                            </div>
                                          )}

                                          {isComposerOpen ? (
                                            <div className="co-composer-box" data-testid={`composer-${card.id}`}>
                                              <textarea
                                                className="co-reply-editor"
                                                rows={5}
                                                data-testid={`reply-editor-${card.id}`}
                                                value={replyText}
                                                onChange={(e) =>
                                                  setEditedReplies((prev) => ({
                                                    ...prev,
                                                    [card.id]: e.target.value,
                                                  }))
                                                }
                                              />
                                              {isEmailWorkflow && (
                                                <div className="co-composer-attach-row">
                                                  <button
                                                    type="button"
                                                    className={`co-attach-toggle ${
                                                      shouldAttachResumeForCard(card) ? "is-attached" : "is-detached"
                                                    }`}
                                                    data-testid={`attach-toggle-${card.id}`}
                                                    onClick={() =>
                                                      setAttachResumeOverrides((prev) => ({
                                                        ...prev,
                                                        [card.id]: !shouldAttachResumeForCard(card),
                                                      }))
                                                    }
                                                  >
                                                    {shouldAttachResumeForCard(card)
                                                      ? "📎 Greg_Duggan_Core_Resume.pdf (Attached) · Detach"
                                                      : card.resume_sent_on_thread
                                                      ? "✅ Resume On File · Attach Again"
                                                      : "No Attachment · Attach Resume"}
                                                  </button>
                                                </div>
                                              )}
                                              <div className="co-actions-row">
                                                {isEmailWorkflow ? (
                                                  <>
                                                    {canShowSendEmailButton && (
                                                      <button
                                                        type="button"
                                                        className="pill-btn pill-primary co-btn-grow"
                                                        data-testid={`send-now-${card.id}`}
                                                        onClick={() => void handleSendDealReply(card)}
                                                      >
                                                        Send Now
                                                      </button>
                                                    )}
                                                    {aiAvailable && replyText.trim().length > 0 && (
                                                      <button
                                                        type="button"
                                                        className="co-tighten-btn"
                                                        data-testid={`tighten-reply-${card.id}`}
                                                        disabled={isRewriting}
                                                        onClick={() => void handleTightenReply(card)}
                                                      >
                                                        {isRewriting ? "Tightening…" : "Tighten"}
                                                      </button>
                                                    )}
                                                  </>
                                                ) : (
                                                  <button
                                                    type="button"
                                                    className="pill-btn pill-primary co-btn-grow"
                                                    data-testid={`open-portal-${card.id}`}
                                                    onClick={() => {
                                                      if (replyText) {
                                                        void handleCopyText(replyText, entityName, card.id);
                                                      }
                                                      if (hasPortalUrl) {
                                                        window.open(portalHref, "_blank", "noopener,noreferrer");
                                                      }
                                                    }}
                                                  >
                                                    {portalCtaLabel}
                                                  </button>
                                                )}
                                                <button
                                                  type="button"
                                                  className="pill-btn"
                                                  data-testid={`close-composer-${card.id}`}
                                                  onClick={() =>
                                                    setExpandedReplyIds((prev) => ({
                                                      ...prev,
                                                      [card.id]: false,
                                                    }))
                                                  }
                                                >
                                                  Cancel
                                                </button>
                                              </div>
                                            </div>
                                          ) : (
                                            <>
                                              {sendFailedReason && (
                                                <div
                                                  className="co-send-error-banner"
                                                  role="alert"
                                                  data-testid={`send-error-${card.id}`}
                                                >
                                                  {sendFailedReason}
                                                </div>
                                              )}
                                              <div className="co-actions-row">
                                                {isInfoSetup ? (
                                                  <>
                                                    <button
                                                      type="button"
                                                      className="pill-btn pill-primary co-btn-grow"
                                                      data-testid={`open-platform-${card.id}`}
                                                      onClick={() => {
                                                        if (hasPortalUrl) {
                                                          window.open(portalHref, "_blank", "noopener,noreferrer");
                                                        }
                                                      }}
                                                    >
                                                      Open Platform
                                                    </button>
                                                  </>
                                                ) : isEmailWorkflow ? (
                                                  <>
                                                    {isSending ? (
                                                      <span
                                                        className="co-sending-pill"
                                                        data-testid={`sending-btn-${card.id}`}
                                                      >
                                                        <span className="co-spinner" aria-hidden="true" />
                                                        Sending via Bridge...
                                                      </span>
                                                    ) : canShowSendEmailButton ? (
                                                      <>
                                                        <button
                                                          type="button"
                                                          className="pill-btn pill-primary co-btn-grow"
                                                          data-testid={`send-email-${card.id}`}
                                                          onClick={() => {
                                                            if (outboxEv?.status === "failed" && outboxEv.action_id) {
                                                              setDismissedErrorActionIds((prev) => ({
                                                                ...prev,
                                                                [outboxEv.action_id]: true,
                                                              }));
                                                            }
                                                            setExpandedReplyIds((prev) => ({
                                                              ...prev,
                                                              [card.id]: true,
                                                            }));
                                                          }}
                                                        >
                                                          Send Email
                                                        </button>
                                                        {aiAvailable && replyText.trim().length > 0 && (
                                                          <button
                                                            type="button"
                                                            className="co-tighten-btn"
                                                            data-testid={`tighten-reply-${card.id}`}
                                                            disabled={isRewriting}
                                                            onClick={() => void handleTightenReply(card)}
                                                          >
                                                            {isRewriting ? "Tightening…" : "Tighten"}
                                                          </button>
                                                        )}
                                                      </>
                                                    ) : null}
                                                  </>
                                                ) : (
                                                  <>
                                                    <button
                                                      type="button"
                                                      className="pill-btn pill-primary co-btn-grow"
                                                      data-testid={`open-portal-${card.id}`}
                                                      onClick={() => {
                                                        if (replyText) {
                                                          void handleCopyText(replyText, entityName, card.id);
                                                        }
                                                        if (hasPortalUrl) {
                                                          window.open(portalHref, "_blank", "noopener,noreferrer");
                                                        }
                                                      }}
                                                    >
                                                      {portalCtaLabel}
                                                    </button>
                                                  </>
                                                )}
                                              </div>
                                            </>
                                          )}

                                          {/* Expandable Bottom History (N) Accordion */}
                                          {renderCardHistoryAccordion(card, entityName)}
                                        </div>
                                      )}
                                    </div>
                                  );
                                };

                                return (() => {
                                  const tierMeta = CO_TIER_META.find((t) => t.key === coTierSlug);
                                  const tierDeckCards = deckCards.filter((c) => resolveCardCompTier(c) === coTierSlug);
                                  const tierEmailLeads = tierDeckCards.filter((c) => {
                                    const wf = resolveCardWorkflowType(c);
                                    return wf === "EMAIL_REPLY" || wf === "EMAIL_OUTREACH";
                                  });
                                  const tierPortalLeads = tierDeckCards.filter((c) => {
                                    const wf = resolveCardWorkflowType(c);
                                    return wf !== "EMAIL_REPLY" && wf !== "EMAIL_OUTREACH";
                                  });
                                  const tierWaitingDone = sentDoneDeals.filter(
                                    (c) => resolveCardCompTier(c) === coTierSlug
                                  );

                                  const isEmailAccordionOpen =
                                    tierEmailOpen[coTierSlug] ?? tierEmailLeads.length > 0;
                                  const isPortalAccordionOpen =
                                    tierPortalOpen[coTierSlug] ??
                                    (tierEmailLeads.length === 0 || tierPortalLeads.length > 0);

                                  const scanTrigger = findActiveTrigger(
                                    triggers,
                                    "scan_contract_ops",
                                    "contract-ops",
                                    coTierSlug
                                  );
                                  const emailTrigger = findActiveTrigger(triggers, "check_email", "contract-ops");
                                  const isScanBusy = busyId === `trigger:scan_contract_ops:${coTierSlug}`;
                                  const isEmailBusy = busyId === `trigger:check_email:${coTierSlug}`;

                                  const latestTierTrigger = triggers.find(
                                    (t) =>
                                      (t.command === "scan_contract_ops" &&
                                        String(t.comp_tier || "") === coTierSlug) ||
                                      (t.command === "check_email" &&
                                        String(t.comp_tier || "") === coTierSlug)
                                  );

                                  const latestSummary = String(latestTierTrigger?.result_summary || "").trim();
                                  const isErrorReceipt =
                                    latestTierTrigger?.status === "failed" ||
                                    /^Error:/i.test(latestSummary);
                                  let receiptText = "";
                                  let receiptState: "running" | "done" | "failed" | "" = "";
                                  if (scanTrigger || isScanBusy) {
                                    receiptState = "running";
                                    receiptText = `Scanning ${tierMeta?.range || coTierSlug}…`;
                                  } else if (emailTrigger || isEmailBusy) {
                                    receiptState = "running";
                                    receiptText = "Checking Inbox…";
                                  } else if (isErrorReceipt) {
                                    receiptState = "failed";
                                    receiptText = latestSummary
                                      ? `✕ ${latestSummary}`
                                      : "✕ Scan failed — tap to retry";
                                  } else if (latestTierTrigger?.status === "completed") {
                                    receiptState = "done";
                                    receiptText = latestSummary
                                      ? `✓ ${latestSummary}`
                                      : `✓ Scan complete · 0 new leads in ${tierMeta?.range || coTierSlug}`;
                                  }

                                  const isTierGlanceOpen = coTierGlanceOpen[coTierSlug] ?? false;
                                  const tierBoard = resolveExecTelemetryBoard({
                                    funnel: undefined,
                                    deckCards: tierDeckCards,
                                    sentDoneDeals: tierWaitingDone,
                                    resolveTier: resolveCardCompTier,
                                    snapshotGeneratedAt: state?.snapshot.generated_at,
                                  });
                                  const latestTierScanTs = (() => {
                                    const ts = latestTierTrigger?.requested_at || state?.snapshot.generated_at || "";
                                    const d = ts ? new Date(ts) : null;
                                    if (!d || Number.isNaN(d.getTime())) return execBoard.lastWaveAt;
                                    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
                                  })();
                                  const tierRecentLines = [
                                    ...(latestTierTrigger?.result_summary
                                      ? [`${latestTierScanTs} · ${latestTierTrigger.result_summary}`]
                                      : []),
                                    `${latestTierScanTs} · ${tierDeckCards.length} active (${tierEmailLeads.length} email · ${tierPortalLeads.length} portal)`,
                                  ].slice(0, 3);

                                  return (
                                    <>
                                      <div className="co-exec-board" data-testid="co-tier-glance-tray">
                                        <button
                                          type="button"
                                          className="co-glance-toggle"
                                          aria-expanded={isTierGlanceOpen}
                                          data-testid="co-tier-glance-toggle"
                                          onClick={() =>
                                            setCoTierGlanceOpen((prev) => ({
                                              ...prev,
                                              [coTierSlug]: !isTierGlanceOpen,
                                            }))
                                          }
                                        >
                                          <span className="co-glance-title">
                                            At a Glance · {tierMeta?.range || coTierSlug}
                                          </span>
                                          <span className="co-glance-right">
                                            <span className="co-glance-summary-badge" data-testid="co-tier-glance-badge">
                                              Last Scan: {latestTierScanTs}
                                            </span>
                                            <span className="co-glance-chevron" aria-hidden="true">
                                              {isTierGlanceOpen ? "▾" : "▸"}
                                            </span>
                                          </span>
                                        </button>

                                        <div className="co-tier-actions-row" data-testid="co-tier-actions">
                                          <button
                                            type="button"
                                            className="co-tier-action-pill"
                                            data-testid="trigger-scan_tier"
                                            disabled={isScanBusy || Boolean(scanTrigger)}
                                            onClick={() =>
                                              void handleTrigger("scan_contract_ops", "contract-ops", coTierSlug)
                                            }
                                          >
                                            {scanTrigger || isScanBusy ? "Scanning Tier…" : "Scan Tier"}
                                          </button>
                                          <button
                                            type="button"
                                            className="co-tier-action-pill"
                                            data-testid="trigger-check_email"
                                            disabled={isEmailBusy || Boolean(emailTrigger)}
                                            onClick={() =>
                                              void handleTrigger("check_email", "contract-ops", coTierSlug)
                                            }
                                          >
                                            {emailTrigger || isEmailBusy ? "Checking Inbox…" : "Check Inbox"}
                                          </button>
                                        </div>

                                        {receiptText && (
                                          <div
                                            className={`co-tier-receipt ${
                                              receiptState === "done"
                                                ? "is-done"
                                                : receiptState === "failed"
                                                ? "is-failed"
                                                : "is-running"
                                            }`}
                                            data-testid="co-tier-run-receipt"
                                          >
                                            {receiptState === "running" && (
                                              <span className="co-hourglass-spin" aria-hidden="true">
                                                ⏳
                                              </span>
                                            )}
                                            <span>{receiptText}</span>
                                          </div>
                                        )}

                                        {isTierGlanceOpen && (
                                          <div className="co-exec-body" data-testid="co-tier-glance-body">
                                            {renderGlanceScorecard({
                                              scope: "tier",
                                              activeMetric: coTierMetric,
                                              onSelect: setCoTierMetric,
                                              counts: {
                                                next: tierBoard.awaitingYouNext,
                                                wait: tierBoard.awaitingReplyWait,
                                                followups: tierBoard.followUpsSent,
                                                done: tierBoard.closedDone,
                                                hot: tierDeckCards.filter(
                                                  (c) =>
                                                    resolveCardWorkflowType(c) === "EMAIL_REPLY" ||
                                                    String(c.status || "").toUpperCase().includes("HOT")
                                                ).length,
                                                filtered: 0,
                                              },
                                              scopedActiveCards: tierDeckCards,
                                              scopedSentDone: tierWaitingDone,
                                            })}
                                            <div className="co-exec-recent" data-testid="co-tier-recent-runs">
                                              {tierRecentLines.map((line, i) => (
                                                <div key={i} className="co-exec-recent-line">
                                                  {line}
                                                </div>
                                              ))}
                                            </div>
                                          </div>
                                        )}
                                      </div>

                                      <div className="co-zone-accordion">
                                        <button
                                          type="button"
                                          className="co-track-accordion-btn"
                                          aria-expanded={isEmailAccordionOpen}
                                          data-testid="zone-label-email"
                                          onClick={() =>
                                            setTierEmailOpen((prev) => ({
                                              ...prev,
                                              [coTierSlug]: !isEmailAccordionOpen,
                                            }))
                                          }
                                        >
                                          <span>EMAIL LEADS ({tierEmailLeads.length})</span>
                                          <span aria-hidden="true">{isEmailAccordionOpen ? "▾" : "▸"}</span>
                                        </button>
                                        {isEmailAccordionOpen &&
                                          (tierEmailLeads.length === 0 ? (
                                            <div className="co-caught-up-banner" data-testid="email-caught-up">
                                              All Caught Up · 0 Replies Owed
                                            </div>
                                          ) : (
                                            tierEmailLeads.map(renderActiveDeckCard)
                                          ))}
                                      </div>

                                      <hr className="co-powder-blue-divider" data-testid="powder-blue-divider" />

                                      <div className="co-zone-accordion">
                                        <button
                                          type="button"
                                          className="co-track-accordion-btn"
                                          aria-expanded={isPortalAccordionOpen}
                                          data-testid="zone-label-portal"
                                          onClick={() =>
                                            setTierPortalOpen((prev) => ({
                                              ...prev,
                                              [coTierSlug]: !isPortalAccordionOpen,
                                            }))
                                          }
                                        >
                                          <span>PORTAL LEADS ({tierPortalLeads.length})</span>
                                          <span aria-hidden="true">{isPortalAccordionOpen ? "▾" : "▸"}</span>
                                        </button>
                                        {isPortalAccordionOpen &&
                                          (tierPortalLeads.length === 0 ? (
                                            <div className="muted" style={{ fontSize: 12, padding: "4px 2px 8px" }}>
                                              No portal leads in this tier.
                                            </div>
                                          ) : (
                                            tierPortalLeads.map(renderActiveDeckCard)
                                          ))}
                                      </div>

                                      <div className="co-done-section" data-testid="co-done-deck">
                                        <button
                                          type="button"
                                          className="co-track-accordion-btn is-muted"
                                          aria-expanded={waitingDoneOpen}
                                          data-testid="zone-label-done"
                                          onClick={() => setWaitingDoneOpen((prev) => !prev)}
                                        >
                                          <span>WAITING / DONE ({tierWaitingDone.length})</span>
                                          <span aria-hidden="true">{waitingDoneOpen ? "▾" : "▸"}</span>
                                        </button>
                                        {waitingDoneOpen &&
                                          (tierWaitingDone.length === 0 ? (
                                            <div className="muted" style={{ fontSize: 12, padding: "4px 2px 8px" }}>
                                              No waiting or completed deals in this tier.
                                            </div>
                                          ) : (
                                            tierWaitingDone.map((card) => {
                                  const outboxEv = state?.deal_reply_events?.[card.id];
                                  const sentAtIso = card.sent_at || (outboxEv?.status === "sent" ? outboxEv.sent_at : undefined);
                                  const sentHHMM = formatSentTimeHHMM(sentAtIso);
                                  const isExplicitSent = Boolean(
                                    card.is_done || card.sent_at || String(card.status || "").toUpperCase() === "SENT_ACKED" || outboxEv?.status === "sent"
                                  );
                                  const entityName = cleanDisplayText(card.company || card.title);
                                  const roleName = cleanDisplayText(card.role);
                                  const nextAction = cleanDisplayText(card.next_action || card.assist_reason || "");
                                  const sentPreview = cleanDisplayText(editedReplies[card.id] ?? card.guided_reply ?? card.paste_pitch ?? "");
                                  const wf = resolveCardWorkflowType(card);
                                  const isEmailWf = wf === "EMAIL_REPLY" || wf === "EMAIL_OUTREACH";
                                  const isDoneExpanded = expandedDoneCardId === card.id;
                                  const rawDoneHistoryList: CardHistoryEntry[] =
                                    Array.isArray(card.history) && card.history.length > 0
                                      ? card.history
                                      : Array.isArray(card.thread_history)
                                      ? card.thread_history.map((t) => ({
                                          timestamp: t[0] || "",
                                          direction: t[1] || "INBOUND",
                                          channel: card.channel === "portal" ? "Portal" : "Email",
                                          counterparty: t[2] || entityName,
                                          subject: t[3] || "",
                                          detail: t[3] || "",
                                          summary: t[3] || "",
                                        }))
                                      : [];
                                  const doneSeen = new Set<string>();
                                  const doneHistoryList = rawDoneHistoryList.filter((item) => {
                                    const ts = String(item.timestamp || "").trim();
                                    const body = String(item.detail || item.summary || item.subject || "").replace(/\s+/g, " ").trim();
                                    const key = `${ts}::${body}`;
                                    if (ts && body && doneSeen.has(key)) return false;
                                    if (ts && body) doneSeen.add(key);
                                    return true;
                                  });
                                  const isDoneHistoryOpen = Boolean(expandedHistoryIds[card.id]);
                                  return (
                                    <div
                                      key={card.id}
                                      className={`item-box field-shop-card co-card co-card-done ${
                                        isDoneExpanded ? "is-expanded" : ""
                                      }`}
                                      data-testid={`done-card-${card.id}`}
                                    >
                                      <button
                                        type="button"
                                        className="field-shop-header-btn"
                                        aria-expanded={isDoneExpanded}
                                        data-testid={`done-header-${card.id}`}
                                        onClick={(e) => {
                                          const cardEl = e.currentTarget.closest<HTMLElement>(".field-shop-card");
                                          setExpandedDoneCardId(isDoneExpanded ? null : card.id);
                                          scrollCardToTop(cardEl);
                                        }}
                                      >
                                        <div className="field-shop-head-left">
                                          <span
                                            className={`co-channel-badge ${
                                              isEmailWf ? "co-channel-email" : "co-channel-portal"
                                            }`}
                                            aria-label={isEmailWf ? "Direct Email Reply" : "Portal Copy & Paste"}
                                          >
                                            {isEmailWf ? "✉️" : "🖥️"}
                                          </span>
                                          <div className="field-shop-title-wrap">
                                            <span className="field-shop-name">{entityName}</span>
                                            {roleName && (
                                              <span className="field-shop-city">{roleName}</span>
                                            )}
                                            <span
                                              className={`co-resume-badge ${
                                                card.resume_sent_on_thread
                                                  ? "is-on-file"
                                                  : shouldAttachResumeForCard(card)
                                                  ? "is-attached"
                                                  : "is-none"
                                              }`}
                                              data-testid={`resume-badge-${card.id}`}
                                            >
                                              {card.resume_sent_on_thread
                                                ? "✅ Resume On File"
                                                : shouldAttachResumeForCard(card)
                                                ? "📎 Greg_Duggan_Core_Resume.pdf (Attached)"
                                                : "No Attachment"}
                                            </span>
                                          </div>
                                        </div>
                                        <div className="field-shop-head-right">
                                          {isExplicitSent ? (
                                            <span
                                              className="co-sent-pill"
                                              data-testid={`sent-pill-${card.id}`}
                                            >
                                              ✓ Sent{sentHHMM ? ` ${sentHHMM}` : ""}
                                            </span>
                                          ) : (
                                            <span
                                              className="co-wait-pill"
                                              data-testid={`wait-pill-${card.id}`}
                                            >
                                              WAIT
                                            </span>
                                          )}
                                          <span className="field-chevron" aria-hidden="true">
                                            {isDoneExpanded ? "▾" : "▸"}
                                          </span>
                                        </div>
                                      </button>

                                      {isDoneExpanded && (
                                        <div className="field-shop-body" data-testid={`done-body-${card.id}`}>
                                          {nextAction && (
                                            <div className="co-next-step" data-testid="done-next-action">
                                              <span className="co-next-label">Next:</span> {nextAction}
                                            </div>
                                          )}
                                          {card.story_summary && (
                                            <div className="co-story-summary" data-testid="done-story-summary">
                                              {cleanDisplayText(card.story_summary)}
                                            </div>
                                          )}
                                          {card.pilot_note && cleanDisplayText(card.pilot_note).trim() && (
                                            <div className="co-pilot-note" data-testid="done-pilot-note">
                                              <span className="co-pilot-note-label">Pilot Note:</span>
                                              {cleanDisplayText(card.pilot_note)}
                                            </div>
                                          )}
                                          {sentPreview && (
                                            <div className="item-box co-reply-preview" data-testid={`done-preview-${card.id}`}>
                                              <div className="muted" style={{ fontSize: 11, fontWeight: 700, marginBottom: 4 }}>
                                                Sent Message Preview
                                              </div>
                                              <div>{sentPreview}</div>
                                            </div>
                                          )}
                                          <div className="co-history-wrap">
                                            <button
                                              type="button"
                                              className="co-history-toggle"
                                              aria-expanded={isDoneHistoryOpen}
                                              data-testid={`history-toggle-${card.id}`}
                                              onClick={() =>
                                                setExpandedHistoryIds((prev) => ({
                                                  ...prev,
                                                  [card.id]: !prev[card.id],
                                                }))
                                              }
                                            >
                                              <span>History ({doneHistoryList.length})</span>
                                              <span aria-hidden="true">{isDoneHistoryOpen ? "▾" : "▸"}</span>
                                            </button>
                                            {isDoneHistoryOpen && (
                                              <div
                                                className="co-history-list"
                                                data-testid={`history-list-${card.id}`}
                                              >
                                                {doneHistoryList.length === 0 ? (
                                                  <div className="muted" style={{ fontSize: 12 }}>
                                                    No touchpoints logged yet.
                                                  </div>
                                                ) : (
                                                  doneHistoryList.map((entry, idx) => {
                                                    const normDir = normalizeHistoryDirection(entry.direction);
                                                    const counterparty = cleanDisplayText(entry.counterparty || entityName);
                                                    const subject = cleanDisplayText(entry.subject || "");
                                                    const detail = cleanDisplayText(entry.detail || entry.summary || "");
                                                    const atts = Array.isArray(entry.attachments) ? entry.attachments : [];
                                                    return (
                                                      <div
                                                        key={idx}
                                                        className="co-history-turn-card"
                                                        data-testid={`history-turn-${card.id}-${idx}`}
                                                      >
                                                        <div className="co-history-meta">
                                                          <span
                                                            className={`co-history-dir ${
                                                              normDir === "INBOUND" ? "is-in" : "is-out"
                                                            }`}
                                                          >
                                                            {normDir}
                                                          </span>
                                                          <span className="co-history-cp">{counterparty}</span>
                                                          <span className="co-history-ts">{entry.timestamp}</span>
                                                          {atts.length > 0 && (
                                                            <span
                                                              className="co-history-att-pill"
                                                              data-testid={`history-att-${card.id}-${idx}`}
                                                            >
                                                              📎 {atts.join(", ")}
                                                            </span>
                                                          )}
                                                        </div>
                                                        {subject && (
                                                          <div className="co-history-subject">{subject}</div>
                                                        )}
                                                        {detail && (
                                                          <div
                                                            className="co-history-detail"
                                                            data-testid={`history-detail-${card.id}-${idx}`}
                                                          >
                                                            {detail}
                                                          </div>
                                                        )}
                                                      </div>
                                                    );
                                                  })
                                                )}
                                              </div>
                                            )}
                                          </div>
                                        </div>
                                      )}
                                    </div>
                                  );
                                })))}
                              </div>
                            </>
                          );
                        })();
                      })()}
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {selectedFactory.slug === "web-fleet" && (() => {
                      const launchItems: LaunchDeskItem[] = state?.snapshot.launch_desk ?? [];
                      const openItems = launchItems.filter((item) => !isLaunchItemDone(item));
                      const doneItems = launchItems.filter((item) => isLaunchItemDone(item));
                      const openCount = countOpenLaunchItems(launchItems);

                      if (webFleetSubApp === "launch-desk") {
                        return (
                          <div className="launch-desk" data-testid="web-fleet-launch-desk">
                            <div className="field-ops-summary-line" data-testid="launch-desk-summary">
                              Social Launches · {openCount} open of {launchItems.length}
                            </div>

                            {openItems.length === 0 ? (
                              <div className="item-box muted" data-testid="launch-desk-empty">
                                All launch cards are complete. Check the DONE drawer below to review or reopen.
                              </div>
                            ) : (
                              <div className="launch-desk-list">
                                {openItems.map((item) => {
                                  const isCopied = launchCopiedId === item.id;
                                  const isPrefilling = launchPrefillId === item.id;
                                  const platformLabel = formatPlatformLabel(item.platform);
                                  return (
                                    <article
                                      key={item.id}
                                      className="launch-card"
                                      data-testid={`launch-card-${item.id}`}
                                    >
                                      <div className="launch-card-badges">
                                        <span className={`launch-platform-badge is-${String(item.platform).toLowerCase()}`}>
                                          {platformLabel}
                                        </span>
                                        <span className="launch-repo-badge">{item.repo}</span>
                                        <span className="launch-turn-badge">NEXT</span>
                                      </div>

                                      <h3 className="launch-card-title">{item.title}</h3>
                                      <a
                                        className="launch-target-url"
                                        href={item.url}
                                        target="_blank"
                                        rel="noreferrer"
                                      >
                                        {item.url}
                                      </a>

                                      <div className="launch-copy-box" aria-label={`Copy text for ${item.title}`}>
                                        {item.copy_text}
                                      </div>

                                      <div className="launch-card-actions">
                                        <button
                                          type="button"
                                          className={`primary-btn launch-action-btn ${isCopied ? "is-copied" : ""}`}
                                          data-testid={`launch-copy-${item.id}`}
                                          onClick={() => void handleCopyLaunchText(item)}
                                        >
                                          {isCopied ? "Copied ✓" : "Copy Text"}
                                        </button>
                                        <a
                                          className="pill-btn launch-action-btn launch-open-link"
                                          data-testid={`launch-open-${item.id}`}
                                          href={item.submit_url}
                                          target="_blank"
                                          rel="noreferrer"
                                        >
                                          Open Site ↗
                                        </a>
                                        <button
                                          type="button"
                                          className="pill-btn launch-action-btn"
                                          data-testid={`launch-prefill-${item.id}`}
                                          disabled={isPrefilling}
                                          onClick={() => void handleLaunchDeskPrefill(item)}
                                        >
                                          {isPrefilling ? "Queued…" : "Pre-Fill on Mac"}
                                        </button>
                                        <button
                                          type="button"
                                          className="ghost-btn launch-action-btn launch-done-btn"
                                          data-testid={`launch-done-${item.id}`}
                                          onClick={() => void handleLaunchDeskDone(item, true)}
                                        >
                                          Mark Done
                                        </button>
                                      </div>
                                    </article>
                                  );
                                })}
                              </div>
                            )}

                            <div className="launch-done-drawer" data-testid="launch-done-drawer">
                              <button
                                type="button"
                                className="launch-done-toggle"
                                aria-expanded={launchDoneOpen}
                                onClick={() => setLaunchDoneOpen((open) => !open)}
                              >
                                <span>DONE ({doneItems.length})</span>
                                <span aria-hidden="true">{launchDoneOpen ? "▾" : "▸"}</span>
                              </button>
                              {launchDoneOpen && (
                                <div className="launch-done-list">
                                  {doneItems.length === 0 ? (
                                    <div className="muted" style={{ fontSize: 12, padding: "8px 4px" }}>
                                      No completed launches yet.
                                    </div>
                                  ) : (
                                    doneItems.map((item) => (
                                      <div
                                        key={item.id}
                                        className="launch-done-row"
                                        data-testid={`launch-done-row-${item.id}`}
                                      >
                                        <div className="launch-done-meta">
                                          <span className={`launch-platform-badge is-${String(item.platform).toLowerCase()}`}>
                                            {formatPlatformLabel(item.platform)}
                                          </span>
                                          <span className="launch-done-title">{item.title}</span>
                                        </div>
                                        <button
                                          type="button"
                                          className="ghost-btn"
                                          style={{ fontSize: 11, padding: "4px 8px" }}
                                          onClick={() => void handleLaunchDeskDone(item, false)}
                                        >
                                          Reopen
                                        </button>
                                      </div>
                                    ))
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      }

                      return (
                        <div className="studio-subapp-section" data-testid="web-fleet-subapp-grid">
                          <div className="studio-subapp-grid">
                            <button
                              type="button"
                              className="iphone-tile studio-subapp-tile"
                              data-testid="web-fleet-tile-launch-desk"
                              onClick={() => setWebFleetSubApp("launch-desk")}
                            >
                              <div className="iphone-app-icon">
                                <span className="iphone-emoji" aria-hidden="true">🚀</span>
                                {openCount > 0 && (
                                  <span className="ios-badge" aria-label={`${openCount} open launches`}>
                                    {openCount}
                                  </span>
                                )}
                              </div>
                              <span className="iphone-tile-name">Launch Desk</span>
                              <span className="muted launch-tile-sub" data-testid="launch-tile-count">
                                {openCount} open of {launchItems.length}
                              </span>
                            </button>
                          </div>

                          <div className="studio-bridge-row">
                            <span
                              className={`freshness-pill ${freshness.stale ? "is-stale" : ""}`}
                              data-testid="web-fleet-mac-bridge"
                            >
                              Mac bridge: {freshness.label}
                            </span>
                          </div>
                        </div>
                      );
                    })()}

                    {selectedFactory.slug === "studio" && (() => {
                      const studioTargets = [...(state?.snapshot.studio_field_ops ?? [])].sort(
                        (a, b) => Number(a.priority ?? 999) - Number(b.priority ?? 999)
                      );
                      const openFieldCount = countOpenFieldOpsTargets(studioTargets);
                      const filteredTargets =
                        fieldOpsFilter === "all"
                          ? studioTargets
                          : studioTargets.filter(
                              (t) => normalizeFieldOpsStatus(t.status) === fieldOpsFilter
                            );

                      if (studioSubApp === "field-ops") {
                        return (
                          <div className="studio-field-ops" data-testid="studio-field-ops">
                            <div className="field-ops-summary-line" data-testid="field-ops-summary">
                              North Idaho &amp; Spokane · {openFieldCount} open of {studioTargets.length}
                            </div>
                            <div className="field-ops-filter-bar" role="tablist" aria-label="Filter Field Ops">
                              <button
                                type="button"
                                role="tab"
                                aria-selected={fieldOpsFilter === "all"}
                                className={`pill-btn field-filter-pill ${fieldOpsFilter === "all" ? "selected" : ""}`}
                                onClick={() => setFieldOpsFilter("all")}
                              >
                                All {studioTargets.length}
                              </button>
                              {FIELD_OPS_STATUS_OPTIONS.map((opt) => {
                                const count = studioTargets.filter(
                                  (t) => normalizeFieldOpsStatus(t.status) === opt.value
                                ).length;
                                return (
                                  <button
                                    key={opt.value}
                                    type="button"
                                    role="tab"
                                    aria-selected={fieldOpsFilter === opt.value}
                                    className={`pill-btn field-filter-pill ${fieldOpsFilter === opt.value ? "selected" : ""}`}
                                    onClick={() => setFieldOpsFilter(opt.value)}
                                  >
                                    {opt.label} {count}
                                  </button>
                                );
                              })}
                            </div>

                            {filteredTargets.length === 0 ? (
                              <div className="item-box muted">
                                No shops match this filter.
                              </div>
                            ) : (
                              <div className="field-ops-list">
                                {filteredTargets.map((target) => {
                                  const isExpanded = expandedShopSlug === target.slug;
                                  const canonicalStatus = normalizeFieldOpsStatus(target.status);
                                  const draftNote = fieldNoteDrafts[target.slug] ?? "";
                                  const telHref = extractTelHref(target.phone);
                                  const mapsUrl = buildAppleMapsUrl(target.address);
                                  const notesList = (target.notes ?? []).filter(
                                    (n) => String(n.note ?? "").trim().length > 0
                                  );
                                  const isSaving = busyId === `field-note:${target.slug}`;
                                  const canSave = validateFieldNoteSubmission({
                                    note: draftNote,
                                    currentStatus: canonicalStatus,
                                    nextStatus: canonicalStatus,
                                  }).ok;

                                  return (
                                    <div
                                      key={target.slug}
                                      className={`item-box field-shop-card ${isExpanded ? "is-expanded" : ""}`}
                                      data-testid={`field-shop-${target.slug}`}
                                    >
                                      <button
                                        type="button"
                                        className="field-shop-header-btn"
                                        aria-expanded={isExpanded}
                                        onClick={(e) => {
                                          const cardEl = e.currentTarget.closest<HTMLElement>(".field-shop-card");
                                          setExpandedShopSlug(isExpanded ? null : target.slug);
                                          scrollCardToTop(cardEl);
                                        }}
                                      >
                                        <div className="field-shop-head-left">
                                          <span className="field-priority-pill">
                                            {target.priority}
                                          </span>
                                          <div className="field-shop-title-wrap">
                                            <span className="field-shop-name">{target.shop_name}</span>
                                            <span className="field-shop-city">{target.city}</span>
                                          </div>
                                        </div>
                                        <div className="field-shop-head-right">
                                          <span className="field-chevron" aria-hidden="true">
                                            {isExpanded ? "▾" : "▸"}
                                          </span>
                                        </div>
                                      </button>

                                      {isExpanded && (
                                        <div className="field-shop-body">
                                          <div className="field-pitch-box">
                                            {target.pitch_hook}
                                          </div>

                                          <div className="field-details-grid">
                                            <div><strong>Address:</strong> {target.address}</div>
                                            {target.hours_note && (
                                              <div><strong>Hours:</strong> {target.hours_note}</div>
                                            )}
                                            {target.category && (
                                              <div><strong>Category:</strong> {target.category}</div>
                                            )}
                                            {target.buyer_contact && (
                                              <div><strong>Buyer:</strong> {target.buyer_contact}</div>
                                            )}
                                          </div>

                                          <div className="field-quick-links">
                                            <a
                                              href={mapsUrl}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="pill-btn field-action-link"
                                            >
                                              📍 Maps
                                            </a>
                                            {telHref && (
                                              <a
                                                href={telHref}
                                                className="pill-btn field-action-link"
                                              >
                                                📞 Call
                                              </a>
                                            )}
                                          </div>

                                          {notesList.length > 0 && (
                                            <div className="field-notes-thread" data-testid="field-notes-thread">
                                              {notesList.map((n) => (
                                                <div key={n.id} className="field-note-line">
                                                  <div className="field-note-time">
                                                    {formatFieldNoteTimestamp(n.created_at)}
                                                  </div>
                                                  <div className="field-note-text">{n.note}</div>
                                                </div>
                                              ))}
                                            </div>
                                          )}

                                          <div className="field-note-composer">
                                            <textarea
                                              className="field-note-textarea"
                                              rows={2}
                                              placeholder="Add visit note (tap mic on keyboard to dictate)..."
                                              value={draftNote}
                                              onChange={(e) => {
                                                const val = e.target.value;
                                                setFieldNoteDrafts((prev) => ({
                                                  ...prev,
                                                  [target.slug]: val,
                                                }));
                                                e.target.style.height = "auto";
                                                e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
                                              }}
                                            />
                                            <button
                                              type="button"
                                              className="primary-btn field-save-btn"
                                              aria-busy={isSaving ? "true" : undefined}
                                              disabled={isSaving || !canSave}
                                              onClick={() => void handleSaveFieldNote(target)}
                                            >
                                              {isSaving ? "Saving…" : "Save"}
                                            </button>
                                          </div>
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      }

                      return (
                        <div className="studio-subapp-section" data-testid="studio-subapp-grid">
                          <div className="studio-subapp-grid">
                            <button
                              type="button"
                              className="iphone-tile studio-subapp-tile"
                              data-testid="studio-tile-field-ops"
                              onClick={() => setStudioSubApp("field-ops")}
                            >
                              <div className="iphone-app-icon">
                                <span className="iphone-emoji" aria-hidden="true">📍</span>
                                {openFieldCount > 0 && (
                                  <span className="ios-badge" aria-label={`${openFieldCount} open targets`}>
                                    {openFieldCount}
                                  </span>
                                )}
                              </div>
                              <span className="iphone-tile-name">Field Ops</span>
                            </button>
                          </div>

                          <div className="studio-bridge-row">
                            <span
                              className={`freshness-pill ${freshness.stale ? "is-stale" : ""}`}
                              data-testid="studio-mac-bridge"
                            >
                              Mac bridge: {freshness.label}
                            </span>
                          </div>
                        </div>
                      );
                    })()}

                    {selectedFactory.slug === "auto-sales" && (() => {
                      const vehicles: AutoSalesVehicle[] = state?.snapshot.auto_sales ?? [];
                      const activeVehicle = autoSalesVehicleSlug
                        ? vehicles.find((v) => v.slug === autoSalesVehicleSlug) ?? null
                        : null;

                      if (activeVehicle) {
                        const liveChannels = activeVehicle.channels.filter((c) => c.status === "LIVE");
                        return (
                          <div className="auto-sales-detail" data-testid="auto-sales-detail">
                            {/* Top Summary Strip */}
                            <div className="auto-summary-card" data-testid="auto-sales-summary-strip">
                              <div className="auto-summary-top">
                                <div className="auto-summary-price-wrap">
                                  <span className="auto-summary-price">{activeVehicle.price}</span>
                                  <span className="auto-status-pill is-live">{activeVehicle.status}</span>
                                </div>
                                <span className="muted" style={{ fontSize: 12 }}>
                                  {liveChannels.length} live channels
                                </span>
                              </div>
                              {activeVehicle.subtitle && (
                                <div className="auto-summary-subtitle">{activeVehicle.subtitle}</div>
                              )}
                              <div className="auto-summary-meta">
                                <span>📍 {activeVehicle.location}</span>
                                <span>⏱ {activeVehicle.odometer}</span>
                                <span>📄 {activeVehicle.title}</span>
                              </div>
                              {activeVehicle.highlights.length > 0 && (
                                <div className="auto-highlight-row">
                                  {activeVehicle.highlights.map((h) => (
                                    <span key={h} className="auto-highlight-chip">
                                      {h}
                                    </span>
                                  ))}
                                </div>
                              )}
                              <div className="auto-summary-actions">
                                <a
                                  href={activeVehicle.showroom_url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="pill-btn auto-action-primary"
                                  data-testid="auto-sales-open-showroom"
                                >
                                  Open Showroom ↗
                                </a>
                                <button
                                  type="button"
                                  className="pill-btn auto-action-secondary"
                                  data-testid="auto-sales-copy-showroom"
                                  onClick={() =>
                                    handleCopyText(
                                      activeVehicle.showroom_url,
                                      "Showroom link",
                                      "auto-showroom-link"
                                    )
                                  }
                                >
                                  {copiedCardId === "auto-showroom-link" ? "✓ Copied Link" : "Copy Link"}
                                </button>
                              </div>
                            </div>

                            {/* Channel Scorecards */}
                            <div className="auto-section-block">
                              <div className="section-label" style={{ margin: 0 }}>
                                Live Channel Scorecards
                              </div>
                              <div className="auto-channel-grid" data-testid="auto-sales-channels">
                                {activeVehicle.channels.map((ch) => (
                                  <div key={ch.id} className="item-box auto-channel-card" data-testid={`auto-channel-${ch.id}`}>
                                    <div className="auto-channel-head">
                                      <strong className="auto-channel-name">{ch.name}</strong>
                                      <span className="auto-status-pill is-live">{ch.status}</span>
                                    </div>
                                    <div className="auto-channel-metrics">
                                      <span className="auto-channel-metric-main">{ch.metric_primary}</span>
                                      {ch.metric_secondary && (
                                        <span className="muted" style={{ fontSize: 12 }}>
                                          · {ch.metric_secondary}
                                        </span>
                                      )}
                                    </div>
                                    <div className="auto-channel-submeta">
                                      {ch.ad_id && <span>{ch.ad_id}</span>}
                                      <span>{ch.price}</span>
                                      {ch.handle && <span>@{ch.handle}</span>}
                                    </div>
                                    {ch.note && <div className="auto-channel-note">{ch.note}</div>}
                                    {(ch.url || ch.email) && (
                                      <div className="auto-channel-actions">
                                        {ch.url && (
                                          <a
                                            href={ch.url}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="pill-btn auto-mini-btn"
                                          >
                                            Open ↗
                                          </a>
                                        )}
                                        {ch.url && (
                                          <button
                                            type="button"
                                            className="pill-btn auto-mini-btn"
                                            onClick={() =>
                                              handleCopyText(
                                                ch.url!,
                                                `${ch.name} link`,
                                                `auto-ch-${ch.id}`
                                              )
                                            }
                                          >
                                            {copiedCardId === `auto-ch-${ch.id}` ? "✓ Copied" : "Copy"}
                                          </button>
                                        )}
                                        {ch.email && (
                                          <a
                                            href={`mailto:${ch.email}`}
                                            className="pill-btn auto-mini-btn"
                                          >
                                            Email ↗
                                          </a>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </div>

                            {/* 1-Tap Buyer Reply Snippets */}
                            <div className="auto-section-block">
                              <div className="section-label" style={{ margin: 0 }}>
                                1-Tap Buyer Reply Snippets
                              </div>
                              <div className="auto-snippet-list" data-testid="auto-sales-snippets">
                                {activeVehicle.snippets.map((snip) => {
                                  const copyKey = `auto-snip-${snip.id}`;
                                  const isOpen = Boolean(openAutoSnippetIds[snip.id]);
                                  const caption =
                                    snip.id === "messenger-dm"
                                      ? "Paste into Facebook Messenger"
                                      : snip.id === "shipping-receipts"
                                        ? "Out-of-state / carrier reply"
                                        : snip.hint;
                                  return (
                                    <div key={snip.id} className="auto-snippet-accordion" data-testid={`auto-snippet-${snip.id}`}>
                                      <button
                                        type="button"
                                        className="auto-specs-toggle auto-snippet-toggle"
                                        aria-expanded={isOpen}
                                        data-testid={`auto-snippet-toggle-${snip.id}`}
                                        onClick={() =>
                                          setOpenAutoSnippetIds((prev) => ({
                                            ...prev,
                                            [snip.id]: !prev[snip.id],
                                          }))
                                        }
                                      >
                                        <span className="section-label" style={{ margin: 0 }}>
                                          {snip.label}
                                        </span>
                                        <span className="muted" style={{ fontSize: 12 }}>
                                          {isOpen ? "Hide ▴" : "Show ▾"}
                                        </span>
                                      </button>
                                      {isOpen && (
                                        <div className="item-box auto-specs-card auto-snippet-card">
                                          {caption && (
                                            <div className="muted" style={{ fontSize: 12 }}>
                                              {caption}
                                            </div>
                                          )}
                                          <div className="auto-snippet-preview" data-testid={`auto-snippet-text-${snip.id}`}>
                                            {snip.text}
                                          </div>
                                          <div className="auto-snippet-actions">
                                            <button
                                              type="button"
                                              className="auto-snippet-copy-pill"
                                              data-testid={`auto-sales-copy-${snip.id}`}
                                              onClick={() =>
                                                handleCopyText(snip.text, snip.label, copyKey)
                                              }
                                            >
                                              {copiedCardId === copyKey ? "✓ Copied" : "Copy"}
                                            </button>
                                          </div>
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            </div>

                            {/* Spec & Receipt Sheet */}
                            <div className="auto-section-block">
                              <button
                                type="button"
                                className="auto-specs-toggle"
                                aria-expanded={autoSalesSpecsOpen}
                                onClick={() => setAutoSalesSpecsOpen((prev) => !prev)}
                              >
                                <span className="section-label" style={{ margin: 0 }}>
                                  Spec &amp; Receipt Sheet
                                </span>
                                <span className="muted" style={{ fontSize: 12 }}>
                                  {autoSalesSpecsOpen ? "Hide ▴" : "Show ▾"}
                                </span>
                              </button>
                              {autoSalesSpecsOpen && (
                                <div className="item-box auto-specs-card" data-testid="auto-sales-specs">
                                  <div className="auto-spec-rows">
                                    {activeVehicle.specs.map((row) => (
                                      <div key={row.label} className="auto-spec-row">
                                        <span className="auto-spec-label">{row.label}</span>
                                        <span className="auto-spec-value">{row.value}</span>
                                      </div>
                                    ))}
                                  </div>
                                  {activeVehicle.disclosures.length > 0 && (
                                    <div className="auto-disclosures">
                                      <div className="auto-spec-label" style={{ marginBottom: 4 }}>
                                        Honest Disclosures
                                      </div>
                                      <ul className="auto-disclosure-list">
                                        {activeVehicle.disclosures.map((d, idx) => (
                                          <li key={idx}>{d}</li>
                                        ))}
                                      </ul>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      }

                      return (
                        <div className="studio-subapp-section" data-testid="auto-sales-grid">
                          {vehicles.length === 0 ? (
                            <div className="item-box muted">
                              No vehicles synced yet. Run <code>pocket_sync.py</code> to load active listings.
                            </div>
                          ) : (
                            <div className="auto-vehicle-list">
                              {vehicles.map((v) => {
                                const marketplaceCount = v.channels.filter(
                                  (c) => c.status === "LIVE" && c.id !== "showroom"
                                ).length;
                                return (
                                  <button
                                    key={v.slug}
                                    type="button"
                                    className="auto-vehicle-hero-tile"
                                    data-testid={`auto-sales-tile-${v.slug}`}
                                    onClick={() => setAutoSalesVehicleSlug(v.slug)}
                                  >
                                    <div className="auto-hero-icon" aria-hidden="true">
                                      {v.emoji || "🚗"}
                                    </div>
                                    <div className="auto-hero-body">
                                      <div className="auto-hero-title-row">
                                        <span className="auto-hero-title">{v.headline}</span>
                                        <span className="auto-hero-price">{v.price}</span>
                                      </div>
                                      <div className="auto-hero-meta-row">
                                        <span className="auto-status-pill is-live">
                                          {marketplaceCount} Live Channels
                                        </span>
                                        <span className="muted" style={{ fontSize: 12 }}>
                                          {v.location}
                                        </span>
                                      </div>
                                    </div>
                                    <span className="auto-hero-chevron" aria-hidden="true">
                                      ›
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          )}

                          <div className="studio-bridge-row">
                            <span
                              className={`freshness-pill ${freshness.stale ? "is-stale" : ""}`}
                              data-testid="auto-sales-mac-bridge"
                            >
                              Mac bridge: {freshness.label}
                            </span>
                          </div>
                        </div>
                      );
                    })()}

                    {pendingQueue.length > 0 && selectedFactory.slug !== "studio" && selectedFactory.slug !== "auto-sales" && selectedFactory.slug !== "web-fleet" && (
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        <div className="section-label" style={{ margin: 0 }}>
                          Approval &amp; Action Pill Queue ({pendingQueue.length} pending)
                        </div>
                        {pendingQueue.map((item) => {
                          const choices = resolveQueueChoices(item);
                          const isMapsLink = isGoogleMapsUrl(item.apply_url);
                          const showNonMapsMeta = Boolean(
                            item.attachment || (item.apply_url && !isMapsLink)
                          );
                          return (
                            <div key={item.id} className="item-box queue-card">
                              <div className="queue-card-head">
                                <strong style={{ fontSize: 14 }}>{item.target}</strong>
                                <span className="queue-channel-pill">{item.channel}</span>
                              </div>
                              {item.clipboard_text && (
                                <div className="queue-inline-text">{item.clipboard_text}</div>
                              )}
                              {showNonMapsMeta && (
                                <div className="muted queue-meta">
                                  {item.attachment ? `📎 ${item.attachment}` : item.apply_url}
                                </div>
                              )}
                              {(isMapsLink || item.clipboard_text) && (
                                <div className="pill-row queue-quick-actions">
                                  {isMapsLink && item.apply_url && (
                                    <a
                                      href={item.apply_url}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="pill-btn queue-link-btn"
                                    >
                                      Open in Maps
                                    </a>
                                  )}
                                  {item.clipboard_text && (
                                    <button
                                      type="button"
                                      className="pill-btn"
                                      onClick={() =>
                                        void handleCopyText(item.clipboard_text!, item.target)
                                      }
                                    >
                                      Copy
                                    </button>
                                  )}
                                </div>
                              )}
                              <div className="pill-row">
                                {choices.map((choice) => (
                                  <button
                                    key={choice}
                                    type="button"
                                    disabled={busyId === item.id}
                                    className={`pill-btn ${
                                      choice === "Send Draft" || choice === "Copy + Open"
                                        ? "pill-primary"
                                        : ""
                                    }`}
                                    onClick={() =>
                                      void handleQueueAction(selectedFactory.slug, item, choice)
                                    }
                                  >
                                    {choice}
                                  </button>
                                ))}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {selectedFactory.slug !== "contract-ops" &&
                      selectedFactory.slug !== "studio" &&
                      selectedFactory.slug !== "auto-sales" &&
                      selectedFactory.slug !== "web-fleet" && (() => {
                      const isDismissed = (id: string) => {
                        const c = (tombstonedIds[id] || decisions[id]?.choice || "").toLowerCase();
                        return c === "done" || c === "snooze 3d" || c === "skip";
                      };
                      const realBlockers = selectedFactory.blockers.filter(
                        (b) =>
                          b.kind !== "next_up" &&
                          b.kind !== "active_lease" &&
                          b.kind !== "dirty_worktree" &&
                          b.lane !== "in_flight" &&
                          !isDismissed(b.id)
                      );
                      return (
                        <>
                          {realBlockers.length > 0 && (
                            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                              <div className="section-label" style={{ margin: 0 }}>
                                One-Tap Decisions ({remainingBlockers(selectedFactory)} open)
                              </div>
                              {realBlockers.map((b) => {
                                const chosen = decisions[b.id]?.choice;
                                return (
                                  <div key={b.id} className="item-box">
                                    <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                                      <strong style={{ fontSize: 14 }}>{cleanDisplayText(b.title)}</strong>
                                      {chosen && <span className="ok-tag">✓ {chosen}</span>}
                                    </div>
                                    <div className="muted">{cleanDisplayText(b.detail)}</div>
                                    {b.options.length > 0 && (
                                      <div className="pill-row">
                                        {b.options.map((opt) => (
                                          <button
                                            key={opt}
                                            type="button"
                                            disabled={busyId === b.id}
                                            className={`pill-btn ${chosen === opt ? "selected" : ""}`}
                                            onClick={() =>
                                              void handleDecision(b.id, selectedFactory.slug, b.title, opt)
                                            }
                                          >
                                            {opt}
                                          </button>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </>
                      );
                    })()}

                    {selectedFactory.slug !== "contract-ops" && selectedFactory.slug !== "studio" && selectedFactory.slug !== "auto-sales" && selectedFactory.slug !== "app-foundry" && selectedFactory.slug !== "web-fleet" && (
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        <div className="section-label" style={{ margin: 0 }}>
                          Factory News Feed ({selectedFactory.news.length} stories · tap to drill down)
                        </div>
                        {selectedFactory.news.length === 0 ? (
                          <div className="muted">No recent stories logged yet.</div>
                        ) : (
                          selectedFactory.news.map((story) => {
                            const open = expandedNewsId === story.id;
                            return (
                              <div key={story.id} className="news-row">
                                <button
                                  type="button"
                                  className="news-btn"
                                  onClick={() => setExpandedNewsId(open ? null : story.id)}
                                >
                                  <div className="news-meta">
                                    <span>{story.date || "Recent"}</span>
                                    <span>·</span>
                                    <span>{story.kind === "milestone" ? "Milestone" : "Update"}</span>
                                  </div>
                                  <div style={{ fontWeight: 600, fontSize: 14 }}>{cleanDisplayText(story.headline)}</div>
                                </button>
                                {open && <div className="news-detail">{cleanDisplayText(story.detail)}</div>}
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                    {selectedFactory.slug === "home" &&
                      (state?.snapshot.bulletin ?? []).filter((item) => {
                        const c = (tombstonedIds[item.id] || decisions[item.id]?.choice || "").toLowerCase();
                        return c !== "done" && c !== "snooze 3d" && c !== "skip";
                      }).length > 0 && (
                        <div
                          style={{ display: "flex", flexDirection: "column", gap: 8 }}
                          data-testid="relocated-inbox-bulletin"
                        >
                          <div className="section-label" style={{ margin: 0 }}>
                            Inbox Bulletin Highlights ({state.snapshot.bulletin.length})
                          </div>
                          {state.snapshot.bulletin
                            .filter((item) => {
                              const c = (tombstonedIds[item.id] || decisions[item.id]?.choice || "").toLowerCase();
                              return c !== "done" && c !== "snooze 3d" && c !== "skip";
                            })
                            .map((item) => {
                            const chosen = decisions[item.id]?.choice;
                            return (
                              <div key={item.id} className="item-box">
                                <div
                                  style={{
                                    display: "flex",
                                    justifyContent: "space-between",
                                    gap: 8,
                                  }}
                                >
                                  <strong style={{ fontSize: 14 }}>{cleanDisplayText(item.title)}</strong>
                                  {chosen && <span className="ok-tag">✓ {chosen}</span>}
                                </div>
                                <div className="muted">{cleanDisplayText(item.detail)}</div>
                                <div className="pill-row">
                                  {item.options.map((opt) => (
                                    <button
                                      key={opt}
                                      type="button"
                                      disabled={busyId === item.id}
                                      className={`pill-btn ${chosen === opt ? "selected" : ""}`}
                                      onClick={() =>
                                        void handleDecision(
                                          item.id,
                                          item.category,
                                          item.title,
                                          opt
                                        )
                                      }
                                    >
                                      {opt}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                  </section>
                  );
                })()}
              </>
            )}
          </>
        )}

        {tab === "radar" && (
          <>
            <section className="card">
              <h2 className="section-label" style={{ margin: 0 }}>
                Text Radar (Async 24/7)
              </h2>
              <div style={{ display: "flex", flexDirection: "column", gap: 8, minHeight: 140 }}>
                {(state?.messages ?? []).length === 0 ? (
                  <div className="muted">
                    Send Radar an idea, reminder, or loose end — it queues straight into your Home Vault.
                  </div>
                ) : (
                  (state?.messages ?? []).map((m) => (
                    <div
                      key={m.id}
                      className={`chat-bubble ${m.sender === "ME" ? "chat-me" : "chat-radar"}`}
                    >
                      {m.body}
                    </div>
                  ))
                )}
              </div>
              <form onSubmit={handleSendChat} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <textarea
                  className="input-field"
                  rows={2}
                  placeholder="Tell Radar anything (voice dictation welcome)…"
                  value={chatText}
                  onChange={(e) => setChatText(e.target.value)}
                />
                <button type="submit" className="primary-btn" disabled={busyId === "chat"}>
                  Send to Radar
                </button>
              </form>
            </section>

            <section className="card">
              <h2 className="section-label" style={{ margin: 0 }}>
                Alarms &amp; Timers
              </h2>
              <form onSubmit={handleAddReminder} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <input
                  className="input-field"
                  placeholder="e.g. Check roast in oven / Call dentist"
                  value={remText}
                  onChange={(e) => setRemText(e.target.value)}
                />
                <div style={{ display: "flex", gap: 8 }}>
                  <input
                    className="input-field"
                    style={{ flex: 1 }}
                    placeholder="When?"
                    value={remDue}
                    onChange={(e) => setRemDue(e.target.value)}
                  />
                  <button type="submit" className="primary-btn" disabled={busyId === "reminder-add"}>
                    Add
                  </button>
                </div>
              </form>
              {(state?.reminders ?? [])
                .filter((r) => r.status === "open")
                .map((r) => (
                  <div key={r.id} className="item-box" style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                    <div>
                      <div style={{ fontWeight: 600 }}>{r.text}</div>
                      <div className="muted">{r.due_at}</div>
                    </div>
                    <button
                      type="button"
                      className="pill-btn"
                      disabled={busyId === `reminder:${r.id}`}
                      onClick={() => void handleCompleteReminder(r.id)}
                    >
                      Done
                    </button>
                  </div>
                ))}
            </section>
          </>
        )}

        {tab === "done" && (
          <>
            <section className="card">
              <h2 className="section-label" style={{ margin: 0 }}>
                Upcoming Calendar &amp; Deadlines
              </h2>
              {(state?.snapshot.calendar ?? []).length === 0 ? (
                <div className="muted">No upcoming dates synced yet.</div>
              ) : (
                (state?.snapshot.calendar ?? []).map((ev) => (
                  <div key={ev.id} className="item-box">
                    <div style={{ fontWeight: 700 }}>{ev.title}</div>
                    <div className="muted">
                      {ev.date} · {ev.source}
                    </div>
                  </div>
                ))
              )}
            </section>

            <section className="card">
              <h2 className="section-label" style={{ margin: 0 }}>
                Completed Tasks Ledger ({(state?.completed ?? []).length + (
                  (state?.snapshot.factories.find((f) => f.slug === "contract-ops")?.paste_cards ?? []).filter((c) => {
                    if (tombstonedIds[c.id]) return false;
                    const st = String(c.status || "").trim().toUpperCase();
                    if (st === "CLOSED" || st === "PASSED") return false;
                    const ev = state?.deal_reply_events?.[c.id];
                    return Boolean(c.is_done || c.sent_at || st === "SENT_ACKED" || ev?.status === "sent");
                  }).length
                )} wins)
              </h2>
              <form onSubmit={handleLogWin} style={{ display: "flex", gap: 8 }}>
                <input
                  className="input-field"
                  style={{ flex: 1 }}
                  placeholder="Check off a completed win…"
                  value={doneText}
                  onChange={(e) => setDoneText(e.target.value)}
                />
                <button type="submit" className="primary-btn" disabled={busyId === "win-add"}>
                  Log
                </button>
              </form>
              {(state?.snapshot.factories.find((f) => f.slug === "contract-ops")?.paste_cards ?? [])
                .filter((c) => {
                  if (tombstonedIds[c.id]) return false;
                  const st = String(c.status || "").trim().toUpperCase();
                  if (st === "CLOSED" || st === "PASSED") return false;
                  const ev = state?.deal_reply_events?.[c.id];
                  return Boolean(c.is_done || c.sent_at || st === "SENT_ACKED" || ev?.status === "sent");
                })
                .map((c) => {
                  const outboxEv = state?.deal_reply_events?.[c.id];
                  const sentAtIso = c.sent_at || (outboxEv?.status === "sent" ? outboxEv.sent_at : undefined);
                  const sentHHMM = formatSentTimeHHMM(sentAtIso);
                  return (
                    <div key={`co-done-${c.id}`} className="item-box" data-testid={`global-done-deal-${c.id}`}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                        <strong>✓ {cleanDisplayText(c.company || c.title)}</strong>
                        <span className="muted ledger-date">
                          {sentHHMM ? `Sent ${sentHHMM}` : "Sent"}
                        </span>
                      </div>
                      <div className="muted">
                        Contract Ops · {cleanDisplayText(c.role || c.title)}
                      </div>
                    </div>
                  );
                })}
              {(state?.completed ?? []).map((c) => (
                <div key={c.id} className="item-box">
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <strong>✓ {cleanDisplayText(c.title)}</strong>
                    <span className="muted ledger-date">{c.date}</span>
                  </div>
                  <div className="muted">
                    {c.area} · {c.done_by}
                    {c.notes ? ` — ${cleanDisplayText(c.notes)}` : ""}
                  </div>
                </div>
              ))}
            </section>
          </>
        )}
      </main>

      {statusBanner && (
        <div className="floating-toast" role="status" aria-live="polite" data-testid="status-banner">
          {statusBanner}
        </div>
      )}

      <nav className="bottom-nav">
        <button
          type="button"
          className={`nav-btn nav-btn-home ${tab === "board" ? "active" : ""}`}
          data-testid="nav-home"
          onClick={() => {
            setTab("board");
            setFocusedSlug(null);
          }}
        >
          Home
        </button>
        <button
          type="button"
          className={`nav-btn ${tab === "radar" ? "active" : ""}`}
          onClick={() => setTab("radar")}
        >
          Radar ({(state?.reminders ?? []).filter((r) => r.status === "open").length})
        </button>
        <button
          type="button"
          className={`nav-btn ${tab === "done" ? "active" : ""}`}
          data-testid="nav-done"
          onClick={() => setTab("done")}
        >
          Done ({(state?.completed ?? []).length + (
            (state?.snapshot.factories.find((f) => f.slug === "contract-ops")?.paste_cards ?? []).filter((c) => {
              if (tombstonedIds[c.id]) return false;
              const st = String(c.status || "").trim().toUpperCase();
              if (st === "CLOSED" || st === "PASSED") return false;
              const ev = state?.deal_reply_events?.[c.id];
              return Boolean(c.is_done || c.sent_at || st === "SENT_ACKED" || ev?.status === "sent");
            }).length
          )})
        </button>
      </nav>
    </div>
  );
}
