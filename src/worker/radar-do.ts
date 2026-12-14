import { DurableObject } from "cloudflare:workers";
import { defaultEmptySnapshot } from "../shared/defaults";
import type {
  CompletedEntry,
  DecisionRecord,
  PocketRadarState,
  PocketSnapshot,
  RadarMessage,
  ReminderRecord,
} from "../shared/types";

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
    `);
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

  private loadState(): PocketRadarState {
    const snapshot = this.loadSnapshot();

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

    return {
      snapshot,
      decisions,
      messages,
      reminders,
      completed: Array.from(mergedCompletedMap.values()),
      push_subscriptions_count: Number(subCount),
    };
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    if (method === "GET" && path === "/state") {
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
      return jsonResponse({
        ok: true,
        factories: snap.factories.length,
        generated_at: snap.generated_at,
      });
    }

    if (method === "GET" && path === "/sync/outbox") {
      const state = this.loadState();
      const pendingDecisions = Object.values(state.decisions).filter((d) => !d.synced);
      const pendingMessages = state.messages.filter((m) => m.sender === "ME" && !m.synced);
      const markSynced = url.searchParams.get("ack") === "1";
      if (markSynced) {
        this.sql.exec("UPDATE decisions SET synced = 1 WHERE synced = 0");
        this.sql.exec("UPDATE messages SET synced = 1 WHERE sender = 'ME' AND synced = 0");
      }
      return jsonResponse({
        ok: true,
        fetched_at: new Date().toISOString(),
        pending_decisions: pendingDecisions,
        pending_messages: pendingMessages,
        open_reminders: state.reminders.filter((r) => r.status === "open"),
      });
    }

    return jsonResponse({ error: "Not found" }, 404);
  }
}
