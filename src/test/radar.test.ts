import { describe, expect, it } from "vitest";
import { defaultEmptySnapshot } from "../shared/defaults";
import { campusTheme, factoryBadge, resolveTileStatus } from "../shared/factoryPalette";
import { createSessionCookie, resolveAuth, verifySessionToken } from "../worker/auth";

describe("Pocket Radar Auth (Fail-Closed Production Boundary)", () => {
  it("fails closed on non-localhost hosts when no auth secrets are configured", async () => {
    const req = new Request("https://af-pocket-radar.unclesquatch.workers.dev/api/state");
    const ctx = await resolveAuth(req, {});
    expect(ctx.authenticated).toBe(false);
    expect(ctx.mode).toBe("unconfigured-closed");
  });

  it("allows open-local ONLY on localhost when unconfigured", async () => {
    const req = new Request("http://127.0.0.1:8787/api/state");
    const ctx = await resolveAuth(req, {});
    expect(ctx.authenticated).toBe(true);
    expect(ctx.mode).toBe("open-local");
  });

  it("authenticates case-insensitive passcode via Bearer and HttpOnly session cookie", async () => {
    const env = { RADAR_ACCESS_CODE: "Squatch-Pilot-42" };
    const badReq = new Request("https://af-pocket-radar.unclesquatch.workers.dev/api/state");
    expect((await resolveAuth(badReq, env)).authenticated).toBe(false);

    const bearerReq = new Request("https://af-pocket-radar.unclesquatch.workers.dev/api/state", {
      headers: { Authorization: "Bearer squatch-pilot-42" },
    });
    const bearerAuth = await resolveAuth(bearerReq, env);
    expect(bearerAuth.authenticated).toBe(true);
    expect(bearerAuth.mode).toBe("passcode");

    const setCookie = await createSessionCookie("squatch-pilot-42", true);
    const cookieVal = setCookie.split(";")[0].split("=")[1];
    expect(await verifySessionToken(cookieVal, "squatch-pilot-42")).toBe(true);

    const cookieReq = new Request("https://af-pocket-radar.unclesquatch.workers.dev/api/state", {
      headers: { Cookie: `pr_session=${cookieVal}` },
    });
    expect((await resolveAuth(cookieReq, env)).authenticated).toBe(true);
  });

  it("authenticates Home Vault sync token via Bearer", async () => {
    const env = { RADAR_SYNC_TOKEN: "sync-secret-xyz", RADAR_ACCESS_CODE: "pilot-1" };
    const req = new Request("https://af-pocket-radar.unclesquatch.workers.dev/api/sync/snapshot", {
      headers: { Authorization: "Bearer sync-secret-xyz" },
    });
    const ctx = await resolveAuth(req, env);
    expect(ctx.authenticated).toBe(true);
    expect(ctx.mode).toBe("sync-token");
    expect(ctx.canSync).toBe(true);
  });

  it("initializes an empty zero-PII starter snapshot cleanly", () => {
    const snap = defaultEmptySnapshot();
    expect(snap.factories).toEqual([]);
    expect(snap.bulletin).toEqual([]);
    expect(snap.completed).toEqual([]);
  });

  it("resolves semantic factory emojis, calm campus themes, and live traffic-light status orbs", () => {
    expect(factoryBadge({ badge: "🛻" })).toBe("🛻");
    expect(factoryBadge({})).toBe("⚙️");

    expect(campusTheme("home")).toMatchObject({ highlight: "#38bdf8" });
    expect(campusTheme("enterprise")).toMatchObject({
      barIdle: "#6d28d9",
      highlight: "#a855f7",
    });

    expect(resolveTileStatus({ level: "critical" }, 2)).toMatchObject({
      orb: "🔴",
      label: "2 Action",
      tone: "critical",
    });
    expect(resolveTileStatus({ level: "ready" }, 1)).toMatchObject({
      orb: "🟡",
      label: "1 Open",
      tone: "ready",
    });
    expect(resolveTileStatus({ level: "critical" }, 0)).toMatchObject({
      orb: "🟢",
      label: "Clear",
      tone: "clear",
    });
  });

  it("supports 4-tier comp_tier and duplicate_send_blocked on PasteCard", () => {
    const card: import("../shared/types").PasteCard = {
      id: "t4-card",
      title: "Acme — Principal AI",
      company: "Acme",
      role: "Principal AI",
      url: "https://example.com",
      paste_pitch: "Hello",
      status: "HOT",
      comp_tier: "T4_150_PLUS",
      comp_tier_label: "$150+/hr",
      duplicate_send_blocked: true,
    };
    expect(card.comp_tier).toBe("T4_150_PLUS");
    expect(card.duplicate_send_blocked).toBe(true);
  });
});
