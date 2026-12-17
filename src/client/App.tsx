import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  cleanFunnelText,
  computeContractOpsStatusStrip,
  filterFunnelLeadsByStage,
  FUNNEL_STAGES,
  getFunnelStageCount,
  partitionContractOpsCards,
  resolveDealBadgeTone,
  resolveLeadHref,
} from "../shared/contractOpsFunnel";
import { resolveQueueChoices } from "../shared/outbox";
import {
  findActiveTrigger,
  triggerCommandLabel,
} from "../shared/triggers";
import type {
  ContractOpsFunnelStage,
  FactoryTile,
  OutboxQueueItem,
  PocketRadarState,
  RemoteTrigger,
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
  const [armedWaveDispatch, setArmedWaveDispatch] = useState(false);
  const [funnelStage, setFunnelStage] = useState<ContractOpsFunnelStage | null>(null);
  const [contractOpsTab, setContractOpsTab] = useState<"deals" | "portals" | "funnel">("deals");
  const [expandedReplyIds, setExpandedReplyIds] = useState<Record<string, boolean>>({});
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
        setStatusBanner(`Queued: "${choice}"`);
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
        setStatusBanner(choice === "Copy + Open" ? "Copied & opened" : `${choice}: ${item.target}`);
      } else {
        setStatusBanner(data.error || `Failed: ${choice}`);
      }
      window.setTimeout(() => setStatusBanner(""), 2600);
    } finally {
      setBusyId(null);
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
    setExpandedNewsId(null);
    setArmedWaveDispatch(false);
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
    f.blockers.filter((b) => !decisions[b.id]).length;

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
                    <span className="detail-bar" />
                    <div className="detail-nav-row">
                      <button
                        type="button"
                        className="ghost-btn"
                        onClick={() => setFocusedSlug(null)}
                      >
                        ← Home Grid
                      </button>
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
                    <div className="detail-head">
                      <div style={{ minWidth: 0 }}>
                        <div className="detail-title">
                          <span aria-hidden="true">{selBadge}</span>
                          <span>{formatFactoryTitle(selectedFactory.slug)}</span>
                        </div>
                        {selectedFactory.slug !== "contract-ops" && (
                          <div className="muted">{selectedFactory.status}</div>
                        )}
                      </div>
                      <div className="detail-pills">
                        <span className={`status-pill tone-${selHealth.tone}`}>
                          <span aria-hidden="true">{selHealth.orb}</span>
                          <span>{selHealth.label}</span>
                        </span>
                        <span className="campus-pill">{selectedFactory.campus}</span>
                      </div>
                    </div>

                    {(selectedFactory.slug === "app-foundry" ||
                      selectedFactory.slug === "core" ||
                      selectedFactory.slug === "home" ||
                      selectedFactory.slug === "contract-ops") && (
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
                        {(selectedFactory.slug === "home" ||
                          selectedFactory.slug === "contract-ops") && (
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

                    {selectedFactory.dirty_files > 0 && selectedFactory.slug !== "contract-ops" && (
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
                      const wave = selectedFactory.dispatch_wave;
                      const waveTrigger = findActiveTrigger(
                        triggers,
                        "contract_ops_dispatch_live",
                        "contract-ops"
                      );
                      const isWaveBusy =
                        busyId === "trigger:contract_ops_dispatch_live:contract-ops";
                      const readyCount = wave?.ready_count ?? 0;
                      const { dealReplies, portalAssists } = partitionContractOpsCards(
                        selectedFactory.paste_cards
                      );
                      const dispatchLog = selectedFactory.dispatch_log ?? [];
                      const funnel = state?.snapshot.contract_ops_funnel;
                      const statusStrip = computeContractOpsStatusStrip(funnel, wave, dealReplies);
                      const funnelLeads = funnel?.leads ?? [];
                      const minScore = funnel?.min_dispatch_score ?? 75;
                      const activeStageMeta = funnelStage
                        ? FUNNEL_STAGES.find((s) => s.id === funnelStage)
                        : undefined;
                      const filteredFunnelLeads = funnelStage
                        ? filterFunnelLeadsByStage(funnelLeads, funnelStage, minScore)
                        : [];

                      return (
                        <div className="co-shell" data-testid="contract-ops-view">
                          {/* Compact 4-Pill Status Strip */}
                          <div className="co-status-strip" data-testid="contract-ops-status-strip">
                            <div className="co-status-pill">
                              <span className="co-status-label">Sent Today</span>
                              <span className="co-status-val">{statusStrip.sentToday}</span>
                            </div>
                            <div className="co-status-pill is-hot">
                              <span className="co-status-label">Hot Deals</span>
                              <span className="co-status-val">{statusStrip.hotDeals}</span>
                            </div>
                            <div className="co-status-pill">
                              <span className="co-status-label">Buffer</span>
                              <span className="co-status-val">{statusStrip.buffer}</span>
                            </div>
                            <div className="co-status-pill">
                              <span className="co-status-label">Next Wave</span>
                              <span className="co-status-val">{statusStrip.nextWave}</span>
                            </div>
                          </div>

                          {/* Segmented Tabs: Deals | Portals | Funnel */}
                          <div className="co-seg-tabs" role="tablist" aria-label="Contract Ops sections">
                            <button
                              type="button"
                              role="tab"
                              aria-selected={contractOpsTab === "deals"}
                              data-testid="co-tab-deals"
                              className={`co-seg-tab${contractOpsTab === "deals" ? " is-active" : ""}`}
                              onClick={() => setContractOpsTab("deals")}
                            >
                              Deals ({dealReplies.length})
                            </button>
                            <button
                              type="button"
                              role="tab"
                              aria-selected={contractOpsTab === "portals"}
                              data-testid="co-tab-portals"
                              className={`co-seg-tab${contractOpsTab === "portals" ? " is-active" : ""}`}
                              onClick={() => setContractOpsTab("portals")}
                            >
                              Portals ({portalAssists.length})
                            </button>
                            <button
                              type="button"
                              role="tab"
                              aria-selected={contractOpsTab === "funnel"}
                              data-testid="co-tab-funnel"
                              className={`co-seg-tab${contractOpsTab === "funnel" ? " is-active" : ""}`}
                              onClick={() => setContractOpsTab("funnel")}
                            >
                              Funnel
                            </button>
                          </div>

                          {/* Tab 1: Priority Deal Deck (DEAL_REPLY) */}
                          {contractOpsTab === "deals" && (
                            <div className="co-deck" data-testid="co-deals-deck">
                              {dealReplies.length === 0 ? (
                                <div className="item-box co-card co-empty" data-testid="co-deals-empty">
                                  <strong>No active deal replies right now</strong>
                                  <span className="muted" style={{ fontSize: 13 }}>
                                    Tap Check Email above or inspect Portals / Funnel tabs.
                                  </span>
                                </div>
                              ) : (
                                dealReplies.map((card) => {
                                  const tone = resolveDealBadgeTone(card.status);
                                  const replyText = card.guided_reply || card.paste_pitch || "";
                                  const isExpanded = Boolean(expandedReplyIds[card.id]);
                                  const isCopied = copiedCardId === card.id;
                                  const isHttpUrl = /^https?:\/\//i.test(card.url || "");
                                  const entityName = cleanDisplayText(card.company || card.title);
                                  const roleName = cleanDisplayText(card.role);
                                  const dealValue = cleanDisplayText(card.deal_value ?? "");
                                  const nextAction = cleanDisplayText(
                                    card.next_action || card.assist_reason || ""
                                  );

                                  return (
                                    <div
                                      key={card.id}
                                      className={`item-box co-card is-${tone}`}
                                      data-testid={`deal-card-${card.id}`}
                                    >
                                      <div className="co-card-top">
                                        <span className={`co-deal-badge is-${tone}`}>
                                          {String(card.status || "WARM").toUpperCase()}
                                        </span>
                                        {dealValue && (
                                          <span className="co-value-pill" data-testid="deal-value-pill">
                                            {dealValue}
                                          </span>
                                        )}
                                      </div>

                                      <div className="co-card-entity">
                                        <strong className="co-entity-title">{entityName}</strong>
                                        {roleName && (
                                          <span className="co-entity-role">{roleName}</span>
                                        )}
                                      </div>

                                      {nextAction && (
                                        <div className="co-next-step" data-testid="deal-next-action">
                                          <span className="co-next-label">Next:</span> {nextAction}
                                        </div>
                                      )}

                                      {isExpanded && replyText && (
                                        <div
                                          className="queue-inline-text co-reply-preview"
                                          data-testid={`reply-preview-${card.id}`}
                                        >
                                          {replyText}
                                        </div>
                                      )}

                                      <div className="co-actions-row">
                                        {replyText && (
                                          <button
                                            type="button"
                                            className={`pill-btn pill-primary co-btn-grow${
                                              isCopied ? " is-copied" : ""
                                            }`}
                                            data-testid={`copy-reply-${card.id}`}
                                            onClick={() =>
                                              void handleCopyText(replyText, entityName, card.id)
                                            }
                                          >
                                            {isCopied ? "✓ Copied!" : "Copy Reply"}
                                          </button>
                                        )}
                                        {replyText && (
                                          <button
                                            type="button"
                                            className="pill-btn"
                                            aria-expanded={isExpanded}
                                            data-testid={`toggle-preview-${card.id}`}
                                            onClick={() =>
                                              setExpandedReplyIds((prev) => ({
                                                ...prev,
                                                [card.id]: !prev[card.id],
                                              }))
                                            }
                                          >
                                            {isExpanded ? "Hide Reply" : "Preview"}
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          disabled={busyId === card.id}
                                          className="pill-btn"
                                          data-testid={`mark-sent-${card.id}`}
                                          onClick={() =>
                                            void handleQueueAction(
                                              "contract-ops",
                                              {
                                                id: card.id,
                                                factory: "contract-ops",
                                                target: card.title || entityName,
                                                channel: "deal_reply",
                                                apply_url: card.url,
                                                clipboard_text: replyText,
                                                status: card.status,
                                              },
                                              "Mark Sent"
                                            )
                                          }
                                        >
                                          {busyId === card.id ? "Saving…" : "Mark Sent / Done"}
                                        </button>
                                        {isHttpUrl && (
                                          <a
                                            href={card.url}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="pill-btn queue-link-btn"
                                          >
                                            Open ↗
                                          </a>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })
                              )}
                            </div>
                          )}

                          {/* Tab 2: Secondary Portal Assists (PORTAL_ASSIST) */}
                          {contractOpsTab === "portals" && (
                            <div className="co-deck" data-testid="co-portals-deck">
                              {portalAssists.length === 0 ? (
                                <div className="item-box co-card co-empty" data-testid="co-portals-empty">
                                  <strong>No manual portal assists queued</strong>
                                  <span className="muted" style={{ fontSize: 13 }}>
                                    Automated ATS &amp; Email waves handle eligible leads automatically.
                                  </span>
                                </div>
                              ) : (
                                portalAssists.map((card) => {
                                  const isHttpUrl = /^https?:\/\//i.test(card.url || "");
                                  const isCopied = copiedCardId === card.id;
                                  return (
                                    <div key={card.id} className="item-box co-card">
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
                                      {card.paste_pitch && (
                                        <div className="queue-inline-text">{card.paste_pitch}</div>
                                      )}
                                      <div className="co-actions-row">
                                        {card.paste_pitch && (
                                          <button
                                            type="button"
                                            className={`pill-btn pill-primary co-btn-grow${
                                              isCopied ? " is-copied" : ""
                                            }`}
                                            onClick={() =>
                                              void handleCopyText(
                                                card.paste_pitch,
                                                card.company,
                                                card.id
                                              )
                                            }
                                          >
                                            {isCopied ? "✓ Copied!" : "Copy Pitch"}
                                          </button>
                                        )}
                                        {isHttpUrl && (
                                          <a
                                            href={card.url}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="pill-btn queue-link-btn"
                                          >
                                            Open Link
                                          </a>
                                        )}
                                        <button
                                          type="button"
                                          disabled={busyId === card.id}
                                          className="pill-btn"
                                          onClick={() =>
                                            void handleQueueAction(
                                              "contract-ops",
                                              {
                                                id: card.id,
                                                factory: "contract-ops",
                                                target: card.title,
                                                channel: "portal",
                                                apply_url: card.url,
                                                clipboard_text: card.paste_pitch,
                                                status: card.status,
                                              },
                                              "Mark Applied"
                                            )
                                          }
                                        >
                                          Mark Applied
                                        </button>
                                      </div>
                                    </div>
                                  );
                                })
                              )}
                            </div>
                          )}

                          {/* Tab 3: Funnel Breakdown + Dispatch Wave + Recent Dispatches */}
                          {contractOpsTab === "funnel" && (
                            <div className="co-deck" data-testid="co-funnel-deck">
                              <div className="item-box co-card" data-testid="contract-ops-funnel-card">
                                <div className="queue-card-head">
                                  <strong style={{ fontSize: 14 }}>Contract-Ops Pipeline</strong>
                                  <span
                                    className="queue-channel-pill"
                                    data-testid="contract-ops-daily-cap"
                                  >
                                    Daily Cap {statusStrip.sentToday}
                                  </span>
                                </div>
                                {funnel ? (
                                  <>
                                    <div className="funnel-stage-grid">
                                      {FUNNEL_STAGES.map((stage) => {
                                        const count = getFunnelStageCount(funnel, stage.id);
                                        const isActive = funnelStage === stage.id;
                                        return (
                                          <button
                                            key={stage.id}
                                            type="button"
                                            data-testid={`funnel-stage-${stage.id}`}
                                            aria-pressed={isActive}
                                            className={`funnel-stage-btn${isActive ? " is-active" : ""}`}
                                            onClick={() =>
                                              setFunnelStage((prev) =>
                                                prev === stage.id ? null : stage.id
                                              )
                                            }
                                          >
                                            <span className="funnel-stage-count">{count}</span>
                                            <span className="funnel-stage-label">{stage.label}</span>
                                          </button>
                                        );
                                      })}
                                    </div>
                                    {funnelStage && activeStageMeta && (
                                      <div
                                        className="funnel-drawer"
                                        data-testid="contract-ops-funnel-drawer"
                                      >
                                        <div className="funnel-drawer-head">
                                          <strong style={{ fontSize: 13 }}>
                                            {activeStageMeta.label} ({filteredFunnelLeads.length})
                                          </strong>
                                          <button
                                            type="button"
                                            className="ghost-btn"
                                            data-testid="funnel-drawer-close"
                                            onClick={() => setFunnelStage(null)}
                                          >
                                            Close
                                          </button>
                                        </div>
                                        {filteredFunnelLeads.length === 0 ? (
                                          <div className="muted" style={{ fontSize: 12 }}>
                                            No leads in {activeStageMeta.label} yet.
                                          </div>
                                        ) : (
                                          <div className="funnel-lead-list">
                                            {filteredFunnelLeads.map((lead) => {
                                              const href = resolveLeadHref(lead);
                                              return (
                                                <div
                                                  key={`${lead.id}-${lead.company}-${lead.role}`}
                                                  className="funnel-lead-row"
                                                  data-testid="funnel-lead-row"
                                                >
                                                  <div className="queue-card-head">
                                                    <strong style={{ fontSize: 13 }}>
                                                      {cleanFunnelText(lead.company) || "Unknown"}
                                                    </strong>
                                                    <div className="funnel-lead-badges">
                                                      <span className="queue-channel-pill">
                                                        {lead.score !== null &&
                                                        lead.score !== undefined
                                                          ? `${Math.round(lead.score)}`
                                                          : "—"}
                                                      </span>
                                                      <span className="prompt-status-pill">
                                                        {lead.status || "QUEUED"}
                                                      </span>
                                                    </div>
                                                  </div>
                                                  <div style={{ fontSize: 12 }}>
                                                    {cleanFunnelText(lead.role)}
                                                  </div>
                                                  <div className="muted" style={{ fontSize: 11 }}>
                                                    {cleanFunnelText(lead.channel)}
                                                  </div>
                                                  {cleanFunnelText(lead.reply_status) && (
                                                    <div style={{ fontSize: 11, color: "#93c5fd" }}>
                                                      {cleanFunnelText(lead.reply_status)}
                                                    </div>
                                                  )}
                                                  <div className="funnel-lead-foot">
                                                    <span className="muted" style={{ fontSize: 11 }}>
                                                      {lead.submitted_at
                                                        ? `Sent ${lead.submitted_at}`
                                                        : "Queued"}
                                                      {lead.last_followup_at
                                                        ? ` · Follow-up ${lead.last_followup_at}`
                                                        : ""}
                                                    </span>
                                                    {href && (
                                                      <a
                                                        href={href}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        className="funnel-ext-link"
                                                      >
                                                        Open ↗
                                                      </a>
                                                    )}
                                                  </div>
                                                </div>
                                              );
                                            })}
                                          </div>
                                        )}
                                      </div>
                                    )}
                                  </>
                                ) : (
                                  <div className="muted" style={{ fontSize: 12 }}>
                                    Funnel telemetry pending next pocket_sync heartbeat.
                                  </div>
                                )}
                              </div>

                              <div className="item-box co-card" data-testid="contract-ops-dispatch-wave">
                                <div className="queue-card-head">
                                  <strong style={{ fontSize: 14 }}>Dispatch Wave</strong>
                                  <span className="queue-channel-pill">
                                    {wave
                                      ? `${wave.email_direct_count} EMAIL · ${wave.ats_count} ATS`
                                      : "No queue"}
                                  </span>
                                </div>
                                <div className="muted" style={{ fontSize: 12 }}>
                                  {wave
                                    ? `${wave.queue_file} · ${readyCount} automated target(s) ready`
                                    : "Run dispatch_router.py to stage EMAIL_DIRECT / ATS targets."}
                                </div>
                                <div className="pill-row">
                                  {waveTrigger ? (
                                    <button
                                      type="button"
                                      disabled
                                      className={`pill-btn recon-btn is-${waveTrigger.status}`}
                                      data-testid="fire-wave-btn"
                                    >
                                      <span className="recon-dot" aria-hidden="true" />
                                      {waveTrigger.status === "running"
                                        ? "Wave Running…"
                                        : "Wave Queued…"}
                                    </button>
                                  ) : !armedWaveDispatch ? (
                                    <button
                                      type="button"
                                      disabled={isWaveBusy || readyCount === 0}
                                      className="pill-btn pill-primary"
                                      data-testid="fire-wave-arm-btn"
                                      onClick={() => setArmedWaveDispatch(true)}
                                    >
                                      Fire Approved Dispatch Wave ({readyCount})
                                    </button>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        disabled={isWaveBusy}
                                        className="pill-btn pill-primary"
                                        data-testid="fire-wave-confirm-btn"
                                        onClick={() => {
                                          setArmedWaveDispatch(false);
                                          void handleTrigger(
                                            "contract_ops_dispatch_live",
                                            "contract-ops"
                                          );
                                        }}
                                      >
                                        Tap Again to Confirm Fire ({readyCount})
                                      </button>
                                      <button
                                        type="button"
                                        className="pill-btn"
                                        onClick={() => setArmedWaveDispatch(false)}
                                      >
                                        Cancel
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>

                              {dispatchLog.length > 0 && (
                                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                                  <div className="section-label" style={{ margin: 0 }}>
                                    Recent Dispatches ({dispatchLog.length})
                                  </div>
                                  {dispatchLog.slice(0, 12).map((entry) => (
                                    <div key={entry.id} className="item-box co-card">
                                      <div className="queue-card-head">
                                        <strong style={{ fontSize: 13 }}>{entry.company}</strong>
                                        <span className="queue-channel-pill">{entry.channel}</span>
                                      </div>
                                      <div className="muted" style={{ fontSize: 12 }}>
                                        {entry.role}
                                      </div>
                                      <div className="muted" style={{ fontSize: 11 }}>
                                        {entry.timestamp}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {pendingQueue.length > 0 && (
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

                    {selectedFactory.blockers.length > 0 && (
                      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                        <div className="section-label" style={{ margin: 0 }}>
                          One-Tap Decisions ({remainingBlockers(selectedFactory)} open)
                        </div>
                        {selectedFactory.blockers.map((b) => {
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
                    {(selectedFactory.slug === "home" ||
                      selectedFactory.slug === "contract-ops") &&
                      (state?.snapshot.bulletin ?? []).length > 0 && (
                        <div
                          style={{ display: "flex", flexDirection: "column", gap: 8 }}
                          data-testid="relocated-inbox-bulletin"
                        >
                          <div className="section-label" style={{ margin: 0 }}>
                            Inbox Bulletin Highlights ({state.snapshot.bulletin.length})
                          </div>
                          {state.snapshot.bulletin.map((item) => {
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
                Completed Tasks Ledger ({(state?.completed ?? []).length} wins)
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
          className={`nav-btn ${tab === "board" ? "active" : ""}`}
          onClick={() => {
            setTab("board");
            setFocusedSlug(null);
          }}
        >
          Board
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
          onClick={() => setTab("done")}
        >
          Done ({(state?.completed ?? []).length})
        </button>
      </nav>
    </div>
  );
}
