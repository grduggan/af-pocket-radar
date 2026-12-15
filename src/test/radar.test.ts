import { describe, expect, it } from "vitest";
import { defaultEmptySnapshot } from "../shared/defaults";
import { factoryAccent, factoryBadge, resolveTileStatus } from "../shared/factoryPalette";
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

  it("resolves Monopoly factory badges, hex accents, and live traffic-light status orbs", () => {
    expect(factoryBadge({ badge: "💜" })).toBe("💜");
    expect(factoryBadge({})).toBe("⬜");
    expect(factoryAccent({ badge: "💜", accent: "#c084fc" })).toBe("#c084fc");
    expect(factoryAccent({ badge: "🟪" })).toBe("#a855f7");
    expect(factoryAccent({ badge: "🟪", accent: "not-a-hex" })).toBe("#a855f7");
    expect(factoryAccent({})).toBe("#34d399");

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
});
