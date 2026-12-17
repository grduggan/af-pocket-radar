import { statusForChoice } from "../shared/outbox";
import type { OutboxQueueItem } from "../shared/types";

export interface RemoteQueueActionInput {
  slug: string;
  id: string;
  choice: string;
  bodyHash?: string;
}

export interface RemoteQueueActionOutcome {
  ok: boolean;
  statusCode: number;
  error?: string;
  nextStatus?: string;
  mutated: boolean;
  item?: OutboxQueueItem;
}

/**
 * Validates and resolves an off-Mac PWA queue action (Send Draft, Hold 3d, Skip, Copy + Open, etc.)
 * preserving fail-closed body_hash validation for gmail_draft Send Draft actions.
 */
export function evaluateRemoteQueueAction(
  item: OutboxQueueItem | undefined,
  input: RemoteQueueActionInput
): RemoteQueueActionOutcome {
  if (!item) {
    return {
      ok: false,
      statusCode: 404,
      error: `Queue item '${input.id}' not found for factory '${input.slug}'.`,
      mutated: false,
    };
  }

  if (input.choice === "Copy + Open") {
    return {
      ok: true,
      statusCode: 200,
      nextStatus: item.status,
      mutated: false,
      item,
    };
  }

  if (input.choice === "Send Draft") {
    if (item.channel !== "gmail_draft") {
      return {
        ok: false,
        statusCode: 400,
        error: "Send Draft is only valid for gmail_draft items.",
        mutated: false,
      };
    }
    const itemHash = (item.body_hash ?? "").trim();
    if (itemHash.length < 12) {
      return {
        ok: false,
        statusCode: 400,
        error: "Fail-closed: missing or short body_hash on queue item.",
        mutated: false,
      };
    }
    if (input.bodyHash !== undefined && input.bodyHash.trim() !== itemHash) {
      return {
        ok: false,
        statusCode: 409,
        error: "Fail-closed: body_hash mismatch between request and queue item.",
        mutated: false,
      };
    }
    const updated: OutboxQueueItem = { ...item, status: "send_queued" };
    return {
      ok: true,
      statusCode: 200,
      nextStatus: "send_queued",
      mutated: true,
      item: updated,
    };
  }

  const nextStatus = statusForChoice(input.choice);
  if (!nextStatus) {
    return {
      ok: false,
      statusCode: 400,
      error: `Unsupported queue action: ${input.choice}`,
      mutated: false,
    };
  }

  const updated: OutboxQueueItem = { ...item, status: nextStatus };
  return {
    ok: true,
    statusCode: 200,
    nextStatus,
    mutated: true,
    item: updated,
  };
}
