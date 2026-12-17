import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  computeFactoryDeltaBadge,
  factoryMonogram,
  resolveFactoryHealth,
  resolveSnapshotFreshness,
} from "../shared/factoryHealth";
import { campusTheme, factoryBadge } from "../shared/factoryPalette";
import { resolveQueueChoices } from "../shared/outbox";
import {
  QUICK_RECON_ACTIONS,
  findActiveTrigger,
  triggerCommandLabel,
} from "../shared/triggers";
import type {
  FactoryTile,
  OutboxQueueItem,
  PocketRadarState,
  RemoteTrigger,
  TriggerCommand,
} from "../shared/types";

type TabId = "board" | "radar" | "done";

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

  const [state, setState] = useState<PocketRadarState | null>(null);
  const [queues, setQueues] = useState<Record<string, OutboxQueueItem[]>>({});
  const [triggers, setTriggers] = useState<RemoteTrigger[]>([]);
  const [lastSeenMap, setLastSeenMap] = useState<Record<string, string>>({});
  const [tab, setTab] = useState<TabId>("board");
  const [focusedSlug, setFocusedSlug] = useState<string | null>(null);
  const [expandedNewsId, setExpandedNewsId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [chatText, setChatText] = useState("");
  const [remText, setRemText] = useState("");
  const [remDue, setRemDue] = useState("In 30 min");
  const [doneText, setDoneText] = useState("");
  const [statusBanner, setStatusBanner] = useState("");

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

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError("");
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

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatText.trim()) return;
    setBusyId("chat");
    try {
      const res = await fetch("/api/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ body: chatText.trim() }),
      });
      if (res.ok) {
        const data = (await res.json()) as { state: PocketRadarState };
        setState(data.state);
        setChatText("");
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleAddReminder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!remText.trim()) return;
    const res = await fetch("/api/reminders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ text: remText.trim(), due_at: remDue.trim() || "Soon" }),
    });
    if (res.ok) {
      const data = (await res.json()) as { state: PocketRadarState };
      setState(data.state);
      setRemText("");
    }
  };

  const handleCompleteReminder = async (id: string) => {
    const res = await fetch(`/api/reminders/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ status: "done" }),
    });
    if (res.ok) {
      const data = (await res.json()) as { state: PocketRadarState };
      setState(data.state);
    }
  };

  const handleLogWin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!doneText.trim()) return;
    const res = await fetch("/api/completed", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ title: doneText.trim(), area: "Home", done_by: "ME" }),
    });
    if (res.ok) {
      const data = (await res.json()) as { state: PocketRadarState };
      setState(data.state);
      setDoneText("");
    }
  };

  const allFactories = useMemo(() => state?.snapshot.factories ?? [], [state]);
  const homeFactories = useMemo(
    () => allFactories.filter((f) => f.campus === "home"),
    [allFactories]
  );
  const entFactories = useMemo(
    () => allFactories.filter((f) => f.campus !== "home"),
    [allFactories]
  );
  const selectedFactory: FactoryTile | undefined = useMemo(
    () => (focusedSlug ? allFactories.find((f) => f.slug === focusedSlug) : undefined),
    [allFactories, focusedSlug]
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
        <header className="topbar">
          <div className="brand">
            <span className="pulse-dot" />
            <span>Pocket Radar</span>
          </div>
          <span className="muted">Locked</span>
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
                <input
                  className="input-field"
                  type={showCode ? "text" : "password"}
                  autoCapitalize="none"
                  autoCorrect="off"
                  placeholder="Pilot passcode"
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                />
                <div style={{ display: "flex", gap: 8 }}>
                  <button type="submit" className="primary-btn" style={{ flex: 1 }}>
                    Unlock Radar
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
  const remainingBlockers = (f: FactoryTile) =>
    f.blockers.filter((b) => !decisions[b.id]).length;

  const pendingDecisionCount = Object.values(decisions).filter((d) => !d.synced).length;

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
    const badge = factoryBadge(f);
    const monogram = factoryMonogram(f.slug);
    const isSelected = selectedFactory?.slug === f.slug;

    return (
      <button
        key={f.slug}
        type="button"
        data-factory-slug={f.slug}
        data-campus={f.campus}
        data-health={health.health}
        className={`iphone-tile factory-tile campus-${f.campus} health-${health.health} ${
          isSelected ? "active" : ""
        }`}
        style={
          {
            "--tile-surface": theme.surface,
            "--tile-border": theme.border,
            "--tile-bar": theme.barIdle,
            "--tile-highlight": theme.highlight,
          } as React.CSSProperties
        }
        onClick={() => void handleOpenFactory(f.slug)}
      >
        <div className="iphone-app-icon">
          {deltaCount > 0 && (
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
          <span className="iphone-monogram">{monogram}</span>
          <span
            className={`iphone-status-dot health-${health.health}`}
            title={`Health: ${health.label}`}
            aria-label={`Health: ${health.label}`}
          />
        </div>
        <div className="iphone-tile-name">{f.slug}</div>
        <div className={`iphone-tile-sub tone-${health.tone}`}>
          <span aria-hidden="true">{health.orb}</span>
          <span>{health.label}</span>
        </div>
      </button>
    );
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="pulse-dot" />
          <span>Pocket Radar</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {statusBanner ? (
            <span className="ok-tag">{statusBanner}</span>
          ) : (
            <span className="muted">
              {pendingDecisionCount > 0 ? `${pendingDecisionCount} queued` : "Steady"}
            </span>
          )}
          <button type="button" className="ghost-btn" onClick={() => void loadState()}>
            Refresh
          </button>
        </div>
      </header>

      <main className="main-content">
        {tab === "board" && (
          <>
            {!selectedFactory && state && (
              <section className="quick-recon-bar" aria-label="Quick Recon">
                <div className="quick-recon-head">
                  <span className="section-label" style={{ margin: 0 }}>
                    Quick Recon
                  </span>
                  {(() => {
                    const freshness = resolveSnapshotFreshness(state.snapshot.generated_at);
                    return (
                      <span
                        className={`freshness-pill ${freshness.stale ? "is-stale" : ""}`}
                        data-testid="snapshot-freshness"
                      >
                        {freshness.label}
                      </span>
                    );
                  })()}
                </div>
                <div className="quick-recon-actions">
                  {QUICK_RECON_ACTIONS.map((action) => {
                    const active = findActiveTrigger(triggers, action.command);
                    const isBusy = busyId === `trigger:${action.command}`;
                    return (
                      <button
                        key={action.command}
                        type="button"
                        data-testid={`trigger-${action.command}`}
                        disabled={isBusy || Boolean(active)}
                        className={`recon-btn ${active ? `is-${active.status}` : ""}`}
                        onClick={() => void handleTrigger(action.command)}
                      >
                        {active && <span className="recon-dot" aria-hidden="true" />}
                        <span>{action.label}</span>
                        {active && (
                          <span className="recon-state">
                            {active.status === "running" ? "Running" : "Queued"}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {!state || (state.snapshot.factories ?? []).length === 0 ? (
              <div className="card">
                <div style={{ fontWeight: 700 }}>Waiting for First Home Vault Sync</div>
                <div className="muted">
                  Run <code>pocket_sync.py --push</code> from your Mac to load all registered
                  factories, news feeds, and redacted bulletin items here.
                </div>
              </div>
            ) : !selectedFactory ? (
              <>
                {homeFactories.length > 0 && (
                  <section>
                    <div className="campus-head">
                      <h2 className="section-label" style={{ margin: 0 }}>
                        Home Campus
                      </h2>
                      <span className="campus-legend">🔴 Blocker · 🟡 Active · 🟢 Idle</span>
                    </div>
                    <div className="iphone-grid">
                      {homeFactories.map(renderFactoryTile)}
                    </div>
                  </section>
                )}

                {entFactories.length > 0 && (
                  <section>
                    <div className="campus-head">
                      <h2 className="section-label" style={{ margin: 0 }}>
                        Enterprise Campus
                      </h2>
                      {homeFactories.length === 0 && (
                        <span className="campus-legend">🔴 Blocker · 🟡 Active · 🟢 Idle</span>
                      )}
                    </div>
                    <div className="iphone-grid">
                      {entFactories.map(renderFactoryTile)}
                    </div>
                  </section>
                )}
              </>
            ) : (
              <>
                {(() => {
                  const selTheme = campusTheme(selectedFactory.campus);
                  const selBadge = factoryBadge(selectedFactory);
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
                          <span>{selectedFactory.slug}</span>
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

                    {selectedFactory.dirty_files > 0 && (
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

                    {pendingQueue.length > 0 && (
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        <div className="section-label" style={{ margin: 0 }}>
                          Approval &amp; Action Pill Queue ({pendingQueue.length} pending)
                        </div>
                        {pendingQueue.map((item) => {
                          const choices = resolveQueueChoices(item);
                          return (
                            <div key={item.id} className="item-box queue-card">
                              <div className="queue-card-head">
                                <strong style={{ fontSize: 14 }}>{item.target}</strong>
                                <span className="queue-channel-pill">{item.channel}</span>
                              </div>
                              {(item.attachment || item.apply_url) && (
                                <div className="muted queue-meta">
                                  {item.attachment ? `📎 ${item.attachment}` : item.apply_url}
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
                                <strong style={{ fontSize: 14 }}>{b.title}</strong>
                                {chosen && <span className="ok-tag">✓ {chosen}</span>}
                              </div>
                              <div className="muted">{b.detail}</div>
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
                                <div style={{ fontWeight: 600, fontSize: 14 }}>{story.headline}</div>
                              </button>
                              {open && <div className="news-detail">{story.detail}</div>}
                            </div>
                          );
                        })
                      )}
                    </div>
                  </section>
                  );
                })()}
              </>
            )}

            {state &&
              state.snapshot.factories.length > 0 &&
              !selectedFactory &&
              state.snapshot.bulletin.length > 0 && (
                  <section className="card">
                    <h2 className="section-label" style={{ margin: 0 }}>
                      Inbox Bulletin Highlights ({state.snapshot.bulletin.length})
                    </h2>
                    {state.snapshot.bulletin.map((item) => {
                      const chosen = decisions[item.id]?.choice;
                      return (
                        <div key={item.id} className="item-box">
                          <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                            <strong style={{ fontSize: 14 }}>{item.title}</strong>
                            {chosen && <span className="ok-tag">✓ {chosen}</span>}
                          </div>
                          <div className="muted">{item.detail}</div>
                          <div className="pill-row">
                            {item.options.map((opt) => (
                              <button
                                key={opt}
                                type="button"
                                disabled={busyId === item.id}
                                className={`pill-btn ${chosen === opt ? "selected" : ""}`}
                                onClick={() =>
                                  void handleDecision(item.id, item.category, item.title, opt)
                                }
                              >
                                {opt}
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </section>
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
                  <button type="submit" className="primary-btn">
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
                <button type="submit" className="primary-btn">
                  Log
                </button>
              </form>
              {(state?.completed ?? []).map((c) => (
                <div key={c.id} className="item-box">
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <strong>✓ {c.title}</strong>
                    <span className="muted">{c.date}</span>
                  </div>
                  <div className="muted">
                    {c.area} · {c.done_by}
                    {c.notes ? ` — ${c.notes}` : ""}
                  </div>
                </div>
              ))}
            </section>
          </>
        )}
      </main>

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
