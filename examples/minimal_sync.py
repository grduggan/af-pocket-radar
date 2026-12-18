#!/usr/bin/env python3
"""Minimal zero-dependency Pocket Radar snapshot & trigger sync example."""
from datetime import datetime, timezone
import json
import os
import urllib.request

BASE_URL = os.environ.get("RADAR_URL", "https://your-pocket-radar.example.workers.dev").rstrip("/")
TOKEN = os.environ.get("RADAR_API_TOKEN", "replace-with-your-bearer-token")

def post_json(path: str, payload: dict) -> dict:
    req = urllib.request.Request(
        f"{BASE_URL}{path}",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {TOKEN}"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))

snapshot = {
    "schema_version": "1.0.0",
    "generated_at": datetime.now(timezone.utc).isoformat(),
    "counts": {"factories_total": 1, "hard_gates": 0, "in_flight": 1, "ready_for_me": 1,
               "steady": 0, "active_leases": 0, "dirty_repos": 0},
    "factories": [{
        "slug": "my-service", "campus": "enterprise", "domain": "Edge API",
        "status": "Ready for review", "dirty_files": 0, "leased": False, "badge_count": 1,
        "level": "ready", "news": [],
        "blockers": [{"id": "blk-1", "lane": "deploy", "kind": "approval",
                      "title": "Ship v1.2", "detail": "All unit tests green.",
                      "options": ["Approve", "Hold"]}],
    }],
    "bulletin": [], "calendar": [], "completed": [],
}

if __name__ == "__main__":
    print("Snapshot:", post_json("/api/sync/snapshot", snapshot))
    print("Trigger:", post_json("/api/triggers", {"command": "run_rounds", "factory": "my-service"}))
