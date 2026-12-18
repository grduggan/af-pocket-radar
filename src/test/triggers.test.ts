import { describe, expect, it } from "vitest";
import { LocalTriggerStore } from "../local/triggerStore";
import { statusForChoice } from "../shared/outbox";
import {
  findActiveTrigger,
  isTriggerActive,
  validateTriggerInput,
} from "../shared/triggers";

describe("Remote Triggers Validation & Outbox Queue", () => {
  it("validates global and factory-scoped trigger commands", () => {
    expect(validateTriggerInput({ command: "run_rounds" })).toEqual({
      ok: true,
      command: "run_rounds",
    });
    expect(validateTriggerInput({ command: "check_email" })).toEqual({
      ok: true,
      command: "check_email",
    });
    expect(validateTriggerInput({ command: "scan_contract_ops" })).toEqual({
      ok: true,
      command: "scan_contract_ops",
    });
    expect(
      validateTriggerInput({ command: "run_factory_round", factory: "app-foundry" })
    ).toEqual({
      ok: true,
      command: "run_factory_round",
      factory: "app-foundry",
    });

    // Missing factory for run_factory_round -> 400
    expect(validateTriggerInput({ command: "run_factory_round" })).toMatchObject({
      ok: false,
      statusCode: 400,
    });
    // Invalid command -> 400
    expect(validateTriggerInput({ command: "rm_rf" })).toMatchObject({
      ok: false,
      statusCode: 400,
    });
    // Path traversal slug -> 400
    expect(
      validateTriggerInput({ command: "run_factory_round", factory: "../etc" })
    ).toMatchObject({
      ok: false,
      statusCode: 400,
    });
  });

  it("queues triggers, exposes them in outbox, and transitions queued -> running on ack", () => {
    const store = new LocalTriggerStore();
    const res1 = store.enqueue({ command: "run_rounds" });
    expect(res1.ok).toBe(true);
    expect(res1.statusCode).toBe(201);
    expect(res1.trigger?.status).toBe("queued");

    const res2 = store.enqueue({
      command: "run_factory_round",
      factory: "getwork",
    });
    expect(res2.ok).toBe(true);
    expect(res2.trigger?.factory).toBe("getwork");

    expect(store.listQueued()).toHaveLength(2);
    expect(findActiveTrigger(store.list(), "run_rounds")?.id).toBe(res1.trigger?.id);
    expect(findActiveTrigger(store.list(), "run_factory_round", "getwork")?.id).toBe(
      res2.trigger?.id
    );

    const acked = store.ackQueued();
    expect(acked).toHaveLength(2);
    expect(store.listQueued()).toHaveLength(0);
    expect(store.list().every((t) => t.status === "running")).toBe(true);
    expect(isTriggerActive(store.list()[0])).toBe(true);

    store.updateStatus(res1.trigger!.id, "completed");
    expect(findActiveTrigger(store.list(), "run_rounds")).toBeUndefined();
  });

  it("supports terminal failed trigger status and STALE_TRIGGER_MS 150s guard", async () => {
    const { VALID_TRIGGER_STATUSES, STALE_TRIGGER_MS } = await import("../shared/triggers");
    expect(VALID_TRIGGER_STATUSES).toContain("failed");
    expect(STALE_TRIGGER_MS).toBe(150_000);
    expect(isTriggerActive({ status: "failed" })).toBe(false);
    expect(isTriggerActive({ status: "completed" })).toBe(false);
    expect(isTriggerActive({ status: "running" })).toBe(true);
    expect(isTriggerActive({ status: "queued" })).toBe(true);
  });

  it("validates contract_ops_dispatch_live trigger and Mark Applied pill status", () => {
    expect(
      validateTriggerInput({
        command: "contract_ops_dispatch_live",
        factory: "contract-ops",
      })
    ).toEqual({
      ok: true,
      command: "contract_ops_dispatch_live",
      factory: "contract-ops",
    });
    expect(statusForChoice("Mark Applied")).toBe("applied");
  });

  it("validates comp_tier on scan_contract_ops triggers and stores result_summary", () => {
    expect(
      validateTriggerInput({
        command: "scan_contract_ops",
        factory: "contract-ops",
        comp_tier: "T4_150_PLUS",
      })
    ).toEqual({
      ok: true,
      command: "scan_contract_ops",
      factory: "contract-ops",
      comp_tier: "T4_150_PLUS",
    });

    expect(
      validateTriggerInput({
        command: "scan_contract_ops",
        comp_tier: "INVALID_TIER",
      })
    ).toMatchObject({ ok: false, statusCode: 400 });

    const store = new LocalTriggerStore();
    const res = store.enqueue({
      command: "scan_contract_ops",
      factory: "contract-ops",
      comp_tier: "T3_115_149",
    });
    expect(res.ok).toBe(true);
    expect(res.trigger?.comp_tier).toBe("T3_115_149");
    expect(findActiveTrigger(store.list(), "scan_contract_ops", "contract-ops", "T3_115_149")?.id).toBe(
      res.trigger?.id
    );
    expect(findActiveTrigger(store.list(), "scan_contract_ops", "contract-ops", "T4_150_PLUS")).toBeUndefined();

    const updated = store.updateStatus(res.trigger!.id, "completed", "+2 leads");
    expect(updated?.result_summary).toBe("+2 leads");
  });
});
