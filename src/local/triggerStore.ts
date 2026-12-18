import crypto from "node:crypto";
import { validateTriggerInput } from "../shared/triggers";
import type { RemoteTrigger, TriggerStatus } from "../shared/types";

export interface EnqueueTriggerResult {
  ok: boolean;
  statusCode: number;
  trigger?: RemoteTrigger;
  triggers: RemoteTrigger[];
  error?: string;
}

export class LocalTriggerStore {
  private readonly triggers: RemoteTrigger[] = [];

  enqueue(input: { command?: unknown; factory?: unknown; comp_tier?: unknown }): EnqueueTriggerResult {
    const validated = validateTriggerInput(input);
    if (!validated.ok) {
      return {
        ok: false,
        statusCode: validated.statusCode,
        error: validated.error,
        triggers: this.list(),
      };
    }

    const trigger: RemoteTrigger = {
      id: `trg-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
      command: validated.command,
      ...(validated.factory ? { factory: validated.factory } : {}),
      ...(validated.comp_tier ? { comp_tier: validated.comp_tier } : {}),
      status: "queued",
      requested_at: new Date().toISOString(),
    };
    this.triggers.unshift(trigger);
    if (this.triggers.length > 40) {
      this.triggers.length = 40;
    }

    return {
      ok: true,
      statusCode: 201,
      trigger,
      triggers: this.list(),
    };
  }

  list(): RemoteTrigger[] {
    return [...this.triggers];
  }

  listQueued(): RemoteTrigger[] {
    return this.triggers
      .filter((t) => t.status === "queued")
      .slice()
      .reverse();
  }

  ackQueued(): RemoteTrigger[] {
    const queued = this.listQueued();
    for (const t of this.triggers) {
      if (t.status === "queued") {
        t.status = "running";
      }
    }
    return queued;
  }

  updateStatus(id: string, status: TriggerStatus, resultSummary?: string): RemoteTrigger | null {
    const found = this.triggers.find((t) => t.id === id);
    if (!found) return null;
    found.status = status;
    if (resultSummary !== undefined) {
      found.result_summary = resultSummary;
    }
    return { ...found };
  }
}
