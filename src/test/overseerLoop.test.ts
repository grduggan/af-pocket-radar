import { describe, expect, it } from "vitest";
import type { LastRunRecord, PocketSnapshot, QueuedPrompt } from "../shared/types";

describe("Overseer Loop types", () => {
  it("supports optional last_run on PocketSnapshot", () => {
    const lastRun: LastRunRecord = {
      timestamp: "2026-12-17T03:00:00Z",
      relative_ts: "2m ago",
      workspace: "core",
      objective: "Implement overseer loop",
      status: "PASS",
      tests_passed: "75 passed",
      report_name: "OVERSEER_LOOP_UPGRADE_20261217_030000.md",
      summary_lines: ["All checks green"],
    };
    const snapshot: PocketSnapshot = {
      schema_version: "1.0",
      generated_at: "2026-12-17T03:02:00Z",
      counts: {
        factories_total: 9,
        hard_gates: 0,
        in_flight: 0,
        ready_for_me: 0,
        steady: 9,
        active_leases: 0,
        dirty_repos: 0,
      },
      factories: [],
      bulletin: [],
      calendar: [],
      completed: [],
      last_run: lastRun,
    };
    expect(snapshot.last_run?.status).toBe("PASS");
    expect(snapshot.last_run?.report_name).toContain("OVERSEER_LOOP_UPGRADE");
  });

  it("supports QueuedPrompt records for handoff outbox", () => {
    const prompt: QueuedPrompt = {
      id: "prm-123",
      workspace: "contract-ops",
      prompt: "Execute batch 02 recon",
      source: "pocket-radar",
      status: "queued",
      created_at: "2026-12-17T03:02:00Z",
    };
    expect(prompt.status).toBe("queued");
    expect(prompt.workspace).toBe("contract-ops");
  });
});
