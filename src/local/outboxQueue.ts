import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { statusForChoice } from "../shared/outbox";
import type { OutboxQueueItem } from "../shared/types";

export const DEFAULT_FACTORIES_ROOT =
  process.env.FACTORIES_ROOT?.trim() || path.resolve(process.cwd(), "FACTORIES");
export const DEFAULT_SEND_GATE_PATH =
  process.env.SEND_GATE_PATH?.trim() || path.resolve(process.cwd(), "core/bin/send_gate.py");

const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/;
const ID_RE = /^[A-Za-z0-9_:-]+$/;

export interface ExecCommandInput {
  cmd: string;
  args: string[];
  input?: string;
}

export interface ExecCommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

export type ExecRunner = (params: ExecCommandInput) => ExecCommandResult;

export interface QueueEngineOptions {
  factoriesRoot?: string;
  sendGatePath?: string;
  execRunner?: ExecRunner;
  now?: () => Date;
}

export interface QueueActionRequest {
  slug: string;
  id: string;
  choice: string;
  bodyHash?: string;
  dryRun?: boolean;
}

export interface QueueActionResult {
  ok: boolean;
  statusCode: number;
  error?: string;
  item?: OutboxQueueItem;
  items?: OutboxQueueItem[];
  dryRun?: boolean;
  commands?: string[][];
}

export function defaultExecRunner({ cmd, args, input }: ExecCommandInput): ExecCommandResult {
  const res = spawnSync(cmd, args, {
    input,
    encoding: "utf-8",
    timeout: 30_000,
  });
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? (res.error ? res.error.message : ""),
  };
}

export function isValidSlug(slug: string): boolean {
  return SLUG_RE.test(slug);
}

function intakeDir(slug: string, factoriesRoot: string): string {
  if (!isValidSlug(slug)) {
    throw new Error(`Invalid factory slug: ${slug}`);
  }
  return path.join(factoriesRoot, slug, "intake");
}

function queueFilePath(slug: string, factoriesRoot: string): string {
  return path.join(intakeDir(slug, factoriesRoot), "outbox_queue.json");
}

function actionLogPath(slug: string, factoriesRoot: string): string {
  return path.join(intakeDir(slug, factoriesRoot), "radar_actions.log");
}

function readRawQueue(filePath: string): { items: OutboxQueueItem[]; wrapped: boolean } {
  if (!fs.existsSync(filePath)) {
    return { items: [], wrapped: false };
  }
  const raw = fs.readFileSync(filePath, "utf-8");
  const parsed = JSON.parse(raw) as unknown;
  if (Array.isArray(parsed)) {
    return { items: parsed as OutboxQueueItem[], wrapped: false };
  }
  if (parsed && typeof parsed === "object" && Array.isArray((parsed as { items?: unknown }).items)) {
    return { items: (parsed as { items: OutboxQueueItem[] }).items, wrapped: true };
  }
  return { items: [], wrapped: false };
}

function writeAtomicJson(filePath: string, payload: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, "utf-8");
  fs.renameSync(tmpPath, filePath);
}

export function appendActionLog(
  slug: string,
  itemId: string,
  choice: string,
  detail: string,
  options: QueueEngineOptions = {}
): void {
  const factoriesRoot = options.factoriesRoot ?? DEFAULT_FACTORIES_ROOT;
  const logPath = actionLogPath(slug, factoriesRoot);
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const ts = (options.now ? options.now() : new Date()).toISOString();
  const safeDetail = detail.replace(/[\r\n]+/g, " ").trim();
  const line = `[${ts}] factory=${slug} id=${itemId} choice=${JSON.stringify(choice)} ${safeDetail}\n`;
  fs.appendFileSync(logPath, line, "utf-8");
}

export function loadFactoryQueue(slug: string, options: QueueEngineOptions = {}): OutboxQueueItem[] {
  if (!isValidSlug(slug)) return [];
  const factoriesRoot = options.factoriesRoot ?? DEFAULT_FACTORIES_ROOT;
  const filePath = queueFilePath(slug, factoriesRoot);
  try {
    return readRawQueue(filePath).items;
  } catch {
    return [];
  }
}

export function loadQueuesForFactories(
  slugs: readonly string[],
  options: QueueEngineOptions = {}
): Record<string, OutboxQueueItem[]> {
  const out: Record<string, OutboxQueueItem[]> = {};
  for (const slug of slugs) {
    if (isValidSlug(slug)) {
      out[slug] = loadFactoryQueue(slug, options);
    }
  }
  return out;
}

export function updateQueueItemStatus(
  slug: string,
  itemId: string,
  newStatus: string,
  options: QueueEngineOptions = {}
): { items: OutboxQueueItem[]; updated: OutboxQueueItem } | null {
  const factoriesRoot = options.factoriesRoot ?? DEFAULT_FACTORIES_ROOT;
  const filePath = queueFilePath(slug, factoriesRoot);
  const { items, wrapped } = readRawQueue(filePath);
  const idx = items.findIndex((it) => it.id === itemId);
  if (idx === -1) return null;
  const updated: OutboxQueueItem = { ...items[idx], status: newStatus };
  const nextItems = items.slice();
  nextItems[idx] = updated;
  writeAtomicJson(filePath, wrapped ? { items: nextItems } : nextItems);
  return { items: nextItems, updated };
}

function isSafeHttpUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  try {
    const u = new URL(rawUrl);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function executeQueueAction(
  req: QueueActionRequest,
  options: QueueEngineOptions = {}
): QueueActionResult {
  const factoriesRoot = options.factoriesRoot ?? DEFAULT_FACTORIES_ROOT;
  const sendGatePath = options.sendGatePath ?? DEFAULT_SEND_GATE_PATH;
  const run = options.execRunner ?? defaultExecRunner;

  if (!isValidSlug(req.slug)) {
    return { ok: false, statusCode: 400, error: "Invalid factory slug." };
  }
  if (!req.id || !ID_RE.test(req.id)) {
    return { ok: false, statusCode: 400, error: "Invalid queue item id." };
  }

  const items = loadFactoryQueue(req.slug, options);
  const item = items.find((it) => it.id === req.id);
  if (!item) {
    return { ok: false, statusCode: 404, error: `Queue item '${req.id}' not found.` };
  }

  if (req.choice === "Copy + Open") {
    const clipText = item.clipboard_text ?? "";
    const pbRes = run({ cmd: "pbcopy", args: [], input: clipText });
    if (pbRes.status !== 0) {
      return {
        ok: false,
        statusCode: 500,
        error: `pbcopy failed: ${pbRes.stderr || "unknown error"}`.trim(),
      };
    }

    if (item.apply_url) {
      if (!isSafeHttpUrl(item.apply_url)) {
        return { ok: false, statusCode: 400, error: "Refusing non-HTTP(S) apply_url." };
      }
      const openRes = run({ cmd: "open", args: [item.apply_url] });
      if (openRes.status !== 0) {
        return {
          ok: false,
          statusCode: 500,
          error: `open failed: ${openRes.stderr || "unknown error"}`.trim(),
        };
      }
    }

    appendActionLog(
      req.slug,
      item.id,
      req.choice,
      `copied_chars=${clipText.length} url=${item.apply_url ?? "(none)"}`,
      options
    );
    return { ok: true, statusCode: 200, item, items };
  }

  if (req.choice === "Send Draft") {
    if (item.channel !== "gmail_draft") {
      return { ok: false, statusCode: 400, error: "Send Draft is only valid for gmail_draft items." };
    }
    const itemHash = (item.body_hash ?? "").trim();
    if (itemHash.length < 12) {
      return {
        ok: false,
        statusCode: 400,
        error: "Fail-closed: missing or short body_hash on queue item.",
      };
    }
    if (req.bodyHash !== undefined && req.bodyHash.trim() !== itemHash) {
      return {
        ok: false,
        statusCode: 409,
        error: "Fail-closed: body_hash mismatch between request and queue item.",
      };
    }

    const approveCmd = [
      "python3",
      sendGatePath,
      "approve",
      item.id,
      "--by",
      "ME",
      "--hash",
      itemHash,
      "--evidence",
      "pocket-radar:1-tap-send",
    ];
    const sendCmd = ["python3", sendGatePath, "send", item.id];

    if (req.dryRun) {
      return {
        ok: true,
        statusCode: 200,
        item,
        items,
        dryRun: true,
        commands: [approveCmd, sendCmd],
      };
    }

    const approveRes = run({ cmd: approveCmd[0], args: approveCmd.slice(1) });
    if (approveRes.status !== 0) {
      return {
        ok: false,
        statusCode: 409,
        error: `Fail-closed send_gate approve failed: ${(approveRes.stderr || approveRes.stdout).trim()}`,
      };
    }

    const sendRes = run({ cmd: sendCmd[0], args: sendCmd.slice(1) });
    if (sendRes.status !== 0) {
      return {
        ok: false,
        statusCode: 502,
        error: `send_gate send failed: ${(sendRes.stderr || sendRes.stdout).trim()}`,
      };
    }

    const updatedRes = updateQueueItemStatus(req.slug, item.id, "sent", { ...options, factoriesRoot });
    appendActionLog(req.slug, item.id, req.choice, `status=sent hash=${itemHash.slice(0, 12)}`, options);
    return {
      ok: true,
      statusCode: 200,
      item: updatedRes?.updated ?? { ...item, status: "sent" },
      items: updatedRes?.items ?? items,
    };
  }

  const nextStatus = statusForChoice(req.choice);
  if (!nextStatus) {
    return { ok: false, statusCode: 400, error: `Unsupported queue action: ${req.choice}` };
  }

  const updatedRes = updateQueueItemStatus(req.slug, item.id, nextStatus, {
    ...options,
    factoriesRoot,
  });
  if (!updatedRes) {
    return { ok: false, statusCode: 404, error: `Queue item '${req.id}' not found.` };
  }
  appendActionLog(req.slug, item.id, req.choice, `status=${nextStatus}`, options);
  return {
    ok: true,
    statusCode: 200,
    item: updatedRes.updated,
    items: updatedRes.items,
  };
}
