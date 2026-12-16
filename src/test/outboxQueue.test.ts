import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_SEND_GATE_PATH,
  executeQueueAction,
  loadFactoryQueue,
  loadQueuesForFactories,
  type ExecCommandInput,
} from "../local/outboxQueue";
import { countPendingQueueItems, resolveQueueChoices } from "../shared/outbox";
import type { OutboxQueueItem } from "../shared/types";

const tempDirs: string[] = [];

function makeTempFactoriesRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pocket-radar-queue-"));
  tempDirs.push(dir);
  return dir;
}

function writeQueueFile(root: string, slug: string, payload: unknown): string {
  const intake = path.join(root, slug, "intake");
  fs.mkdirSync(intake, { recursive: true });
  const filePath = path.join(intake, "outbox_queue.json");
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), "utf-8");
  return filePath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Pocket Radar Outbox Pill Queue", () => {
  it("loads queue items and falls back gracefully when a factory has no queue file", () => {
    const root = makeTempFactoriesRoot();
    const sample: OutboxQueueItem[] = [
      {
        id: "draft-1",
        factory: "getwork",
        target: "Acme Corp — Staff Eng",
        channel: "gmail_draft",
        attachment: "resume.pdf",
        body_hash: "abcdef1234567890",
        status: "pending",
      },
      {
        id: "li-1",
        factory: "getwork",
        target: "Beta Inc — Principal",
        channel: "linkedin",
        apply_url: "https://linkedin.com/jobs/view/123",
        clipboard_text: "Hello hiring team",
        status: "applied",
      },
    ];
    writeQueueFile(root, "getwork", sample);

    const queues = loadQueuesForFactories(["getwork", "home", "../escape"], {
      factoriesRoot: root,
    });
    expect(queues.getwork).toHaveLength(2);
    expect(queues.home).toEqual([]);
    expect(queues["../escape"]).toBeUndefined();
    expect(countPendingQueueItems(queues.getwork)).toBe(1);

    expect(resolveQueueChoices(sample[0])).toEqual(["Send Draft", "Hold 3d", "Skip"]);
    expect(resolveQueueChoices(sample[1])).toEqual(["Copy + Open", "Applied", "Link 404", "Skip"]);
    expect(resolveQueueChoices({ channel: "hn" })).toEqual([
      "Copy + Open",
      "Applied",
      "Link 404",
      "Skip",
    ]);
  });

  it("updates status atomically in outbox_queue.json and appends timestamped radar_actions.log", () => {
    const root = makeTempFactoriesRoot();
    const queuePath = writeQueueFile(root, "getwork", {
      items: [
        {
          id: "hn-1",
          factory: "getwork",
          target: "HN Who's Hiring",
          channel: "hn",
          apply_url: "https://news.ycombinator.com/item?id=1",
          clipboard_text: "Cover note",
          status: "pending",
        },
        {
          id: "draft-2",
          factory: "getwork",
          target: "Gamma Labs",
          channel: "gmail_draft",
          body_hash: "1234567890abcdef",
          status: "pending",
        },
      ],
    });

    const fixedNow = () => new Date("2026-12-16T12:00:00.000Z");
    const r1 = executeQueueAction(
      { slug: "getwork", id: "hn-1", choice: "Applied" },
      { factoriesRoot: root, now: fixedNow }
    );
    expect(r1.ok).toBe(true);
    expect(r1.item?.status).toBe("applied");

    const r2 = executeQueueAction(
      { slug: "getwork", id: "draft-2", choice: "Hold 3d" },
      { factoriesRoot: root, now: fixedNow }
    );
    expect(r2.ok).toBe(true);
    expect(r2.item?.status).toBe("held_3d");

    const saved = JSON.parse(fs.readFileSync(queuePath, "utf-8")) as { items: OutboxQueueItem[] };
    expect(saved.items.map((i) => i.status)).toEqual(["applied", "held_3d"]);
    expect(countPendingQueueItems(loadFactoryQueue("getwork", { factoriesRoot: root }))).toBe(0);

    const logText = fs.readFileSync(path.join(root, "getwork", "intake", "radar_actions.log"), "utf-8");
    expect(logText).toContain('[2026-12-16T12:00:00.000Z] factory=getwork id=hn-1 choice="Applied" status=applied');
    expect(logText).toContain('[2026-12-16T12:00:00.000Z] factory=getwork id=draft-2 choice="Hold 3d" status=held_3d');
  });

  it("runs pbcopy and open for Copy + Open without sending emails", () => {
    const root = makeTempFactoriesRoot();
    writeQueueFile(root, "getwork", [
      {
        id: "li-9",
        factory: "getwork",
        target: "Delta AI",
        channel: "linkedin",
        apply_url: "https://www.linkedin.com/jobs/view/999",
        clipboard_text: "Tailored intro text",
        status: "pending",
      },
    ]);

    const calls: ExecCommandInput[] = [];
    const res = executeQueueAction(
      { slug: "getwork", id: "li-9", choice: "Copy + Open" },
      {
        factoriesRoot: root,
        execRunner: (input) => {
          calls.push(input);
          return { status: 0, stdout: "", stderr: "" };
        },
      }
    );

    expect(res.ok).toBe(true);
    expect(calls).toEqual([
      { cmd: "pbcopy", args: [], input: "Tailored intro text" },
      { cmd: "open", args: ["https://www.linkedin.com/jobs/view/999"] },
    ]);
  });

  it("fails closed on Send Draft hash mismatch and verifies dry-run send_gate.py args", () => {
    const root = makeTempFactoriesRoot();
    writeQueueFile(root, "getwork", [
      {
        id: "r800123",
        factory: "getwork",
        target: "Hiring Manager",
        channel: "gmail_draft",
        body_hash: "a1b2c3d4e5f60011",
        status: "pending",
      },
      {
        id: "r800short",
        factory: "getwork",
        target: "Short Hash",
        channel: "gmail_draft",
        body_hash: "abc",
        status: "pending",
      },
    ]);

    const mismatch = executeQueueAction(
      {
        slug: "getwork",
        id: "r800123",
        choice: "Send Draft",
        bodyHash: "deadbeef00000000",
        dryRun: true,
      },
      { factoriesRoot: root }
    );
    expect(mismatch.ok).toBe(false);
    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.error).toContain("hash mismatch");

    const shortHash = executeQueueAction(
      { slug: "getwork", id: "r800short", choice: "Send Draft", dryRun: true },
      { factoriesRoot: root }
    );
    expect(shortHash.ok).toBe(false);
    expect(shortHash.statusCode).toBe(400);

    const dry = executeQueueAction(
      {
        slug: "getwork",
        id: "r800123",
        choice: "Send Draft",
        bodyHash: "a1b2c3d4e5f60011",
        dryRun: true,
      },
      { factoriesRoot: root }
    );
    expect(dry.ok).toBe(true);
    expect(dry.dryRun).toBe(true);
    expect(dry.commands).toEqual([
      [
        "python3",
        DEFAULT_SEND_GATE_PATH,
        "approve",
        "r800123",
        "--by",
        "ME",
        "--hash",
        "a1b2c3d4e5f60011",
        "--evidence",
        "pocket-radar:1-tap-send",
      ],
      ["python3", DEFAULT_SEND_GATE_PATH, "send", "r800123"],
    ]);

    // If send_gate.py approve fails, send must NOT be invoked and status stays pending
    const gateCalls: ExecCommandInput[] = [];
    const gateFail = executeQueueAction(
      {
        slug: "getwork",
        id: "r800123",
        choice: "Send Draft",
        bodyHash: "a1b2c3d4e5f60011",
      },
      {
        factoriesRoot: root,
        execRunner: (input) => {
          gateCalls.push(input);
          return { status: 1, stdout: "", stderr: "refusing: hash does not match the live draft" };
        },
      }
    );
    expect(gateFail.ok).toBe(false);
    expect(gateFail.statusCode).toBe(409);
    expect(gateCalls).toHaveLength(1);
    expect(loadFactoryQueue("getwork", { factoriesRoot: root })[0].status).toBe("pending");
  });
});
