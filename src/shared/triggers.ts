import type { CompTierKey, RemoteTrigger, TriggerCommand, TriggerStatus } from "./types";

export const VALID_COMP_TIERS: readonly CompTierKey[] = [
  "T4_150_PLUS",
  "T3_115_149",
  "T2_90_114",
  "T1_75_89",
];

export const VALID_TRIGGER_COMMANDS: readonly TriggerCommand[] = [
  "run_rounds",
  "check_email",
  "scan_contract_ops",
  "run_factory_round",
  "audit_factory",
  "contract_ops_dispatch_live",
  "run_git_audit",
];

export const VALID_TRIGGER_STATUSES: readonly TriggerStatus[] = [
  "queued",
  "running",
  "completed",
  "failed",
];

export const STALE_TRIGGER_MS = 150_000;

export interface QuickReconAction {
  command: Exclude<TriggerCommand, "run_factory_round" | "audit_factory">;
  label: string;
  shortLabel: string;
}

export const QUICK_RECON_ACTIONS: readonly QuickReconAction[] = [
  { command: "run_rounds", label: "Run Rounds", shortLabel: "Rounds" },
  { command: "check_email", label: "Check Email", shortLabel: "Email" },
  { command: "scan_contract_ops", label: "Contract Ops", shortLabel: "Contracts" },
];

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

export type TriggerValidationResult =
  | { ok: true; command: TriggerCommand; factory?: string; comp_tier?: CompTierKey }
  | { ok: false; statusCode: number; error: string };

/**
 * Validates an incoming remote trigger request before queueing it in SQLite DO or local dev store.
 */
export function validateTriggerInput(input: {
  command?: unknown;
  factory?: unknown;
  comp_tier?: unknown;
}): TriggerValidationResult {
  const rawCommand = String(input.command ?? "").trim() as TriggerCommand;
  if (!VALID_TRIGGER_COMMANDS.includes(rawCommand)) {
    return {
      ok: false,
      statusCode: 400,
      error: `Unsupported trigger command: '${rawCommand || "(empty)"}'.`,
    };
  }

  const rawFactory =
    typeof input.factory === "string" ? input.factory.trim() : "";

  const rawTier =
    typeof input.comp_tier === "string" ? input.comp_tier.trim().toUpperCase() : "";
  if (rawTier && !VALID_COMP_TIERS.includes(rawTier as CompTierKey)) {
    return {
      ok: false,
      statusCode: 400,
      error: `Invalid comp_tier: '${rawTier}'.`,
    };
  }
  const compTier = rawTier ? (rawTier as CompTierKey) : undefined;

  if (rawCommand === "run_factory_round" || rawCommand === "audit_factory") {
    if (!rawFactory || !SLUG_RE.test(rawFactory)) {
      return {
        ok: false,
        statusCode: 400,
        error: `${rawCommand} requires a valid factory slug.`,
      };
    }
    return { ok: true, command: rawCommand, factory: rawFactory, ...(compTier ? { comp_tier: compTier } : {}) };
  }

  if (rawFactory && !SLUG_RE.test(rawFactory)) {
    return {
      ok: false,
      statusCode: 400,
      error: "Invalid factory slug.",
    };
  }

  return {
    ok: true,
    command: rawCommand,
    ...(rawFactory ? { factory: rawFactory } : {}),
    ...(compTier ? { comp_tier: compTier } : {}),
  };
}

export function isTriggerActive(trigger: Pick<RemoteTrigger, "status">): boolean {
  return trigger.status === "queued" || trigger.status === "running";
}

export function findActiveTrigger(
  triggers: readonly RemoteTrigger[],
  command: TriggerCommand,
  factory?: string,
  compTier?: CompTierKey | string
): RemoteTrigger | undefined {
  return triggers.find((t) => {
    if (!isTriggerActive(t)) return false;
    if (t.command !== command) return false;
    if (factory !== undefined && t.factory !== factory) return false;
    if (compTier !== undefined && String(t.comp_tier || "") !== String(compTier)) return false;
    return true;
  });
}

export function triggerCommandLabel(command: TriggerCommand): string {
  switch (command) {
    case "run_rounds":
      return "Run Rounds";
    case "check_email":
      return "Check Email";
    case "scan_contract_ops":
      return "Contract Ops";
    case "run_factory_round":
      return "Run Recon";
    case "audit_factory":
      return "Audit Studio";
    case "contract_ops_dispatch_live":
      return "Dispatch Wave";
    case "run_git_audit":
      return "Run Git Audit";
  }
}
