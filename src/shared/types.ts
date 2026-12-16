export type CampusType = "home" | "enterprise";
export type TileLevel = "critical" | "ready" | "clear";

export interface FactoryBlocker {
  id: string;
  lane: string;
  kind: string;
  title: string;
  detail: string;
  calm_action?: string;
  options: string[];
}

export interface NewsStory {
  id: string;
  date: string;
  kind: "milestone" | "commit" | string;
  headline: string;
  detail: string;
}

export interface FactoryTile {
  slug: string;
  campus: CampusType;
  badge?: string;
  accent?: string;
  status_orb?: "🔴" | "🟡" | "🟢" | string;
  domain: string;
  status: string;
  dirty_files: number;
  leased: boolean;
  badge_count: number;
  level: TileLevel;
  blockers: FactoryBlocker[];
  news: NewsStory[];
}

export interface BulletinItem {
  id: string;
  category: string;
  account?: string;
  date: string;
  title: string;
  detail: string;
  options: string[];
}

export interface CalendarEntry {
  id: string;
  date: string;
  title: string;
  source: string;
}

export interface CompletedEntry {
  id: string;
  date: string;
  area: string;
  title: string;
  done_by: string;
  notes: string;
}

export type OutboxChannel = "gmail_draft" | "linkedin" | "hn";

export interface OutboxQueueItem {
  id: string;
  factory: string;
  target: string;
  channel: OutboxChannel | string;
  apply_url?: string;
  clipboard_text?: string;
  attachment?: string;
  body_hash?: string;
  status: string;
  choices?: string[];
}

export interface PocketSnapshot {
  schema_version: string;
  generated_at: string;
  counts: {
    factories_total: number;
    hard_gates: number;
    in_flight: number;
    ready_for_me: number;
    steady: number;
    active_leases: number;
    dirty_repos: number;
  };
  factories: FactoryTile[];
  bulletin: BulletinItem[];
  calendar: CalendarEntry[];
  completed: CompletedEntry[];
}

export interface DecisionRecord {
  item_id: string;
  factory_slug: string;
  title: string;
  choice: string;
  note: string;
  decided_at: string;
  synced: boolean;
}

export interface RadarMessage {
  id: string;
  sender: "ME" | "RADAR";
  body: string;
  created_at: string;
  synced: boolean;
}

export interface ReminderRecord {
  id: string;
  text: string;
  due_at: string;
  status: "open" | "done";
  created_at: string;
}

export interface PocketRadarState {
  snapshot: PocketSnapshot;
  decisions: Record<string, DecisionRecord>;
  messages: RadarMessage[];
  reminders: ReminderRecord[];
  completed: CompletedEntry[];
  push_subscriptions_count: number;
}
