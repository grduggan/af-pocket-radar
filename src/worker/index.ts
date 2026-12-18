import {
  clearSessionCookie,
  createSessionCookie,
  resolveAuth,
  timingSafeStringEqual,
  type AuthEnv,
} from "./auth";
import { PocketRadarDO } from "./radar-do";

export { PocketRadarDO };

export interface Env extends AuthEnv {
  ASSETS: Fetcher;
  POCKET_RADAR: DurableObjectNamespace<PocketRadarDO>;
  APP_NAME?: string;
  AI?: {
    run: (model: string, input: unknown) => Promise<{ response?: string }>;
  };
}

function json(data: unknown, status = 200, extraHeaders?: HeadersInit): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  if (extraHeaders) {
    new Headers(extraHeaders).forEach((v, k) => headers.set(k, v));
  }
  return new Response(JSON.stringify(data), { status, headers });
}

function getHubStub(env: Env): DurableObjectStub<PocketRadarDO> {
  const id = env.POCKET_RADAR.idFromName("home-radar-primary");
  return env.POCKET_RADAR.get(id);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const isHttps = url.protocol === "https:";

    if (url.pathname === "/api/health") {
      return json({
        ok: true,
        app: env.APP_NAME ?? "Pocket Radar",
        ai_enabled: Boolean(env.AI),
        timestamp: new Date().toISOString(),
      });
    }

    if (url.pathname === "/api/auth/status" && request.method === "GET") {
      const auth = await resolveAuth(request, env);
      return json({
        authenticated: auth.authenticated,
        mode: auth.mode,
        userLabel: auth.userLabel,
      });
    }

    if (url.pathname === "/api/auth/login" && request.method === "POST") {
      const configured = env.RADAR_ACCESS_CODE?.trim().toLowerCase();
      if (!configured) {
        return json({ error: "Passcode login is not configured on this deployment." }, 400);
      }
      const body = (await request.json().catch(() => ({}))) as { passcode?: string };
      const attempt = String(body.passcode ?? "").trim().toLowerCase();
      if (!attempt || !(await timingSafeStringEqual(attempt, configured))) {
        return json({ error: "Invalid passcode." }, 401);
      }
      const cookie = await createSessionCookie(configured, isHttps);
      return json({ ok: true }, 200, { "Set-Cookie": cookie });
    }

    if (url.pathname === "/api/auth/logout" && request.method === "POST") {
      return json({ ok: true }, 200, { "Set-Cookie": clearSessionCookie(isHttps) });
    }

    if (url.pathname.startsWith("/api/")) {
      const auth = await resolveAuth(request, env);
      if (!auth.authenticated) {
        return json(
          {
            error:
              auth.mode === "unconfigured-closed"
                ? "Pocket Radar is locked until RADAR_ACCESS_CODE or Cloudflare Access is provisioned."
                : "Authentication required.",
            mode: auth.mode,
          },
          401
        );
      }

      if (url.pathname === "/api/deal-reply/rewrite" && request.method === "POST") {
        if (!env.AI) {
          return json({ ok: false, error: "ai_unavailable" }, 503);
        }
        const body = (await request.json().catch(() => ({}))) as {
          reply_text?: unknown;
          company?: unknown;
          role?: unknown;
        };
        const replyText = typeof body.reply_text === "string" ? body.reply_text.trim() : "";
        if (!replyText) {
          return json({ ok: false, error: "reply_text is required." }, 400);
        }
        const company = typeof body.company === "string" ? body.company.trim() : "";
        const role = typeof body.role === "string" ? body.role.trim() : "";
        try {
          const aiRes = await env.AI.run("@cf/meta/llama-3.1-8b-instruct", {
            messages: [
              {
                role: "system",
                content:
                  "Rewrite this executive contract reply for clarity and brevity (under 90 words). Preserve all facts, rates, and commitments. Output ONLY the rewritten reply text.",
              },
              {
                role: "user",
                content: `${company || role ? `Context: ${company} ${role}\n` : ""}Draft:\n${replyText}`,
              },
            ],
            max_tokens: 220,
          });
          const rewritten = String(aiRes?.response ?? "").trim();
          if (!rewritten) {
            return json({ ok: false, error: "empty_ai_response" }, 502);
          }
          return json({ ok: true, rewritten });
        } catch {
          return json({ ok: false, error: "ai_rewrite_failed" }, 502);
        }
      }

      const subPath = url.pathname.slice("/api".length);
      const stub = getHubStub(env);
      const doUrl = new URL(`https://pocket-radar.internal${subPath}${url.search}`);
      const proxied = new Request(doUrl.toString(), {
        method: request.method,
        headers: { "Content-Type": request.headers.get("Content-Type") ?? "application/json" },
        body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
      });
      return stub.fetch(proxied);
    }

    return env.ASSETS.fetch(request);
  },
};
