import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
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
  return {
    name: "local-outbox-queue",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url ?? "";
        const url = new URL(rawUrl, "http://127.0.0.1");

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
