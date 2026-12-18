import { DurableObject } from "cloudflare:workers";
import { defaultEmptySnapshot } from "../shared/defaults";
import { mergeLaunchDeskEvents } from "../shared/launchDesk";
import { mergeFieldNotesIntoTargets, validateFieldNoteSubmission } from "../shared/studioFieldOps";
import { STALE_TRIGGER_MS, VALID_TRIGGER_STATUSES, validateTriggerInput } from "../shared/triggers";
import type {
  CompletedEntry,
  DealReplyOutboxEvent,
  DecisionRecord,
  LaunchDeskEvent,
  OutboxQueueItem,
  PocketRadarState,
  PocketSnapshot,
  QueueActionSyncRecord,
  QueuedPrompt,
  RadarMessage,
  ReminderRecord,
  RemoteTrigger,
  StudioFieldNote,
  TriggerCommand,
  TriggerStatus,
} from "../shared/types";
import { evaluateRemoteQueueAction } from "./queue-sync";

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

async function readJsonBody<T>(request: Request): Promise<T | null> {
  try {
    return (await request.json()) as T;
  } catch {
    return null;
  }
}

export class PocketRadarDO extends DurableObject<Record<string, unknown>> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.ctx.blockConcurrencyWhile(async () => {
      this.ensureSchema();
    });
  }

  private ensureSchema(): void {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS kv_store (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS decisions (
        item_id TEXT PRIMARY KEY,
        factory_slug TEXT NOT NULL,
        title TEXT NOT NULL,
        choice TEXT NOT NULL,
        note TEXT NOT NULL,
        decided_at TEXT NOT NULL,
        synced INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        sender TEXT NOT NULL,
        body TEXT NOT NULL,
        created_at TEXT NOT NULL,
        synced INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS reminders (
        id TEXT PRIMARY KEY,
        text TEXT NOT NULL,
        due_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS completed_items (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        area TEXT NOT NULL,
        title TEXT NOT NULL,
        done_by TEXT NOT NULL,
        notes TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        endpoint TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS factory_ack (
        slug TEXT PRIMARY KEY,
        last_seen_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS outbox_queue (
        id TEXT PRIMARY KEY,
        factory TEXT NOT NULL,
        payload TEXT NOT NULL,
        status TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS queue_actions (
        id TEXT PRIMARY KEY,
        factory TEXT NOT NULL,
        choice TEXT NOT NULL,
        body_hash TEXT NOT NULL,
        status TEXT NOT NULL,
        decided_at TEXT NOT NULL,
        synced INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS remote_triggers (
        id TEXT PRIMARY KEY,
        command TEXT NOT NULL,
        factory TEXT,
        status TEXT NOT NULL,
        requested_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS queued_prompts (
        id TEXT PRIMARY KEY,
        workspace TEXT NOT NULL,
        prompt TEXT NOT NULL,
        source TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS field_notes (
        id TEXT PRIMARY KEY,
        target_slug TEXT NOT NULL,
        status TEXT NOT NULL,
        note TEXT NOT NULL,
        created_at TEXT NOT NULL,
        synced INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS launch_desk_events (
        event_id TEXT PRIMARY KEY,
        card_id TEXT NOT NULL,
        action TEXT NOT NULL,
        created_at TEXT NOT NULL,
        synced INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS deal_reply_outbox (
        action_id TEXT PRIMARY KEY,
        card_id TEXT NOT NULL,
        imap_ref TEXT NOT NULL,
        edited_body TEXT NOT NULL,
        attach_resume INTEGER,
        status TEXT NOT NULL DEFAULT 'queued',
        created_at TEXT NOT NULL,
        sent_at TEXT,
        error TEXT
      );
    `);

    try {
      this.sql.exec("ALTER TABLE deal_reply_outbox ADD COLUMN attach_resume INTEGER");
    } catch {
      // Column already exists on upgraded DOs
    }
    try {
      this.sql.exec("ALTER TABLE remote_triggers ADD COLUMN comp_tier TEXT");
    } catch {
      // Column already exists on upgraded DOs
    }
    try {
      this.sql.exec("ALTER TABLE remote_triggers ADD COLUMN result_summary TEXT");
    } catch {
      // Column already exists on upgraded DOs
    }

    const purgedFlag = this.sql
      .exec<{ value: string }>("SELECT value FROM kv_store WHERE key = 'field_notes_purged_v3'")
      .toArray();
    if (!purgedFlag.length) {
      this.sql.exec(`
        DELETE FROM field_notes WHERE TRIM(note) = '';
        DELETE FROM field_notes
        WHERE TRIM(note) != ''
          AND rowid NOT IN (
            SELECT MIN(rowid) FROM field_notes WHERE TRIM(note) != '' GROUP BY target_slug, TRIM(note)
          );
        INSERT OR REPLACE INTO kv_store (key, value, updated_at) VALUES ('field_notes_purged_v3', '1', datetime('now'));
      `);
    }

    const purgedV4 = this.sql
      .exec<{ value: string }>("SELECT value FROM kv_store WHERE key = 'field_notes_purged_v4'")
      .toArray();
    if (!purgedV4.length) {
      this.sql.exec(`
        DELETE FROM field_notes WHERE id = '920d3d88-f580-4c2f-8239-c9dd55f8c941';
        DELETE FROM field_notes
        WHERE TRIM(note) != ''
          AND rowid NOT IN (
            SELECT MIN(rowid) FROM field_notes WHERE TRIM(note) != '' GROUP BY target_slug, TRIM(note)
          );
        INSERT OR REPLACE INTO kv_store (key, value, updated_at) VALUES ('field_notes_purged_v4', '1', datetime('now'));
      `);
    }

    const purgedV5 = this.sql
      .exec<{ value: string }>("SELECT value FROM kv_store WHERE key = 'field_notes_purged_v5'")
      .toArray();
    if (!purgedV5.length) {
      this.sql.exec(`
        DELETE FROM field_notes
        WHERE note LIKE 'Voice cycle % verified%';
        INSERT OR REPLACE INTO kv_store (key, value, updated_at) VALUES ('field_notes_purged_v5', '1', datetime('now'));
      `);
    }

    const purgedV6 = this.sql
      .exec<{ value: string }>("SELECT value FROM kv_store WHERE key = 'field_notes_purged_v6'")
      .toArray();
    if (!purgedV6.length) {
      this.sql.exec(`
        DELETE FROM field_notes
        WHERE note = 'Testing 123'
           OR note = 'OK testing again'
           OR note = 'Next test'
           OR note LIKE 'OK hopefully this is the final test%'
           OR note LIKE 'Using the iOS microphone%'
           OR note LIKE 'Now I''m using the iOS microphone%'
           OR note LIKE 'Voice cycle % verified%';
        INSERT OR REPLACE INTO kv_store (key, value, updated_at) VALUES ('field_notes_purged_v6', '1', datetime('now'));
      `);
    }
  }

  private loadSnapshot(): PocketSnapshot {
    const rows = this.sql
      .exec<{ value: string }>("SELECT value FROM kv_store WHERE key = 'snapshot'")
      .toArray();
    if (!rows.length) return defaultEmptySnapshot();
    try {
      return JSON.parse(rows[0].value) as PocketSnapshot;
    } catch {
      return defaultEmptySnapshot();
    }
  }

  private loadFactoryOrder(): string[] {
    const rows = this.sql
      .exec<{ value: string }>("SELECT value FROM kv_store WHERE key = 'factory_order'")
      .toArray();
    if (!rows.length) return [];
    try {
      const parsed = JSON.parse(rows[0].value);
      return Array.isArray(parsed)
        ? parsed.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
        : [];
    } catch {
      return [];
    }
  }

  private loadState(): PocketRadarState {
    const snapshot = this.loadSnapshot();
    const factory_order = this.loadFactoryOrder();

    const decisionRows = this.sql
      .exec<{
        item_id: string;
        factory_slug: string;
        title: string;
        choice: string;
        note: string;
        decided_at: string;
        synced: number;
      }>("SELECT * FROM decisions ORDER BY decided_at DESC")
      .toArray();
    const decisions: Record<string, DecisionRecord> = {};
    for (const r of decisionRows) {
      decisions[r.item_id] = {
        item_id: r.item_id,
        factory_slug: r.factory_slug,
        title: r.title,
        choice: r.choice,
        note: r.note,
        decided_at: r.decided_at,
        synced: Boolean(r.synced),
      };
    }

    const msgRows = this.sql
      .exec<{
        id: string;
        sender: string;
        body: string;
        created_at: string;
        synced: number;
      }>("SELECT * FROM messages ORDER BY created_at ASC LIMIT 120")
      .toArray();
    const messages: RadarMessage[] = msgRows.map((r) => ({
      id: r.id,
      sender: r.sender === "RADAR" ? "RADAR" : "ME",
      body: r.body,
      created_at: r.created_at,
      synced: Boolean(r.synced),
    }));

    const remRows = this.sql
      .exec<{
        id: string;
        text: string;
        due_at: string;
        status: string;
        created_at: string;
      }>("SELECT * FROM reminders ORDER BY status ASC, due_at ASC LIMIT 80")
      .toArray();
    const reminders: ReminderRecord[] = remRows.map((r) => ({
      id: r.id,
      text: r.text,
      due_at: r.due_at,
      status: r.status === "done" ? "done" : "open",
      created_at: r.created_at,
    }));

    const localCompletedRows = this.sql
      .exec<{
        id: string;
        date: string;
        area: string;
        title: string;
        done_by: string;
        notes: string;
      }>("SELECT id, date, area, title, done_by, notes FROM completed_items ORDER BY date DESC LIMIT 60")
      .toArray();
    const localCompleted: CompletedEntry[] = localCompletedRows.map((r) => ({
      id: r.id,
      date: r.date,
      area: r.area,
      title: r.title,
      done_by: r.done_by,
      notes: r.notes,
    }));
    const mergedCompletedMap = new Map<string, CompletedEntry>();
    for (const c of [...localCompleted, ...(snapshot.completed ?? [])]) {
      mergedCompletedMap.set(c.title.toLowerCase(), c);
    }

    const subCount = this.sql
      .exec<{ cnt: number }>("SELECT COUNT(*) as cnt FROM push_subscriptions")
      .toArray()[0]?.cnt ?? 0;

    const ackRows = this.sql
      .exec<{ slug: string; last_seen_at: string }>("SELECT slug, last_seen_at FROM factory_ack")
      .toArray();
    const last_seen_at: Record<string, string> = {};
    for (const r of ackRows) {
      last_seen_at[r.slug] = r.last_seen_at;
    }

    const queues = this.loadQueuesMap();
    const triggers = this.loadTriggers();
    const queued_prompts = this.loadQueuedPrompts();
    const deal_reply_events = this.loadDealReplyEvents();
    const terminalStatuses = new Set(["applied", "sent", "done", "held_3d", "snoozed_3d", "skipped"]);
    const terminalQueueStatusMap = new Map<string, string>();
    for (const it of queues["contract-ops"] ?? []) {
      const st = String(it.status || "").toLowerCase();
      if (terminalStatuses.has(st)) {
        terminalQueueStatusMap.set(it.id, st);
      }
    }
    if (terminalQueueStatusMap.size > 0 || Object.keys(deal_reply_events).length > 0) {
      snapshot.factories = snapshot.factories.map((fac) => {
        if (fac.slug !== "contract-ops" || !Array.isArray(fac.paste_cards)) {
          return fac;
        }
        return {
          ...fac,
          paste_cards: fac.paste_cards.map((card) => {
            const termStatus = terminalQueueStatusMap.get(card.id);
            const replyEv = deal_reply_events[card.id];
            const isQueuedOrSent = replyEv?.status === "queued" || replyEv?.status === "sent";
            const evTs = replyEv?.sent_at || replyEv?.created_at || card.sent_at || "";
            let nextHistory = Array.isArray(card.history) ? [...card.history] : [];
            if (isQueuedOrSent && replyEv) {
              const summaryText = (replyEv.edited_body || "Sent reply from Pocket Radar.").slice(0, 140);
              const alreadyInHist = nextHistory.some(
                (h) =>
                  String(h.direction || "").toLowerCase() === "outbound" &&
                  ((evTs && h.timestamp === evTs) || h.summary === summaryText)
              );
              if (!alreadyInHist) {
                nextHistory.push({
                  timestamp: evTs || new Date().toISOString(),
                  direction: "Outbound",
                  channel: "Email",
                  summary: summaryText,
                });
              }
            }
            return {
              ...card,
              ...(termStatus ? { status: termStatus } : {}),
              ...(isQueuedOrSent
                ? {
                    turn_state: "WAIT",
                    is_done: true,
                    ...(evTs ? { sent_at: evTs } : {}),
                    history: nextHistory,
                  }
                : {}),
            };
          }),
        };
      });
    }

    if (Array.isArray(snapshot.studio_field_ops)) {
      const fieldNotes = this.loadFieldNotes();
      snapshot.studio_field_ops = mergeFieldNotesIntoTargets(snapshot.studio_field_ops, fieldNotes);
    }

    if (Array.isArray(snapshot.launch_desk)) {
      const launchEvents = this.loadLaunchDeskEvents();
      snapshot.launch_desk = mergeLaunchDeskEvents(snapshot.launch_desk, launchEvents);
    }

    return {
      snapshot,
      decisions,
      messages,
      reminders,
      completed: Array.from(mergedCompletedMap.values()),
      push_subscriptions_count: Number(subCount),
      last_seen_at,
      queues,
      triggers,
      queued_prompts,
      factory_order,
      deal_reply_events,
    };
  }

  private loadDealReplyEvents(): Record<string, DealReplyOutboxEvent> {
    const rows = this.sql
      .exec<{
        action_id: string;
        card_id: string;
        imap_ref: string;
        edited_body: string;
        attach_resume?: number | null;
        status: string;
        created_at: string;
        sent_at: string | null;
        error: string | null;
      }>("SELECT * FROM deal_reply_outbox ORDER BY created_at ASC")
      .toArray();
    const out: Record<string, DealReplyOutboxEvent> = {};
    for (const r of rows) {
      out[r.card_id] = {
        action_id: r.action_id,
        type: "SEND_DEAL_REPLY",
        card_id: r.card_id,
        imap_ref: r.imap_ref,
        edited_body: r.edited_body,
        ...(typeof r.attach_resume === "number" ? { attach_resume: r.attach_resume === 1 } : {}),
        status: (r.status as DealReplyOutboxEvent["status"]) || "queued",
        created_at: r.created_at,
        ...(r.sent_at ? { sent_at: r.sent_at } : {}),
        ...(r.error ? { error: r.error } : {}),
      };
    }
    return out;
  }

  private loadLaunchDeskEvents(onlyUnsynced = false): LaunchDeskEvent[] {
    const query = onlyUnsynced
      ? "SELECT card_id, action, created_at, synced FROM launch_desk_events WHERE synced = 0 ORDER BY created_at ASC"
      : "SELECT card_id, action, created_at, synced FROM launch_desk_events ORDER BY created_at ASC LIMIT 500";
    const rows = this.sql
      .exec<{
        card_id: string;
        action: string;
        created_at: string;
        synced: number;
      }>(query)
      .toArray();
    return rows
      .filter((r) => r.action === "done" || r.action === "reopen" || r.action === "prefill")
      .map((r) => ({
        id: r.card_id,
        action: r.action as LaunchDeskEvent["action"],
        created_at: r.created_at,
        synced: Boolean(r.synced),
      }));
  }

  private loadFieldNotes(onlyUnsynced = false): StudioFieldNote[] {
    const query = onlyUnsynced
      ? "SELECT id, target_slug, status, note, created_at, synced FROM field_notes WHERE synced = 0 ORDER BY created_at ASC"
      : "SELECT id, target_slug, status, note, created_at, synced FROM field_notes ORDER BY created_at ASC LIMIT 500";
    const rows = this.sql
      .exec<{
        id: string;
        target_slug: string;
        status: string;
        note: string;
        created_at: string;
        synced: number;
      }>(query)
      .toArray();
    return rows.map((r) => ({
      id: r.id,
      target_slug: r.target_slug,
      status: r.status,
      note: r.note,
      created_at: r.created_at,
      synced: Boolean(r.synced),
    }));
  }

  private loadQueuedPrompts(statusFilter?: "queued" | "staged"): QueuedPrompt[] {
    const rows = statusFilter
      ? this.sql
          .exec<{
            id: string;
            workspace: string;
            prompt: string;
            source: string;
            status: string;
            created_at: string;
          }>(
            "SELECT id, workspace, prompt, source, status, created_at FROM queued_prompts WHERE status = ? ORDER BY created_at ASC LIMIT 20",
            statusFilter
          )
          .toArray()
      : this.sql
          .exec<{
            id: string;
            workspace: string;
            prompt: string;
            source: string;
            status: string;
            created_at: string;
          }>(
            "SELECT id, workspace, prompt, source, status, created_at FROM queued_prompts ORDER BY created_at DESC LIMIT 10"
          )
          .toArray();
    return rows.map((r) => ({
      id: r.id,
      workspace: r.workspace,
      prompt: r.prompt,
      source: r.source,
      status: r.status,
      created_at: r.created_at,
    }));
  }

  private expireStaleTriggers(): void {
    const cutoffIso = new Date(Date.now() - STALE_TRIGGER_MS).toISOString();
    this.sql.exec(
      `UPDATE remote_triggers
       SET status = 'failed',
           result_summary = COALESCE(NULLIF(TRIM(result_summary), ''), 'Timed out (90s guard) — tap to retry')
       WHERE status = 'running' AND requested_at <= ?`,
      cutoffIso
    );
  }

  private loadTriggers(statusFilter?: TriggerStatus): RemoteTrigger[] {
    this.expireStaleTriggers();
    const rows = statusFilter
      ? this.sql
          .exec<{
            id: string;
            command: string;
            factory: string | null;
            comp_tier: string | null;
            status: string;
            requested_at: string;
            result_summary: string | null;
          }>(
            "SELECT id, command, factory, comp_tier, status, requested_at, result_summary FROM remote_triggers WHERE status = ? ORDER BY requested_at ASC LIMIT 40",
            statusFilter
          )
          .toArray()
      : this.sql
          .exec<{
            id: string;
            command: string;
            factory: string | null;
            comp_tier: string | null;
            status: string;
            requested_at: string;
            result_summary: string | null;
          }>(
            "SELECT id, command, factory, comp_tier, status, requested_at, result_summary FROM remote_triggers ORDER BY requested_at DESC LIMIT 40"
          )
          .toArray();
    return rows.map((r) => ({
      id: r.id,
      command: r.command as TriggerCommand,
      ...(r.factory ? { factory: r.factory } : {}),
      ...(r.comp_tier ? { comp_tier: r.comp_tier } : {}),
      status: r.status as TriggerStatus,
      requested_at: r.requested_at,
      ...(r.result_summary ? { result_summary: r.result_summary } : {}),
    }));
  }

  private loadQueuesMap(): Record<string, OutboxQueueItem[]> {
    const rows = this.sql
      .exec<{ id: string; factory: string; payload: string; status: string }>(
        "SELECT id, factory, payload, status FROM outbox_queue ORDER BY updated_at DESC"
      )
      .toArray();
    const queues: Record<string, OutboxQueueItem[]> = {};
    for (const r of rows) {
      try {
        const parsed = JSON.parse(r.payload) as OutboxQueueItem;
        const item: OutboxQueueItem = { ...parsed, status: r.status || parsed.status };
        if (!queues[r.factory]) queues[r.factory] = [];
        queues[r.factory].push(item);
      } catch {
        // Ignore malformed queue rows
      }
    }
    return queues;
  }

  private upsertQueues(queues: Record<string, OutboxQueueItem[]>): void {
    const now = new Date().toISOString();
    const unsyncedIds = new Set(
      this.sql
        .exec<{ id: string }>("SELECT id FROM queue_actions WHERE synced = 0")
        .toArray()
        .map((r) => r.id)
    );
    for (const [slug, items] of Object.entries(queues)) {
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        if (!item?.id) continue;
        const factory = item.factory || slug;
        if (unsyncedIds.has(item.id)) continue;
        this.sql.exec(
          `INSERT OR REPLACE INTO outbox_queue (id, factory, payload, status, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
          item.id,
          factory,
          JSON.stringify({ ...item, factory }),
          item.status || "pending",
          item.updated_at || now
        );
      }
    }
  }

  private touchActiveUntil(windowMs = 300_000): number {
    const activeUntil = Date.now() + windowMs;
    this.sql.exec(
      `INSERT OR REPLACE INTO kv_store (key, value, updated_at) VALUES ('active_until', ?, ?)`,
      String(activeUntil),
      new Date().toISOString()
    );
    return activeUntil;
  }

  private loadActiveUntil(): number | null {
    const row = this.sql
      .exec<{ value: string }>("SELECT value FROM kv_store WHERE key = 'active_until'")
      .toArray()[0];
    if (!row?.value) return null;
    const parsed = Number(row.value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    if (method === "GET" && path === "/state") {
      this.touchActiveUntil();
      return jsonResponse(this.loadState());
    }

    if (method === "POST" && path === "/decisions") {
      const body = await readJsonBody<{
        item_id?: string;
        factory_slug?: string;
        title?: string;
        choice?: string;
        note?: string;
        mark_completed?: boolean;
      }>(request);
      if (!body) return jsonResponse({ error: "Invalid JSON payload" }, 400);
      const itemId = String(body.item_id ?? "").trim();
      const choice = String(body.choice ?? "").trim();
      if (!itemId || !choice) {
        return jsonResponse({ error: "item_id and choice are required" }, 400);
      }
      const now = new Date().toISOString();
      const factorySlug = String(body.factory_slug ?? "home").trim();
      const title = String(body.title ?? itemId).trim();
      const note = String(body.note ?? "").trim();

      this.sql.exec(
        `INSERT INTO decisions (item_id, factory_slug, title, choice, note, decided_at, synced)
         VALUES (?, ?, ?, ?, ?, ?, 0)
         ON CONFLICT(item_id) DO UPDATE SET
           choice = excluded.choice,
           note = excluded.note,
           decided_at = excluded.decided_at,
           synced = 0`,
        itemId,
        factorySlug,
        title,
        choice,
        note,
        now
      );

      if (body.mark_completed || choice.toLowerCase() === "done") {
        this.sql.exec(
          `INSERT OR REPLACE INTO completed_items (id, date, area, title, done_by, notes)
           VALUES (?, ?, ?, ?, ?, ?)`,
          `dec-${itemId}`,
          now.slice(0, 10),
          factorySlug,
          title,
          "ME (One-Tap)",
          note || `Selected: ${choice}`
        );
      }
      return jsonResponse({ ok: true, state: this.loadState() });
    }

    if (method === "POST" && path === "/messages") {
      const body = await readJsonBody<{ body?: string; sender?: "ME" | "RADAR" }>(request);
      if (!body) return jsonResponse({ error: "Invalid JSON payload" }, 400);
      const text = String(body.body ?? "").trim();
      if (!text) return jsonResponse({ error: "Message body is required" }, 400);

      const now = new Date().toISOString();
      const sender = body.sender === "RADAR" ? "RADAR" : "ME";
      const id = `msg-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;

      this.sql.exec(
        `INSERT INTO messages (id, sender, body, created_at, synced) VALUES (?, ?, ?, ?, 0)`,
        id,
        sender,
        text,
        now
      );

      if (sender === "ME") {
        const ackId = `ack-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
        const ackText =
          "Copy that — logged calmly into your Radar queue. I'll fold it into your Home vault on the next sync.";
        this.sql.exec(
          `INSERT INTO messages (id, sender, body, created_at, synced) VALUES (?, 'RADAR', ?, ?, 1)`,
          ackId,
          ackText,
          new Date(Date.now() + 5).toISOString()
        );
      }
      return jsonResponse({ ok: true, id, state: this.loadState() });
    }

    if (method === "POST" && path === "/reminders") {
      const body = await readJsonBody<{ text?: string; due_at?: string }>(request);
      if (!body) return jsonResponse({ error: "Invalid JSON payload" }, 400);
      const text = String(body.text ?? "").trim();
      const dueAt = String(body.due_at ?? "").trim() || "Upcoming";
      if (!text) return jsonResponse({ error: "Reminder text is required" }, 400);
      const id = `rem-${Date.now()}-${crypto.randomUUID().slice(0, 5)}`;
      const now = new Date().toISOString();
      this.sql.exec(
        `INSERT INTO reminders (id, text, due_at, status, created_at) VALUES (?, ?, ?, 'open', ?)`,
        id,
        text,
        dueAt,
        now
      );
      return jsonResponse({ ok: true, id, state: this.loadState() });
    }

    if (method === "PATCH" && path.startsWith("/reminders/")) {
      let remId = "";
      try {
        remId = decodeURIComponent(path.slice("/reminders/".length));
      } catch {
        return jsonResponse({ error: "Invalid reminder id" }, 400);
      }
      const body = await readJsonBody<{ status?: "open" | "done" }>(request);
      if (!body) return jsonResponse({ error: "Invalid JSON payload" }, 400);
      const nextStatus = body.status === "done" ? "done" : "open";
      this.sql.exec("UPDATE reminders SET status = ? WHERE id = ?", nextStatus, remId);
      if (nextStatus === "done") {
        const rows = this.sql
          .exec<{ text: string }>("SELECT text FROM reminders WHERE id = ?", remId)
          .toArray();
        if (rows.length) {
          this.sql.exec(
            `INSERT OR REPLACE INTO completed_items (id, date, area, title, done_by, notes)
             VALUES (?, ?, 'Reminder', ?, 'ME', 'Checked off in Pocket Radar')`,
            `rem-${remId}`,
            new Date().toISOString().slice(0, 10),
            rows[0].text
          );
        }
      }
      return jsonResponse({ ok: true, state: this.loadState() });
    }

    if (method === "POST" && path === "/completed") {
      const body = await readJsonBody<Partial<CompletedEntry>>(request);
      if (!body) return jsonResponse({ error: "Invalid JSON payload" }, 400);
      const title = String(body.title ?? "").trim();
      if (!title) return jsonResponse({ error: "title is required" }, 400);
      const id = `done-${Date.now()}-${crypto.randomUUID().slice(0, 5)}`;
      this.sql.exec(
        `INSERT OR REPLACE INTO completed_items (id, date, area, title, done_by, notes)
         VALUES (?, ?, ?, ?, ?, ?)`,
        id,
        String(body.date ?? new Date().toISOString().slice(0, 10)),
        String(body.area ?? "Home"),
        title,
        String(body.done_by ?? "ME"),
        String(body.notes ?? "")
      );
      return jsonResponse({ ok: true, id, state: this.loadState() });
    }

    if (method === "POST" && path === "/push/subscribe") {
      const sub = await readJsonBody<{ endpoint?: string }>(request);
      if (!sub) return jsonResponse({ error: "Invalid JSON payload" }, 400);
      const endpoint = String(sub.endpoint ?? "").trim();
      if (!endpoint) return jsonResponse({ error: "Push subscription endpoint required" }, 400);
      this.sql.exec(
        `INSERT OR REPLACE INTO push_subscriptions (endpoint, payload, created_at) VALUES (?, ?, ?)`,
        endpoint,
        JSON.stringify(sub),
        new Date().toISOString()
      );
      return jsonResponse({ ok: true });
    }

    if (method === "POST" && path === "/sync/snapshot") {
      const snap = await readJsonBody<PocketSnapshot>(request);
      if (!snap || !Array.isArray(snap.factories)) {
        return jsonResponse({ error: "Invalid snapshot payload" }, 400);
      }
      this.sql.exec(
        `INSERT OR REPLACE INTO kv_store (key, value, updated_at) VALUES ('snapshot', ?, ?)`,
        JSON.stringify(snap),
        new Date().toISOString()
      );
      if (snap.queues && typeof snap.queues === "object") {
        this.upsertQueues(snap.queues);
      }
      // Self-heal: clear stale failed outbox errors when a card upgrades to EMAIL_REPLY on fresh snapshot push.
      const coFac = snap.factories.find((f) => f.slug === "contract-ops");
      if (coFac && Array.isArray(coFac.paste_cards)) {
        for (const card of coFac.paste_cards) {
          const wf = String(card.workflow_type || "").toUpperCase();
          if ((wf === "EMAIL_REPLY" || wf === "EMAIL_OUTREACH") && card.id) {
            this.sql.exec(
              `DELETE FROM deal_reply_outbox WHERE card_id = ? AND status = 'failed'`,
              card.id
            );
          }
        }
      }
      return jsonResponse({
        ok: true,
        factories: snap.factories.length,
        generated_at: snap.generated_at,
      });
    }

    if (method === "POST" && path === "/sync/queues") {
      const body = await readJsonBody<{ queues?: Record<string, OutboxQueueItem[]> }>(request);
      if (!body || !body.queues || typeof body.queues !== "object") {
        return jsonResponse({ error: "Invalid queues payload" }, 400);
      }
      this.upsertQueues(body.queues);
      return jsonResponse({ ok: true });
    }

    if (method === "POST" && path.startsWith("/factories/") && path.endsWith("/ack")) {
      const rawSlug = path.slice("/factories/".length, -"/ack".length);
      let slug = "";
      try {
        slug = decodeURIComponent(rawSlug).trim();
      } catch {
        return jsonResponse({ error: "Invalid factory slug" }, 400);
      }
      if (!slug || slug.includes("/")) {
        return jsonResponse({ error: "Invalid factory slug" }, 400);
      }
      const body = await readJsonBody<{ seen_at?: string }>(request);
      const seenAt =
        body?.seen_at && Number.isFinite(Date.parse(body.seen_at))
          ? body.seen_at
          : new Date().toISOString();
      this.sql.exec(
        `INSERT OR REPLACE INTO factory_ack (slug, last_seen_at) VALUES (?, ?)`,
        slug,
        seenAt
      );
      return jsonResponse({
        ok: true,
        slug,
        last_seen_at: seenAt,
        state: this.loadState(),
      });
    }

    if (method === "POST" && path === "/factories/order") {
      const body = await readJsonBody<{ order?: unknown }>(request);
      if (!body || !Array.isArray(body.order)) {
        return jsonResponse({ error: "order must be an array of factory slugs" }, 400);
      }
      const order = Array.from(
        new Set(
          body.order
            .filter((s): s is string => typeof s === "string")
            .map((s) => s.trim())
            .filter((s) => s.length > 0 && !s.includes("/"))
        )
      ).slice(0, 100);
      const now = new Date().toISOString();
      this.sql.exec(
        `INSERT OR REPLACE INTO kv_store (key, value, updated_at) VALUES ('factory_order', ?, ?)`,
        JSON.stringify(order),
        now
      );
      return jsonResponse({ ok: true, factory_order: order });
    }

    if (method === "GET" && path === "/queue") {
      const queues = this.loadQueuesMap();
      const slug = url.searchParams.get("slug")?.trim();
      if (slug) {
        return jsonResponse({ slug, items: queues[slug] ?? [] });
      }
      const slugsParam = url.searchParams.get("slugs")?.trim();
      if (slugsParam) {
        const filtered: Record<string, OutboxQueueItem[]> = {};
        for (const s of slugsParam.split(",").map((x) => x.trim()).filter(Boolean)) {
          filtered[s] = queues[s] ?? [];
        }
        return jsonResponse({ queues: filtered });
      }
      return jsonResponse({ queues });
    }

    if (method === "POST" && path === "/queue/action") {
      const body = await readJsonBody<{
        slug?: string;
        id?: string;
        choice?: string;
        body_hash?: string;
      }>(request);
      if (!body) return jsonResponse({ error: "Invalid JSON payload" }, 400);
      const slug = String(body.slug ?? "").trim();
      const id = String(body.id ?? "").trim();
      const choice = String(body.choice ?? "").trim();
      if (!slug || !id || !choice) {
        return jsonResponse({ error: "slug, id, and choice are required" }, 400);
      }

      const queues = this.loadQueuesMap();
      const factoryItems = queues[slug] ?? [];
      let item = factoryItems.find((it) => it.id === id);
      let matchedPasteCard = false;
      if (
        !item &&
        slug === "contract-ops" &&
        (choice === "Mark Applied" ||
          choice === "Mark Sent" ||
          choice === "Mark Replied" ||
          choice === "Mark Done" ||
          choice === "Mark Sent / Done" ||
          choice === "Done" ||
          choice === "Snooze 3d" ||
          choice === "Follow Up 3d" ||
          choice === "Hold 3d" ||
          choice === "Skip" ||
          choice === "Pass" ||
          choice === "Archive")
      ) {
        const snap = this.loadSnapshot();
        const coFac = snap.factories.find((f) => f.slug === "contract-ops");
        const pasteCard = coFac?.paste_cards?.find((c) => c.id === id);
        if (pasteCard) {
          matchedPasteCard = true;
          item = {
            id: pasteCard.id,
            factory: "contract-ops",
            target: pasteCard.title,
            channel: pasteCard.card_type === "DEAL_REPLY" ? "deal_reply" : "portal",
            apply_url: pasteCard.url,
            clipboard_text: pasteCard.guided_reply || pasteCard.paste_pitch,
            status: pasteCard.status || "pending",
          };
        }
      }
      const outcome = evaluateRemoteQueueAction(item, {
        slug,
        id,
        choice,
        bodyHash: typeof body.body_hash === "string" ? body.body_hash : undefined,
      });

      if (!outcome.ok || !outcome.item) {
        return jsonResponse({ ok: false, error: outcome.error }, outcome.statusCode);
      }

      const now = new Date().toISOString();
      if (outcome.mutated && outcome.nextStatus) {
        this.sql.exec(
          `INSERT OR REPLACE INTO outbox_queue (id, factory, payload, status, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
          outcome.item.id,
          slug,
          JSON.stringify(outcome.item),
          outcome.nextStatus,
          now
        );
        this.sql.exec(
          `INSERT OR REPLACE INTO queue_actions (id, factory, choice, body_hash, status, decided_at, synced)
           VALUES (?, ?, ?, ?, ?, ?, 0)`,
          outcome.item.id,
          slug,
          choice,
          (outcome.item.body_hash ?? "").trim(),
          outcome.nextStatus,
          now
        );
        if (matchedPasteCard) {
          const snap = this.loadSnapshot();
          const coFac = snap.factories.find((f) => f.slug === "contract-ops");
          const card = coFac?.paste_cards?.find((c) => c.id === id);
          if (card) {
            card.status = outcome.nextStatus;
            this.sql.exec(
              `INSERT OR REPLACE INTO kv_store (key, value, updated_at) VALUES ('snapshot', ?, ?)`,
              JSON.stringify(snap),
              now
            );
          }
        }
      }

      const updatedQueues = this.loadQueuesMap();
      return jsonResponse({
        ok: true,
        item: outcome.item,
        items: updatedQueues[slug] ?? [],
        state: this.loadState(),
      });
    }

    if (method === "POST" && path === "/deal-reply/send") {
      const body = await readJsonBody<{
        action_id?: unknown;
        card_id?: unknown;
        imap_ref?: unknown;
        edited_body?: unknown;
        attach_resume?: unknown;
      }>(request);
      const action_id = typeof body?.action_id === "string" ? body.action_id.trim() : "";
      const card_id = typeof body?.card_id === "string" ? body.card_id.trim() : "";
      const imap_ref = typeof body?.imap_ref === "string" ? body.imap_ref.trim() : "";
      const edited_body = typeof body?.edited_body === "string" ? body.edited_body.trim() : "";
      const attach_resume = typeof body?.attach_resume === "boolean" ? body.attach_resume : null;
      if (!action_id || !card_id || !imap_ref || !edited_body) {
        return jsonResponse({ ok: false, error: "action_id, card_id, imap_ref, and edited_body are required." }, 400);
      }
      this.touchActiveUntil();
      const snap = this.loadSnapshot();
      const coFac = snap.factories.find((f) => f.slug === "contract-ops");
      const snapCard = coFac?.paste_cards?.find((c) => c.id === card_id);
      const existing = this.sql
        .exec<{
          action_id: string;
          card_id: string;
          imap_ref: string;
          edited_body: string;
          status: string;
          created_at: string;
          sent_at: string | null;
          error: string | null;
        }>(
          "SELECT * FROM deal_reply_outbox WHERE action_id = ? OR (card_id = ? AND status IN ('queued', 'sent')) LIMIT 1",
          action_id,
          card_id
        )
        .toArray()[0];
      if (existing || snapCard?.sent_at) {
        return jsonResponse(
          {
            ok: false,
            error: "already_sent",
            state: this.loadState(),
          },
          409
        );
      }
      const now = new Date().toISOString();
      this.sql.exec(
        `DELETE FROM deal_reply_outbox WHERE card_id = ? AND status = 'failed'`,
        card_id
      );
      this.sql.exec(
        `INSERT INTO deal_reply_outbox (action_id, card_id, imap_ref, edited_body, attach_resume, status, created_at)
         VALUES (?, ?, ?, ?, ?, 'queued', ?)`,
        action_id,
        card_id,
        imap_ref,
        edited_body,
        attach_resume === null ? null : attach_resume ? 1 : 0,
        now
      );
      if (snapCard) {
        snapCard.turn_state = "WAIT";
        snapCard.is_done = true;
        snapCard.sent_at = now;
        const hist = Array.isArray(snapCard.history) ? snapCard.history : [];
        hist.push({
          timestamp: now,
          direction: "Outbound",
          channel: "Email",
          summary: edited_body.slice(0, 140),
        });
        snapCard.history = hist;
        this.sql.exec(
          `INSERT OR REPLACE INTO kv_store (key, value, updated_at) VALUES ('snapshot', ?, ?)`,
          JSON.stringify(snap),
          now
        );
      }
      const event: DealReplyOutboxEvent = {
        action_id,
        type: "SEND_DEAL_REPLY",
        card_id,
        imap_ref,
        edited_body,
        ...(attach_resume !== null ? { attach_resume } : {}),
        status: "queued",
        created_at: now,
      };
      return jsonResponse({ ok: true, event, state: this.loadState() });
    }

    if (method === "POST" && path === "/deal-reply/ack") {
      const body = await readJsonBody<{
        action_id?: unknown;
        card_id?: unknown;
        status?: unknown;
        sent_at?: unknown;
        error?: unknown;
      }>(request);
      const action_id = typeof body?.action_id === "string" ? body.action_id.trim() : "";
      const card_id = typeof body?.card_id === "string" ? body.card_id.trim() : "";
      const status = body?.status === "sent" ? "sent" : "failed";
      const sent_at = typeof body?.sent_at === "string" ? body.sent_at.trim() : new Date().toISOString();
      const error = typeof body?.error === "string" ? body.error.trim() : null;
      if (!action_id) {
        return jsonResponse({ ok: false, error: "action_id is required." }, 400);
      }
      this.sql.exec(
        `UPDATE deal_reply_outbox SET status = ?, sent_at = ?, error = ? WHERE action_id = ?`,
        status,
        status === "sent" ? sent_at : null,
        error,
        action_id
      );
      if (status === "sent" && card_id) {
        const snap = this.loadSnapshot();
        const coFac = snap.factories.find((f) => f.slug === "contract-ops");
        const card = coFac?.paste_cards?.find((c) => c.id === card_id);
        if (card) {
          card.turn_state = "WAIT";
          card.is_done = true;
          card.sent_at = sent_at;
          const hist = Array.isArray(card.history) ? card.history : [];
          const hasRecentOutbound = hist.some(
            (h) =>
              String(h.direction || "").toLowerCase() === "outbound" &&
              (h.timestamp === sent_at || h.summary === "Sent reply from Pocket Radar.")
          );
          if (!hasRecentOutbound) {
            hist.push({
              timestamp: sent_at,
              direction: "Outbound",
              channel: "Email",
              summary: "Sent reply from Pocket Radar.",
            });
          }
          card.history = hist;
          this.sql.exec(
            `INSERT OR REPLACE INTO kv_store (key, value, updated_at) VALUES ('snapshot', ?, ?)`,
            JSON.stringify(snap),
            new Date().toISOString()
          );
        }
      }
      return jsonResponse({ ok: true, action_id, status });
    }

    if (method === "GET" && path === "/triggers") {
      return jsonResponse({ ok: true, triggers: this.loadTriggers() });
    }

    if (method === "POST" && (path === "/triggers" || path === "/trigger")) {
      const body = await readJsonBody<{ command?: unknown; factory?: unknown; comp_tier?: unknown }>(request);
      if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload" }, 400);
      const validated = validateTriggerInput(body);
      if (!validated.ok) {
        return jsonResponse({ ok: false, error: validated.error }, validated.statusCode);
      }
      const id = `trg-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
      const requestedAt = new Date().toISOString();
      this.sql.exec(
        `INSERT INTO remote_triggers (id, command, factory, comp_tier, status, requested_at)
         VALUES (?, ?, ?, ?, 'queued', ?)`,
        id,
        validated.command,
        validated.factory ?? null,
        validated.comp_tier ?? null,
        requestedAt
      );
      const trigger: RemoteTrigger = {
        id,
        command: validated.command,
        ...(validated.factory ? { factory: validated.factory } : {}),
        ...(validated.comp_tier ? { comp_tier: validated.comp_tier } : {}),
        status: "queued",
        requested_at: requestedAt,
      };
      return jsonResponse({ ok: true, trigger, state: this.loadState() }, 201);
    }

    if (method === "POST" && path === "/triggers/ack") {
      const body = await readJsonBody<{ id?: string; trigger_id?: string; status?: string; result_summary?: string }>(request);
      if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload" }, 400);
      const triggerId = String(body.id ?? body.trigger_id ?? "").trim();
      if (!triggerId) return jsonResponse({ ok: false, error: "Trigger id is required" }, 400);
      const nextStatus = String(body.status ?? "").trim() as TriggerStatus;
      if (!VALID_TRIGGER_STATUSES.includes(nextStatus)) {
        return jsonResponse({ ok: false, error: "Invalid trigger status" }, 400);
      }
      const resultSummary = typeof body.result_summary === "string" ? body.result_summary.trim().slice(0, 120) : null;
      if (resultSummary !== null) {
        this.sql.exec("UPDATE remote_triggers SET status = ?, result_summary = ? WHERE id = ?", nextStatus, resultSummary, triggerId);
      } else {
        this.sql.exec("UPDATE remote_triggers SET status = ? WHERE id = ?", nextStatus, triggerId);
      }
      return jsonResponse({ ok: true, triggers: this.loadTriggers(), state: this.loadState() });
    }

    if (method === "PATCH" && path.startsWith("/triggers/")) {
      let triggerId = "";
      try {
        triggerId = decodeURIComponent(path.slice("/triggers/".length)).trim();
      } catch {
        return jsonResponse({ ok: false, error: "Invalid trigger id" }, 400);
      }
      const body = await readJsonBody<{ status?: string; result_summary?: string }>(request);
      if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload" }, 400);
      const nextStatus = String(body.status ?? "").trim() as TriggerStatus;
      if (!VALID_TRIGGER_STATUSES.includes(nextStatus)) {
        return jsonResponse({ ok: false, error: "Invalid trigger status" }, 400);
      }
      const resultSummary = typeof body.result_summary === "string" ? body.result_summary.trim().slice(0, 120) : null;
      if (resultSummary !== null) {
        this.sql.exec("UPDATE remote_triggers SET status = ?, result_summary = ? WHERE id = ?", nextStatus, resultSummary, triggerId);
      } else {
        this.sql.exec("UPDATE remote_triggers SET status = ? WHERE id = ?", nextStatus, triggerId);
      }
      return jsonResponse({ ok: true, triggers: this.loadTriggers(), state: this.loadState() });
    }

    if (method === "GET" && path === "/prompts") {
      return jsonResponse({ ok: true, prompts: this.loadQueuedPrompts() });
    }

    if (method === "POST" && path === "/prompts") {
      const body = await readJsonBody<{ workspace?: unknown; prompt?: unknown; source?: unknown }>(request);
      if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload" }, 400);
      const workspace = String(body.workspace ?? "core").trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(workspace)) {
        return jsonResponse({ ok: false, error: "Invalid workspace slug" }, 400);
      }
      const promptText = String(body.prompt ?? "").trim();
      if (!promptText) {
        return jsonResponse({ ok: false, error: "Prompt text is required" }, 400);
      }
      const source = String(body.source ?? "pocket-radar").trim().slice(0, 64) || "pocket-radar";
      const id = `prm-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
      const createdAt = new Date().toISOString();
      this.sql.exec(
        `INSERT INTO queued_prompts (id, workspace, prompt, source, status, created_at)
         VALUES (?, ?, ?, ?, 'queued', ?)`,
        id,
        workspace,
        promptText,
        source,
        createdAt
      );
      const queuedPrompt: QueuedPrompt = {
        id,
        workspace,
        prompt: promptText,
        source,
        status: "queued",
        created_at: createdAt,
      };
      return jsonResponse({ ok: true, prompt: queuedPrompt, state: this.loadState() }, 201);
    }

    if (method === "POST" && path === "/studio/field-ops/note") {
      const body = await readJsonBody<{
        id?: string;
        target_slug?: string;
        status?: string;
        note?: string;
        created_at?: string;
      }>(request);
      if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload" }, 400);
      const targetSlug = String(body.target_slug ?? "").trim();
      const status = String(body.status ?? "").trim();
      if (!targetSlug || !status) {
        return jsonResponse({ ok: false, error: "target_slug and status are required" }, 400);
      }
      const id = String(body.id ?? "").trim() || crypto.randomUUID();
      const currentState = this.loadState();
      const currentTarget = (currentState.snapshot.studio_field_ops ?? []).find(
        (t) => t.slug === targetSlug
      );
      const validation = validateFieldNoteSubmission({
        note: body.note,
        currentStatus: currentTarget?.status ?? "",
        nextStatus: status,
      });
      if (!validation.ok) {
        return jsonResponse({ ok: false, error: validation.error }, 400);
      }
      const note = validation.trimmedNote;
      const createdAt = String(body.created_at ?? "").trim() || new Date().toISOString();
      const createdMs = Date.parse(createdAt);

      const recentMatches = this.sql
        .exec<{
          id: string;
          target_slug: string;
          status: string;
          note: string;
          created_at: string;
          synced: number;
        }>(
          `SELECT id, target_slug, status, note, created_at, synced
           FROM field_notes
           WHERE target_slug = ? AND TRIM(note) = ?
           ORDER BY created_at DESC
           LIMIT 1`,
          targetSlug,
          note
        )
        .toArray();

      if (recentMatches.length > 0) {
        const existing = recentMatches[0];
        const existingMs = Date.parse(existing.created_at);
        if (
          Number.isFinite(createdMs) &&
          Number.isFinite(existingMs) &&
          Math.abs(createdMs - existingMs) <= 10_000
        ) {
          const existingNote: StudioFieldNote = {
            id: existing.id,
            target_slug: existing.target_slug,
            status: existing.status,
            note: existing.note,
            created_at: existing.created_at,
            synced: Boolean(existing.synced),
          };
          return jsonResponse(
            { ok: true, deduplicated: true, note: existingNote, state: this.loadState() },
            200
          );
        }
      }

      this.sql.exec(
        `INSERT OR IGNORE INTO field_notes (id, target_slug, status, note, created_at, synced)
         VALUES (?, ?, ?, ?, ?, 0)`,
        id,
        targetSlug,
        status,
        note,
        createdAt
      );

      const savedNote: StudioFieldNote = {
        id,
        target_slug: targetSlug,
        status,
        note,
        created_at: createdAt,
        synced: false,
      };
      return jsonResponse({ ok: true, note: savedNote, state: this.loadState() }, 201);
    }

    if (method === "POST" && path === "/launch-desk/done") {
      const body = await readJsonBody<{ id?: string; done?: boolean; created_at?: string }>(request);
      if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload" }, 400);
      const cardId = String(body.id ?? "").trim();
      if (!cardId) return jsonResponse({ ok: false, error: "id is required" }, 400);
      const isDone = body.done !== false;
      const action: LaunchDeskEvent["action"] = isDone ? "done" : "reopen";
      const createdAt = String(body.created_at ?? "").trim() || new Date().toISOString();
      const eventId = crypto.randomUUID();
      this.sql.exec(
        `INSERT INTO launch_desk_events (event_id, card_id, action, created_at, synced)
         VALUES (?, ?, ?, ?, 0)`,
        eventId,
        cardId,
        action,
        createdAt
      );
      return jsonResponse({
        ok: true,
        event_id: eventId,
        id: cardId,
        action,
        status: isDone ? "done" : "open",
        turn_state: isDone ? "DONE" : "NEXT",
        state: this.loadState(),
      });
    }

    if (method === "POST" && path === "/launch-desk/prefill") {
      const body = await readJsonBody<{ id?: string; created_at?: string }>(request);
      if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload" }, 400);
      const cardId = String(body.id ?? "").trim();
      if (!cardId) return jsonResponse({ ok: false, error: "id is required" }, 400);
      const createdAt = String(body.created_at ?? "").trim() || new Date().toISOString();
      const eventId = crypto.randomUUID();
      this.sql.exec(
        `INSERT INTO launch_desk_events (event_id, card_id, action, created_at, synced)
         VALUES (?, ?, 'prefill', ?, 0)`,
        eventId,
        cardId,
        createdAt
      );
      return jsonResponse({
        ok: true,
        event_id: eventId,
        id: cardId,
        action: "prefill",
        human_hard_gate: true,
        auto_submit: false,
        state: this.loadState(),
      });
    }

    if (method === "GET" && path === "/sync/outbox") {
      const state = this.loadState();
      const pendingDecisions = Object.values(state.decisions).filter((d) => !d.synced);
      const pendingMessages = state.messages.filter((m) => m.sender === "ME" && !m.synced);
      const queueActionRows = this.sql
        .exec<{
          id: string;
          factory: string;
          choice: string;
          body_hash: string;
          status: string;
          decided_at: string;
          synced: number;
        }>("SELECT * FROM queue_actions WHERE synced = 0 ORDER BY decided_at ASC")
        .toArray();
      const pendingQueueActions: QueueActionSyncRecord[] = queueActionRows.map((r) => ({
        id: r.id,
        factory: r.factory,
        choice: r.choice,
        body_hash: r.body_hash || undefined,
        status: r.status,
        decided_at: r.decided_at,
        synced: Boolean(r.synced),
      }));
      const pendingTriggers = this.loadTriggers("queued");
      const pendingPrompts = this.loadQueuedPrompts("queued");
      const pendingStudioNotes = this.loadFieldNotes(true);
      const pendingLaunchDeskEvents = this.loadLaunchDeskEvents(true);
      const pendingDealReplies = Object.values(this.loadDealReplyEvents()).filter(
        (ev) => ev.status === "queued"
      );

      const markSynced = url.searchParams.get("ack") === "1";
      if (markSynced) {
        this.sql.exec("UPDATE decisions SET synced = 1 WHERE synced = 0");
        this.sql.exec("UPDATE messages SET synced = 1 WHERE sender = 'ME' AND synced = 0");
        this.sql.exec("UPDATE queue_actions SET synced = 1 WHERE synced = 0");
        this.sql.exec("UPDATE remote_triggers SET status = 'running' WHERE status = 'queued'");
        this.sql.exec("UPDATE queued_prompts SET status = 'staged' WHERE status = 'queued'");
        this.sql.exec("UPDATE field_notes SET synced = 1 WHERE synced = 0");
        this.sql.exec("UPDATE launch_desk_events SET synced = 1 WHERE synced = 0");
      }
      return jsonResponse({
        ok: true,
        fetched_at: new Date().toISOString(),
        active_until: this.loadActiveUntil(),
        pending_decisions: pendingDecisions,
        pending_messages: pendingMessages,
        pending_queue_actions: pendingQueueActions,
        pending_triggers: pendingTriggers,
        pending_prompts: pendingPrompts,
        pending_studio_notes: pendingStudioNotes,
        pending_launch_desk_events: pendingLaunchDeskEvents,
        pending_deal_replies: pendingDealReplies,
        open_reminders: state.reminders.filter((r) => r.status === "open"),
      });
    }

    return jsonResponse({ error: "Not found" }, 404);
  }
}
