import type { PocketSnapshot } from "./types";

export function defaultEmptySnapshot(): PocketSnapshot {
  return {
    schema_version: "1.0",
    generated_at: new Date().toISOString(),
    counts: {
      factories_total: 0,
      hard_gates: 0,
      in_flight: 0,
      ready_for_me: 0,
      steady: 0,
      active_leases: 0,
      dirty_repos: 0,
    },
    factories: [],
    bulletin: [],
    calendar: [],
    completed: [],
  };
}
