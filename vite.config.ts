import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { LocalFactoryAckStore } from "./src/local/ackStore";
import { LocalTriggerStore } from "./src/local/triggerStore";
import { VALID_TRIGGER_STATUSES } from "./src/shared/triggers";
import type { TriggerStatus } from "./src/shared/types";
import {
  DEFAULT_FACTORIES_ROOT,
  executeQueueAction,
  isValidSlug,
  loadFactoryQueue,
  loadQueuesForFactories,
} from "./src/local/outboxQueue";

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    req.on("error", reject);
  });
}

function discoverFactorySlugs(factoriesRoot = DEFAULT_FACTORIES_ROOT): string[] {
  try {
    return fs
      .readdirSync(factoriesRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && isValidSlug(d.name))
      .map((d) => d.name);
  } catch {
    return [];
  }
}

function localOutboxQueuePlugin(): Plugin {
  const ackStore = new LocalFactoryAckStore();
  const triggerStore = new LocalTriggerStore();
  return {
    name: "local-outbox-queue",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url ?? "";
        const url = new URL(rawUrl, "http://127.0.0.1");

        if (
          url.pathname.startsWith("/api/factories/") &&
          url.pathname.endsWith("/ack") &&
          req.method === "POST"
        ) {
          const rawSlug = url.pathname.slice("/api/factories/".length, -"/ack".length);
          const slug = decodeURIComponent(rawSlug).trim();
          const raw = await readBody(req).catch(() => "");
          let seenAt: string | undefined;
          try {
            const parsed = raw ? (JSON.parse(raw) as { seen_at?: string }) : {};
            seenAt = parsed.seen_at;
          } catch {
            seenAt = undefined;
          }
          const localResult = ackStore.ack(slug, seenAt);
          if (!localResult.ok) {
            sendJson(res, localResult.statusCode, localResult);
            return;
          }
          try {
            const upstream = await fetch(
              `http://127.0.0.1:8787/api/factories/${encodeURIComponent(slug)}/ack`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ seen_at: localResult.last_seen_at }),
              }
            );
            if (upstream.ok) {
              const upstreamJson = (await upstream.json()) as unknown;
              sendJson(res, upstream.status, upstreamJson);
              return;
            }
          } catch {
            // Wrangler dev not running; fall back to local ack store
          }
          sendJson(res, 200, localResult);
          return;
        }

        if (url.pathname === "/api/factories/ack" && req.method === "GET") {
          sendJson(res, 200, { ok: true, last_seen_at: ackStore.toRecord() });
          return;
        }

        if (url.pathname === "/api/queue" && req.method === "GET") {
          const slug = url.searchParams.get("slug")?.trim();
          if (slug) {
            sendJson(res, 200, { slug, items: loadFactoryQueue(slug) });
            return;
          }
          const slugsParam = url.searchParams.get("slugs")?.trim();
          const slugs = slugsParam
            ? slugsParam.split(",").map((s) => s.trim()).filter(Boolean)
            : discoverFactorySlugs();
          sendJson(res, 200, { queues: loadQueuesForFactories(slugs) });
          return;
        }

        if (url.pathname === "/api/queue/action" && req.method === "POST") {
          try {
            const raw = await readBody(req);
            const body = (raw ? JSON.parse(raw) : {}) as {
              slug?: string;
              id?: string;
              choice?: string;
              body_hash?: string;
              dry_run?: boolean;
            };
            const result = executeQueueAction({
              slug: String(body.slug ?? ""),
              id: String(body.id ?? ""),
              choice: String(body.choice ?? ""),
              bodyHash: typeof body.body_hash === "string" ? body.body_hash : undefined,
              dryRun: Boolean(body.dry_run),
            });
            sendJson(res, result.statusCode, result);
          } catch (err) {
            sendJson(res, 400, {
              ok: false,
              error: err instanceof Error ? err.message : "Invalid JSON request",
            });
          }
          return;
        }

        if (url.pathname === "/api/triggers" && req.method === "GET") {
          try {
            const upstream = await fetch("http://127.0.0.1:8787/api/triggers");
            if (upstream.ok) {
              sendJson(res, upstream.status, await upstream.json());
              return;
            }
          } catch {
            // Wrangler dev not running; fall back to local trigger store
          }
          sendJson(res, 200, { ok: true, triggers: triggerStore.list() });
          return;
        }

        if (url.pathname === "/api/triggers" && req.method === "POST") {
          const raw = await readBody(req).catch(() => "");
          let body: { command?: unknown; factory?: unknown } = {};
          try {
            body = raw ? (JSON.parse(raw) as { command?: unknown; factory?: unknown }) : {};
          } catch {
            sendJson(res, 400, { ok: false, error: "Invalid JSON payload" });
            return;
          }
          try {
            const upstream = await fetch("http://127.0.0.1:8787/api/triggers", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            });
            if (upstream.ok || upstream.status === 400) {
              sendJson(res, upstream.status, await upstream.json());
              return;
            }
          } catch {
            // Wrangler dev not running; fall back to local trigger store
          }
          const result = triggerStore.enqueue(body);
          sendJson(res, result.statusCode, result);
          return;
        }

        if (url.pathname.startsWith("/api/triggers/") && req.method === "PATCH") {
          const triggerId = decodeURIComponent(url.pathname.slice("/api/triggers/".length)).trim();
          const raw = await readBody(req).catch(() => "");
          let status = "" as TriggerStatus;
          try {
            const parsed = raw ? (JSON.parse(raw) as { status?: string }) : {};
            status = String(parsed.status ?? "").trim() as TriggerStatus;
          } catch {
            sendJson(res, 400, { ok: false, error: "Invalid JSON payload" });
            return;
          }
          if (!VALID_TRIGGER_STATUSES.includes(status)) {
            sendJson(res, 400, { ok: false, error: "Invalid trigger status" });
            return;
          }
          const updated = triggerStore.updateStatus(triggerId, status);
          if (!updated) {
            sendJson(res, 404, { ok: false, error: "Trigger not found" });
            return;
          }
          sendJson(res, 200, { ok: true, trigger: updated, triggers: triggerStore.list() });
          return;
        }

        if (url.pathname === "/api/sync/outbox" && req.method === "GET") {
          try {
            const upstream = await fetch(`http://127.0.0.1:8787${url.pathname}${url.search}`);
            if (upstream.ok) {
              sendJson(res, upstream.status, await upstream.json());
              return;
            }
          } catch {
            // Wrangler dev not running; fall back to local trigger store
          }
          const ack = url.searchParams.get("ack") === "1";
          const pendingTriggers = ack ? triggerStore.ackQueued() : triggerStore.listQueued();
          sendJson(res, 200, {
            ok: true,
            fetched_at: new Date().toISOString(),
            pending_decisions: [],
            pending_messages: [],
            pending_queue_actions: [],
            pending_triggers: pendingTriggers,
            open_reminders: [],
          });
          return;
        }

        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), localOutboxQueuePlugin()],
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5174,
    proxy: {
      "/api": "http://127.0.0.1:8787",
    },
  },
});
