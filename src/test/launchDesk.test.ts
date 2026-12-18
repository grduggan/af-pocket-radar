import { describe, expect, it } from "vitest";
import {
  applyLaunchDeskDone,
  applyLaunchDeskPrefill,
  countOpenLaunchItems,
  formatPlatformLabel,
  isLaunchItemDone,
  mergeLaunchDeskEvents,
} from "../shared/launchDesk";
import type { LaunchDeskItem } from "../shared/types";

const SAMPLE_ITEMS: LaunchDeskItem[] = [
  {
    id: "hn-ollama-wave-pacer",
    platform: "hn",
    repo: "ollama-wave-pacer",
    submit_url: "https://news.ycombinator.com/submit",
    title: "Show HN: Ollama-Wave-Pacer",
    url: "https://github.com/grduggan/ollama-wave-pacer",
    copy_text: "Author comment context.",
    status: "open",
    turn_state: "NEXT",
  },
  {
    id: "li-pocket-radar",
    platform: "linkedin",
    repo: "af-pocket-radar",
    submit_url: "https://www.linkedin.com/feed/?shareActive=true",
    title: "Pocket Radar Architecture",
    url: "https://github.com/grduggan/af-pocket-radar",
    copy_text: "LinkedIn post body #CloudflareWorkers",
    status: "open",
    turn_state: "NEXT",
  },
  {
    id: "reddit-ollama-wave-pacer",
    platform: "reddit",
    repo: "ollama-wave-pacer",
    submit_url: "https://www.reddit.com/r/LocalLLaMA/submit",
    title: "Ollama-Wave-Pacer technical breakdown",
    url: "https://github.com/grduggan/ollama-wave-pacer",
    copy_text: "Reddit breakdown.",
    status: "open",
    turn_state: "NEXT",
  },
];

describe("launchDesk helpers", () => {
  it("formats platform labels cleanly", () => {
    expect(formatPlatformLabel("hn")).toBe("HN");
    expect(formatPlatformLabel("linkedin")).toBe("LinkedIn");
    expect(formatPlatformLabel("reddit")).toBe("Reddit");
  });

  it("counts open items and transitions NEXT -> DONE -> NEXT", () => {
    expect(countOpenLaunchItems(SAMPLE_ITEMS)).toBe(3);

    const afterDone = applyLaunchDeskDone(
      SAMPLE_ITEMS,
      "hn-ollama-wave-pacer",
      "2026-12-18T20:00:00Z"
    );
    expect(countOpenLaunchItems(afterDone)).toBe(2);
    const hn = afterDone.find((i) => i.id === "hn-ollama-wave-pacer")!;
    expect(isLaunchItemDone(hn)).toBe(true);
    expect(hn.status).toBe("done");
    expect(hn.turn_state).toBe("DONE");
    expect(hn.done_at).toBe("2026-12-18T20:00:00Z");

    const afterReopen = mergeLaunchDeskEvents(afterDone, [
      { id: "hn-ollama-wave-pacer", action: "reopen", created_at: "2026-12-18T20:05:00Z" },
    ]);
    expect(countOpenLaunchItems(afterReopen)).toBe(3);
    const hnOpen = afterReopen.find((i) => i.id === "hn-ollama-wave-pacer")!;
    expect(isLaunchItemDone(hnOpen)).toBe(false);
    expect(hnOpen.turn_state).toBe("NEXT");
    expect(hnOpen.done_at).toBeNull();
  });

  it("records prefill timestamps without altering done state", () => {
    const afterPrefill = applyLaunchDeskPrefill(
      SAMPLE_ITEMS,
      "li-pocket-radar",
      "2026-12-18T20:10:00Z"
    );
    const li = afterPrefill.find((i) => i.id === "li-pocket-radar")!;
    expect(li.prefill_requested_at).toBe("2026-12-18T20:10:00Z");
    expect(isLaunchItemDone(li)).toBe(false);
  });

  it("replays events chronologically regardless of input order", () => {
    const replayed = mergeLaunchDeskEvents(SAMPLE_ITEMS, [
      { id: "reddit-ollama-wave-pacer", action: "reopen", created_at: "2026-12-18T20:05:00Z" },
      { id: "reddit-ollama-wave-pacer", action: "done", created_at: "2026-12-18T20:01:00Z" },
    ]);
    const reddit = replayed.find((i) => i.id === "reddit-ollama-wave-pacer")!;
    expect(isLaunchItemDone(reddit)).toBe(false);
  });
});
