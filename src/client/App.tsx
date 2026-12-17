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
  computeContractOpsStatusStrip,
  formatHistoryChannelLabel,
  getFunnelStageCount,
  getQuarantinedCount,
  isLowOrStaleCard,
  normalizeHistoryDirection,
  partitionContractOpsCards,
  resolveCardWorkflowType,
  resolveDealBadgeTone,
  sortPocketRadarDeck,
} from "../shared/contractOpsFunnel";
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
  FactoryTile,
  OutboxQueueItem,
  PasteCard,
  PocketRadarState,
  RemoteTrigger,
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
  const [contractOpsTab, setContractOpsTab] = useState<"deals" | "portals">("deals");
  const [coDrawerOpen, setCoDrawerOpen] = useState(false);
  const [expandedDealCardId, setExpandedDealCardId] = useState<string | null | undefined>(undefined);
  const [expandedDoneCardId, setExpandedDoneCardId] = useState<string | null>(null);
  const [expandedReplyIds, setExpandedReplyIds] = useState<Record<string, boolean>>({});
  const [expandedHistoryIds, setExpandedHistoryIds] = useState<Record<string, boolean>>({});
  const [expandedHistoryEntryKeys, setExpandedHistoryEntryKeys] = useState<Record<string, boolean>>({});
  const [editedReplies, setEditedReplies] = useState<Record<string, string>>({});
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

  const handleDismissCard = async (
    card: PasteCard,
    choice: "Mark Replied" | "Follow Up 3d" | "Pass" | "Done" | "Snooze 3d" | "Mark Sent / Done"
  ) => {
    setTombstonedIds((prev) => {
      const next = { ...prev, [card.id]: choice };
      saveTombstones(next);
      return next;
    });
    const banner =
      choice === "Follow Up 3d" || choice === "Snooze 3d"
        ? "Hidden for 3 days — will resurface if no reply"
        : choice === "Pass"
          ? "Lead closed (Pass)"
          : choice === "Mark Replied"
            ? "Marked Replied — archived"
            : "Marked Done";
    setStatusBanner(banner);
    window.setTimeout(() => setStatusBanner(""), 2800);
    await handleQueueAction(
      "contract-ops",
      {
        id: card.id,
        factory: "contract-ops",
        target: card.title || card.company,
        channel: card.channel || "deal_reply",
        apply_url: card.portal_url || card.url,
        clipboard_text: editedReplies[card.id] ?? card.guided_reply ?? card.paste_pitch,
        status: card.status,
      },
      choice
    );
  };

  const handleSendDealReply = async (card: PasteCard) => {
    const editedBody = (editedReplies[card.id] ?? card.guided_reply ?? card.paste_pitch ?? "").trim();
    const imapRef = (card.imap_ref || "").trim();
    if (!editedBody || !imapRef) {
      setStatusBanner("Missing reply text or email reference.");
      window.setTimeout(() => setStatusBanner(""), 2400);
      return;
    }
    const priorActionId = state?.deal_reply_events?.[card.id]?.action_id;
    if (priorActionId) {
      setDismissedErrorActionIds((prev) => ({ ...prev, [priorActionId]: true }));
    }
    setState((prev) => {
      if (!prev?.deal_reply_events?.[card.id] || prev.deal_reply_events[card.id]?.status !== "failed") {
        return prev;
      }
      const nextEvents = { ...prev.deal_reply_events };
      delete nextEvents[card.id];
      return { ...prev, deal_reply_events: nextEvents };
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

  const handleTrigger = async (command: TriggerCommand, factory?: string) => {
    const key = factory ? `trigger:${command}:${factory}` : `trigger:${command}`;
    setBusyId(key);
    try {
      const res = await fetch("/api/triggers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ command, ...(factory ? { factory } : {}) }),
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
                    {selectedFactory.slug === "studio" ? (
                      <div className="studio-compact-topbar" data-testid="studio-topbar">
                        {studioSubApp === "field-ops" ? (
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
                        ) : (
                          <>
                            <button
                              type="button"
                              className="compact-back-btn"
                              aria-label="Back to Home"
                              onClick={() => setFocusedSlug(null)}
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
                        <div className="detail-nav-row">
                          <span className="muted" style={{ fontSize: 12 }}>
                            {selectedFactory.slug === "contract-ops" ? "Live Pipeline" : selectedFactory.domain}
                          </span>
                          <div className="detail-nav-actions">
                            {selectedFactory.slug !== "contract-ops" && (
                              <span className="muted">{selectedFactory.domain}</span>
                            )}
                            {selectedFactory.slug !== "contract-ops" && (() => {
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

                    {(selectedFactory.slug === "app-foundry" ||
                      selectedFactory.slug === "core" ||
                      selectedFactory.slug === "home") && (
                      <div className="detail-recon-actions" data-testid="factory-relocated-actions">
                        {(selectedFactory.slug === "app-foundry" ||
                          selectedFactory.slug === "core") && (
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

                    {selectedFactory.slug === "app-foundry" && state?.snapshot.last_run && (
                      <div className="item-box last-run-card" data-testid="last-agent-run">
                        <div className="last-run-head">
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <span className="section-label" style={{ margin: 0 }}>
                              Last Agent Run
                            </span>
                            <span
                              className={`last-run-badge ${
                                state.snapshot.last_run.status === "FAIL"
                                  ? "is-fail"
                                  : "is-pass"
                              }`}
                            >
                              {state.snapshot.last_run.status}
                            </span>
                            <span className="muted" style={{ fontSize: 12 }}>
                              {state.snapshot.last_run.workspace}
                            </span>
                          </div>
                          <span className="muted" style={{ fontSize: 12 }}>
                            {state.snapshot.last_run.relative_ts ||
                              state.snapshot.last_run.timestamp}
                          </span>
                        </div>
                        <div className="last-run-outcome">
                          {state.snapshot.last_run.summary_lines?.[0] ||
                            state.snapshot.last_run.objective ||
                            "Run completed"}
                        </div>
                        <div className="last-run-meta muted">
                          {state.snapshot.last_run.tests_passed
                            ? `Tests: ${state.snapshot.last_run.tests_passed}`
                            : ""}
                          {state.snapshot.last_run.tests_passed &&
                          state.snapshot.last_run.report_name
                            ? " · "
                            : ""}
                          {state.snapshot.last_run.report_name
                            ? `Report: ${state.snapshot.last_run.report_name}`
                            : ""}
                        </div>
                      </div>
                    )}

                    {selectedFactory.dirty_files > 0 &&
                      selectedFactory.slug !== "contract-ops" &&
                      selectedFactory.slug !== "studio" && (
                      <div className="item-box git-dirty-box">
                        <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                          <strong style={{ fontSize: 14 }}>Loose Git State</strong>
                          <span className="status-pill tone-ready">
                            🟡 {selectedFactory.dirty_files} uncommitted
                          </span>
                        </div>
                        {Array.isArray(selectedFactory.loose_files) &&
                        selectedFactory.loose_files.length > 0 ? (
                          <ul className="loose-files-list">
                            {selectedFactory.loose_files.map((file) => (
                              <li key={file}>
                                <code>{file}</code>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <div className="muted">
                            {selectedFactory.dirty_files} modified or untracked file(s) in working
                            tree.
                          </div>
                        )}
                      </div>
                    )}

                    {selectedFactory.slug === "contract-ops" && (() => {
                      const coAllCards = selectedFactory.paste_cards ?? [];
                      const isSentDoneCard = (c: PasteCard): boolean => {
                        if (tombstonedIds[c.id]) return false;
                        const st = String(c.status || "").trim().toUpperCase();
                        if (st === "CLOSED" || st === "PASSED") return false;
                        const ev = state?.deal_reply_events?.[c.id];
                        return Boolean(c.is_done || c.sent_at || st === "SENT_ACKED" || ev?.status === "sent");
                      };
                      const sentDoneDeals = coAllCards.filter(isSentDoneCard);
                      const sentDoneIds = new Set(sentDoneDeals.map((c) => c.id));
                      const wave = selectedFactory.dispatch_wave;
                      const { dealReplies: rawDeals, portalAssists: rawPortals } = partitionContractOpsCards(
                        coAllCards
                      );
                      const dealReplies = rawDeals.filter((c) => !tombstonedIds[c.id] && !sentDoneIds.has(c.id));
                      const portalAssists = rawPortals.filter((c) => !tombstonedIds[c.id] && !sentDoneIds.has(c.id));
                      const deckCards = sortPocketRadarDeck([...dealReplies, ...portalAssists]).slice(0, 50);
                      const emailDeckCount = deckCards.filter((c) => {
                        const wf = resolveCardWorkflowType(c);
                        return wf === "EMAIL_REPLY" || wf === "EMAIL_OUTREACH";
                      }).length;
                      const portalDeckCount = deckCards.length - emailDeckCount;
                      const resolvedExpandedDealId =
                        expandedDealCardId === undefined
                          ? deckCards[0]?.id ?? null
                          : expandedDealCardId && deckCards.some((c) => c.id === expandedDealCardId)
                          ? expandedDealCardId
                          : expandedDealCardId === null
                          ? null
                          : deckCards[0]?.id ?? null;
                      const funnel = state?.snapshot.contract_ops_funnel;
                      const statusStrip = computeContractOpsStatusStrip(funnel, wave, dealReplies);
                      const quarantinedCount = getQuarantinedCount(funnel);
                      const scanTrigger = findActiveTrigger(triggers, "scan_contract_ops");
                      const emailTrigger = findActiveTrigger(triggers, "check_email");
                      const isScanBusy = busyId === "trigger:scan_contract_ops";
                      const isEmailBusy = busyId === "trigger:check_email";
                      const activeTab = portalAssists.length === 0 && contractOpsTab === "portals" ? "deals" : contractOpsTab;

                      return (
                        <div className="co-shell" data-testid="contract-ops-view">
                          {/* P0.2: Single Compact Collapsible Contract Ops Bar (Collapsed by Default) */}
                          <div className="co-drawer" data-testid="co-collapsible-bar">
                            <div className="co-drawer-header">
                              <button
                                type="button"
                                className="co-drawer-toggle"
                                aria-expanded={coDrawerOpen}
                                data-testid="co-drawer-toggle"
                                onClick={() => setCoDrawerOpen((prev) => !prev)}
                              >
                                <div className="co-drawer-title-row">
                                  <span className="co-drawer-title">Contract Ops</span>
                                  <span className="co-drawer-pills">
                                    {deckCards.length} Cards ({emailDeckCount} ✉️ · {portalDeckCount} 🖥️) · {statusStrip.buffer}
                                  </span>
                                </div>
                                <span className="co-drawer-chevron" aria-hidden="true">
                                  {coDrawerOpen ? "▾" : "▸"}
                                </span>
                              </button>
                              <button
                                type="button"
                                className={`co-drawer-refresh-btn${refreshing ? " is-spinning" : ""}`}
                                aria-label="Refresh Contract Ops state"
                                title="Refresh / Sync"
                                data-testid="co-refresh-btn"
                                disabled={refreshing}
                                onClick={() => void handleRefresh()}
                              >
                                <span aria-hidden="true">↻</span>
                              </button>
                            </div>

                            {coDrawerOpen && (
                              <div className="co-drawer-body" data-testid="co-drawer-body">
                                <div className="co-drawer-actions">
                                  <button
                                    type="button"
                                    data-testid="trigger-scan_contract_ops"
                                    disabled={isScanBusy || Boolean(scanTrigger)}
                                    className="co-action-card"
                                    onClick={() => void handleTrigger("scan_contract_ops")}
                                  >
                                    <span className="co-action-title">
                                      {scanTrigger
                                        ? scanTrigger.status === "running"
                                          ? "Scanning Leads…"
                                          : "Scan Queued…"
                                        : "Scan for New Leads"}
                                    </span>
                                    <span className="co-action-sub">
                                      Runs live search to refill your {statusStrip.buffer} lead buffer
                                    </span>
                                  </button>

                                  <button
                                    type="button"
                                    data-testid="trigger-check_email"
                                    disabled={isEmailBusy || Boolean(emailTrigger)}
                                    className="co-action-card"
                                    onClick={() => void handleTrigger("check_email")}
                                  >
                                    <span className="co-action-title">
                                      {emailTrigger
                                        ? emailTrigger.status === "running"
                                          ? "Checking Inbox…"
                                          : "Check Queued…"
                                        : "Check Inbox"}
                                    </span>
                                    <span className="co-action-sub">
                                      Sweeps email now for new replies
                                    </span>
                                  </button>
                                </div>

                                <div className="co-funnel-grid" data-testid="co-funnel-breakdown">
                                  <div className="co-funnel-cell">
                                    <span className="co-funnel-num">{getFunnelStageCount(funnel, "scraped")}</span>
                                    <span className="co-funnel-lbl">Scraped</span>
                                  </div>
                                  <div className="co-funnel-cell">
                                    <span className="co-funnel-num">{quarantinedCount}</span>
                                    <span className="co-funnel-lbl">Quarantined &lt;75</span>
                                  </div>
                                  <div className="co-funnel-cell">
                                    <span className="co-funnel-num">{getFunnelStageCount(funnel, "qualified")}</span>
                                    <span className="co-funnel-lbl">Qualified 75+</span>
                                  </div>
                                  <div className="co-funnel-cell">
                                    <span className="co-funnel-num">{getFunnelStageCount(funnel, "emailed")}</span>
                                    <span className="co-funnel-lbl">Emailed</span>
                                  </div>
                                  <div className="co-funnel-cell is-hot">
                                    <span className="co-funnel-num">{getFunnelStageCount(funnel, "hot_replies")}</span>
                                    <span className="co-funnel-lbl">Hot Replies</span>
                                  </div>
                                  <div className="co-funnel-cell">
                                    <span className="co-funnel-num">{statusStrip.sentToday}</span>
                                    <span className="co-funnel-lbl">Daily Cap</span>
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>

                          {/* P0.3: Hide tab bar when Portals == 0; show compact filter pills only when Portals > 0 */}
                          {portalAssists.length > 0 && (
                            <div className="co-filter-pills" role="tablist" aria-label="Contract Ops filter">
                              <button
                                type="button"
                                role="tab"
                                aria-selected={activeTab === "deals"}
                                data-testid="co-tab-deals"
                                className={`pill-btn${activeTab === "deals" ? " selected" : ""}`}
                                onClick={() => setContractOpsTab("deals")}
                              >
                                Deals ({dealReplies.length})
                              </button>
                              <button
                                type="button"
                                role="tab"
                                aria-selected={activeTab === "portals"}
                                data-testid="co-tab-portals"
                                className={`pill-btn${activeTab === "portals" ? " selected" : ""}`}
                                onClick={() => setContractOpsTab("portals")}
                              >
                                Portals ({portalAssists.length})
                              </button>
                            </div>
                          )}

                          {/* P0.1 & P0.2: Numbered Urgency Queue with Studio field-ops Collapsible Tiles (up to 50 cards) */}
                          {(activeTab === "deals" || portalAssists.length === 0) && (
                            <div className="field-ops-list" data-testid="co-deals-deck">
                              {deckCards.length === 0 ? (
                                <div className="item-box co-card co-empty" data-testid="co-deals-empty">
                                  <strong>No active deal replies right now</strong>
                                  <span className="muted" style={{ fontSize: 13 }}>
                                    Expand Contract Ops above to scan for new leads or check inbox.
                                  </span>
                                </div>
                              ) : (
                                deckCards.map((card) => {
                                  const tone = resolveDealBadgeTone(card.status);
                                  const isLowStale = isLowOrStaleCard(card);
                                  const baseReply = card.guided_reply || card.paste_pitch || "";
                                  const replyText = editedReplies[card.id] ?? baseReply;
                                  const isCardExpanded = resolvedExpandedDealId === card.id;
                                  const isComposerOpen = Boolean(expandedReplyIds[card.id]);
                                  const isCopied = copiedCardId === card.id;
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
                                  const badgeTone = isInfoSetup ? "info" : tone;
                                  const portalHref = card.portal_url || card.url || "";
                                  const hasPortalUrl = /^https?:\/\//i.test(portalHref);
                                  const outboxEv = state?.deal_reply_events?.[card.id];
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

                                  const renderCardHistoryAccordion = (targetCard: PasteCard, cpName: string) => {
                                    const entries = Array.isArray(targetCard.history) ? targetCard.history : [];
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
                                                const entryKey = `${targetCard.id}:${idx}`;
                                                const isEntryOpen = Boolean(expandedHistoryEntryKeys[entryKey]);
                                                const normDir = normalizeHistoryDirection(entry.direction);
                                                const chLabel = formatHistoryChannelLabel(entry.channel);
                                                const counterparty = cleanDisplayText(entry.counterparty || cpName);
                                                const subject = cleanDisplayText(entry.subject || entry.summary);
                                                const detail = cleanDisplayText(entry.detail || entry.summary);
                                                return (
                                                  <div key={idx} className="co-history-item">
                                                    <button
                                                      type="button"
                                                      className="co-history-row"
                                                      aria-expanded={isEntryOpen}
                                                      data-testid={`history-row-${targetCard.id}-${idx}`}
                                                      onClick={() =>
                                                        setExpandedHistoryEntryKeys((prev) => ({
                                                          ...prev,
                                                          [entryKey]: !prev[entryKey],
                                                        }))
                                                      }
                                                    >
                                                      <div className="co-history-meta">
                                                        <span
                                                          className={`co-history-dir ${
                                                            normDir === "INBOUND" ? "is-in" : "is-out"
                                                          }`}
                                                        >
                                                          {normDir}
                                                        </span>
                                                        <span className="co-history-ch">{chLabel}</span>
                                                        <span className="co-history-cp">{counterparty}</span>
                                                        <span className="co-history-ts">{entry.timestamp}</span>
                                                        <span className="co-history-chev" aria-hidden="true">
                                                          {isEntryOpen ? "▾" : "▸"}
                                                        </span>
                                                      </div>
                                                    </button>
                                                    {isEntryOpen && (
                                                      <div
                                                        className="co-history-drawer"
                                                        data-testid={`history-detail-${targetCard.id}-${idx}`}
                                                      >
                                                        {subject && (
                                                          <div className="co-history-subject">{subject}</div>
                                                        )}
                                                        {detail && (
                                                          <div className="co-history-detail">{detail}</div>
                                                        )}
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
                                      } ${isLowStale ? "is-low-stale" : ""}`}
                                      data-testid={`deal-card-${card.id}`}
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
                                          {nextAction && (
                                            <div className="co-next-step" data-testid="deal-next-action">
                                              <span className="co-next-label">Next:</span> {nextAction}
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
                                              <div className="co-actions-row">
                                                {isEmailWorkflow ? (
                                                  <button
                                                    type="button"
                                                    className="pill-btn pill-primary co-btn-grow"
                                                    data-testid={`send-now-${card.id}`}
                                                    onClick={() => void handleSendDealReply(card)}
                                                  >
                                                    Send Now
                                                  </button>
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
                                                    Open Portal &amp; Copy
                                                  </button>
                                                )}
                                                {replyText && (
                                                  <button
                                                    type="button"
                                                    className={`pill-btn${isCopied ? " is-copied" : ""}`}
                                                    data-testid={`copy-reply-${card.id}`}
                                                    onClick={() =>
                                                      void handleCopyText(replyText, entityName, card.id)
                                                    }
                                                  >
                                                    {isCopied ? "✓ Copied" : "Copy"}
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
                                                  <button
                                                    type="button"
                                                    disabled={busyId === card.id}
                                                    className="pill-btn"
                                                    data-testid={`mark-done-${card.id}`}
                                                    onClick={() => void handleDismissCard(card, "Done")}
                                                  >
                                                    Mark Done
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
                                                  ) : (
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
                                                  )}
                                                  <button
                                                    type="button"
                                                    className="pill-btn"
                                                    aria-expanded={isComposerOpen}
                                                    data-testid={`toggle-preview-${card.id}`}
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
                                                    Edit / Preview
                                                  </button>
                                                  {replyText && (
                                                    <button
                                                      type="button"
                                                      className={`pill-btn${isCopied ? " is-copied" : ""}`}
                                                      data-testid={`copy-reply-${card.id}`}
                                                      onClick={() =>
                                                        void handleCopyText(replyText, entityName, card.id)
                                                      }
                                                    >
                                                      {isCopied ? "✓ Copied" : "Copy"}
                                                    </button>
                                                  )}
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
                                                    Open Portal &amp; Copy
                                                  </button>
                                                  <button
                                                    type="button"
                                                    className="pill-btn"
                                                    aria-expanded={isComposerOpen}
                                                    data-testid={`toggle-preview-${card.id}`}
                                                    onClick={() =>
                                                      setExpandedReplyIds((prev) => ({
                                                        ...prev,
                                                        [card.id]: true,
                                                      }))
                                                    }
                                                  >
                                                    Edit / Preview
                                                  </button>
                                                </>
                                              )}
                                              </div>
                                            </>
                                          )}

                                          {!isInfoSetup && (
                                            <div className="co-lifecycle-row" data-testid={`lifecycle-row-${card.id}`}>
                                              <button
                                                type="button"
                                                disabled={busyId === card.id}
                                                className="pill-btn co-lifecycle-btn"
                                                data-testid={`mark-replied-${card.id}`}
                                                onClick={() => void handleDismissCard(card, "Mark Replied")}
                                              >
                                                Mark Replied
                                              </button>
                                              <button
                                                type="button"
                                                disabled={busyId === card.id}
                                                className="pill-btn co-lifecycle-btn"
                                                title="Hidden for 3 days — will resurface if no reply"
                                                data-testid={`followup-3d-${card.id}`}
                                                onClick={() => void handleDismissCard(card, "Follow Up 3d")}
                                              >
                                                Follow Up 3d
                                              </button>
                                              <button
                                                type="button"
                                                disabled={busyId === card.id}
                                                className="pill-btn co-lifecycle-btn co-pass-btn"
                                                data-testid={`pass-card-${card.id}`}
                                                onClick={() => void handleDismissCard(card, "Pass")}
                                              >
                                                Pass
                                              </button>
                                            </div>
                                          )}

                                          {/* Expandable Bottom History (N) Accordion */}
                                          {renderCardHistoryAccordion(card, entityName)}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })
                              )}

                              {sentDoneDeals.length > 0 && (
                                <div className="co-done-section" data-testid="co-done-deck">
                                  <div className="section-label" style={{ margin: "4px 0 0" }}>
                                    Done ({sentDoneDeals.length})
                                  </div>
                                  {sentDoneDeals.map((card) => {
                                    const outboxEv = state?.deal_reply_events?.[card.id];
                                    const sentAtIso = card.sent_at || (outboxEv?.status === "sent" ? outboxEv.sent_at : undefined);
                                    const sentHHMM = formatSentTimeHHMM(sentAtIso);
                                    const entityName = cleanDisplayText(card.company || card.title);
                                    const roleName = cleanDisplayText(card.role);
                                    const nextAction = cleanDisplayText(card.next_action || card.assist_reason || "");
                                    const sentPreview = cleanDisplayText(editedReplies[card.id] ?? card.guided_reply ?? card.paste_pitch ?? "");
                                    const wf = resolveCardWorkflowType(card);
                                    const isEmailWf = wf === "EMAIL_REPLY" || wf === "EMAIL_OUTREACH";
                                    const isDoneExpanded = expandedDoneCardId === card.id;
                                    const doneHistoryList = Array.isArray(card.history) ? card.history : [];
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
                                            </div>
                                          </div>
                                          <div className="field-shop-head-right">
                                            <span
                                              className="co-sent-pill"
                                              data-testid={`sent-pill-${card.id}`}
                                            >
                                              ✓ Sent{sentHHMM ? ` ${sentHHMM}` : ""}
                                            </span>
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
                                                      const entryKey = `${card.id}:${idx}`;
                                                      const isEntryOpen = Boolean(expandedHistoryEntryKeys[entryKey]);
                                                      const normDir = normalizeHistoryDirection(entry.direction);
                                                      const chLabel = formatHistoryChannelLabel(entry.channel);
                                                      const counterparty = cleanDisplayText(entry.counterparty || entityName);
                                                      const subject = cleanDisplayText(entry.subject || entry.summary);
                                                      const detail = cleanDisplayText(entry.detail || entry.summary);
                                                      return (
                                                        <div key={idx} className="co-history-item">
                                                          <button
                                                            type="button"
                                                            className="co-history-row"
                                                            aria-expanded={isEntryOpen}
                                                            data-testid={`history-row-${card.id}-${idx}`}
                                                            onClick={() =>
                                                              setExpandedHistoryEntryKeys((prev) => ({
                                                                ...prev,
                                                                [entryKey]: !prev[entryKey],
                                                              }))
                                                            }
                                                          >
                                                            <div className="co-history-meta">
                                                              <span
                                                                className={`co-history-dir ${
                                                                  normDir === "INBOUND" ? "is-in" : "is-out"
                                                                }`}
                                                              >
                                                                {normDir}
                                                              </span>
                                                              <span className="co-history-ch">{chLabel}</span>
                                                              <span className="co-history-cp">{counterparty}</span>
                                                              <span className="co-history-ts">{entry.timestamp}</span>
                                                              <span className="co-history-chev" aria-hidden="true">
                                                                {isEntryOpen ? "▾" : "▸"}
                                                              </span>
                                                            </div>
                                                          </button>
                                                          {isEntryOpen && (
                                                            <div
                                                              className="co-history-drawer"
                                                              data-testid={`history-detail-${card.id}-${idx}`}
                                                            >
                                                              {subject && (
                                                                <div className="co-history-subject">{subject}</div>
                                                              )}
                                                              {detail && (
                                                                <div className="co-history-detail">{detail}</div>
                                                              )}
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
                                  })}
                                </div>
                              )}
                            </div>
                          )}

                          {/* Secondary Portal Assists (PORTAL_ASSIST) when Portals > 0 */}
                          {activeTab === "portals" && portalAssists.length > 0 && (
                            <div className="co-deck" data-testid="co-portals-deck">
                              {portalAssists.map((card) => {
                                const portalHref = card.portal_url || card.url || "";
                                const isHttpUrl = /^https?:\/\//i.test(portalHref);
                                return (
                                  <div key={card.id} className="item-box co-card" data-testid={`portal-card-${card.id}`}>
                                    <div className="queue-card-head">
                                      <strong style={{ fontSize: 15 }}>
                                        {cleanDisplayText(
                                          card.title || `${card.company} — ${card.role}`
                                        )}
                                      </strong>
                                      <span className="queue-channel-pill">
                                        {card.score != null ? `${card.score}` : "PORTAL"}
                                      </span>
                                    </div>
                                    {card.assist_reason && (
                                      <div className="muted" style={{ fontSize: 13 }}>
                                        {cleanDisplayText(card.assist_reason)}
                                      </div>
                                    )}
                                    <div className="co-actions-row">
                                      {isHttpUrl && (
                                        <button
                                          type="button"
                                          className="pill-btn pill-primary co-btn-grow"
                                          onClick={() => {
                                            if (card.paste_pitch) {
                                              void handleCopyText(card.paste_pitch, card.company || card.title, card.id);
                                            }
                                            window.open(portalHref, "_blank", "noopener,noreferrer");
                                          }}
                                        >
                                          Open Portal &amp; Copy
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        disabled={busyId === card.id}
                                        className="pill-btn"
                                        title="Hidden for 3 days — will resurface if no reply"
                                        onClick={() => void handleDismissCard(card, "Follow Up 3d")}
                                      >
                                        Follow Up 3d
                                      </button>
                                      <button
                                        type="button"
                                        disabled={busyId === card.id}
                                        className="pill-btn"
                                        onClick={() => void handleDismissCard(card, "Mark Replied")}
                                      >
                                        Mark Replied
                                      </button>
                                      <button
                                        type="button"
                                        disabled={busyId === card.id}
                                        className="pill-btn co-pass-btn"
                                        onClick={() => void handleDismissCard(card, "Pass")}
                                      >
                                        Pass
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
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

                    {pendingQueue.length > 0 && selectedFactory.slug !== "studio" && (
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
                      selectedFactory.slug !== "studio" && (() => {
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

                    {selectedFactory.slug !== "contract-ops" && selectedFactory.slug !== "studio" && (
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
