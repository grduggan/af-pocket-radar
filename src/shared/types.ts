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
  created_at?: string;
  updated_at?: string;
}

export interface NewsStory {
  id: string;
  date: string;
  kind: "milestone" | "commit" | string;
  headline: string;
  detail: string;
  created_at?: string;
  updated_at?: string;
}

export interface CardHistoryEntry {
  timestamp: string;
  direction: "INBOUND" | "OUTBOUND" | "Inbound" | "Outbound" | string;
  channel: "Email" | "Portal" | "Playwright" | string;
  counterparty?: string;
  subject?: string;
  detail?: string;
  summary: string;
  attachments?: string[];
}

export interface PasteCard {
  id: string;
  card_type?: "DEAL_REPLY" | "EMAIL_OUTREACH" | "PORTAL_ASSIST" | "INFO_ACTION" | string;
  workflow_type?: "EMAIL_REPLY" | "EMAIL_OUTREACH" | "PORTAL_PLATFORM" | "PORTAL_ASSIST" | "INFO_SETUP" | string;
  turn_state?: "NEXT" | "WAIT" | string;
  zone?: "EMAIL_LEADS" | "PORTAL_LEADS" | "DONE" | string;
  engagement_track?: "CONTRACT" | "W2" | string;
  score_tier?: "QUALIFIED_75_PLUS" | "BACKFILL_65_74" | string;
  comp_tier?: "T4_150_PLUS" | "T3_115_149" | "T2_90_114" | "T1_75_89" | string;
  comp_tier_label?: string;
  duplicate_send_blocked?: boolean;
  cta_label?: string;
  is_done?: boolean;
  tier_badge?: string;
  title: string;
  company: string;
  role: string;
  url: string;
  score?: number | null;
  human_canary?: string | null;
  assist_reason?: string;
  paste_pitch: string;
  resume_pdf?: string;
  status: string;
  channel?: "email" | "portal" | string;
  portal_url?: string;
  history?: CardHistoryEntry[];
  sent_at?: string;
  deal_value?: string;
  next_action?: string;
  guided_reply?: string;
  imap_ref?: string;
  x_gm_thrid?: string;
  thread_history?: [string, string, string, string][];
  last_direction?: "INBOUND" | "OUTBOUND" | string;
  turn_owner?: "INBOUND_OWES_PILOT" | "OUTBOUND_AWAITING_THEM" | "CLOSED_NO_ACTION" | string;
  story_summary?: string;
  pilot_note?: string;
  staged_reply?: string;
  resume_sent_on_thread?: boolean;
  resume_sent_at?: string | null;
  will_attach_resume?: boolean;
  attachment_verified?: boolean;
}

export interface DealReplyOutboxEvent {
  action_id: string;
  type: "SEND_DEAL_REPLY";
  card_id: string;
  imap_ref: string;
  edited_body: string;
  attach_resume?: boolean;
  status: "queued" | "sent" | "failed";
  created_at: string;
  sent_at?: string;
  error?: string;
}

export interface DispatchLogEntry {
  id: string;
  company: string;
  role: string;
  channel: "EMAIL" | "ATS" | "PORTAL" | string;
  timestamp: string;
  status: string;
}

export interface ContractOpsDispatchWave {
  queue_file: string;
  email_direct_count: number;
  ats_count: number;
  portal_assist_count: number;
  ready_count: number;
}

export type ContractOpsFunnelStage =
  | "scraped"
  | "qualified"
  | "emailed"
  | "auto_posted"
  | "manual_assist"
  | "followups"
  | "hot_replies";

export interface ContractOpsFunnelSummary {
  scraped_total: number;
  qualified_75_plus: number;
  quarantined_low_score?: number;
  acted_on_total?: number;
  emailed_count: number;
  auto_posted_ats_count: number;
  portal_assist_pending: number;
  followups_sent: number;
  followups_queued?: number;
  replies_hot: number;
  replies_warm?: number;
  daily_cap_used: number;
  daily_cap_limit: number;
}

export interface ContractOpsFunnelLead {
  id: string;
  company: string;
  role: string;
  score: number | null;
  channel: string;
  route: string;
  status: string;
  submitted_at?: string | null;
  last_followup_at?: string | null;
  reply_status?: string;
  url?: string;
}

export type CompTierKey = "T4_150_PLUS" | "T3_115_149" | "T2_90_114" | "T1_75_89";

export interface ContractOpsTierCounts {
  T4_150_PLUS: number;
  T3_115_149: number;
  T2_90_114: number;
  T1_75_89: number;
}

export interface ContractOpsFunnel {
  schema_version: string;
  generated_at: string;
  last_scraped_at?: string;
  last_wave_at?: string;
  next_wave_at?: string;
  tier_counts?: ContractOpsTierCounts;
  awaiting_you_next?: number;
  awaiting_reply_wait?: number;
  follow_ups_sent?: number;
  closed_done?: number;
  hot_replies?: number;
  filtered_held?: number;
  recent_runs?: string[];
  min_dispatch_score?: number;
  summary: ContractOpsFunnelSummary;
  leads: ContractOpsFunnelLead[];
}

export interface FactoryTile {
  slug: string;
  campus: CampusType;
  badge?: string;
  icon?: string;
  accent?: string;
  status_orb?: "🔴" | "🟡" | "🟢" | string;
  domain: string;
  status: string;
  dirty_files: number;
  loose_files?: string[];
  leased: boolean;
  badge_count: number;
  level: TileLevel;
  blockers: FactoryBlocker[];
  news: NewsStory[];
  paste_cards?: PasteCard[];
  dispatch_log?: DispatchLogEntry[];
  dispatch_wave?: ContractOpsDispatchWave;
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
  created_at?: string;
  updated_at?: string;
}

export interface QueueActionSyncRecord {
  id: string;
  factory: string;
  choice: string;
  body_hash?: string;
  status: string;
  decided_at: string;
  synced: boolean;
}

export interface LastRunRecord {
  timestamp: string;
  relative_ts?: string;
  workspace: string;
  objective: string;
  status: "PASS" | "FAIL" | string;
  tests_passed?: string;
  report_path?: string;
  report_name?: string;
  summary_lines?: string[];
}

export interface QueuedPrompt {
  id: string;
  workspace: string;
  prompt: string;
  source: string;
  status: "queued" | "staged" | string;
  created_at: string;
}

export interface StudioFieldNote {
  id: string;
  target_slug: string;
  status: string;
  note: string;
  created_at: string;
  synced?: boolean;
}

export interface StudioFieldOpsTarget {
  slug: string;
  shop_name: string;
  city: string;
  address: string;
  phone?: string;
  hours_note?: string;
  category?: string;
  priority: number;
  pitch_hook: string;
  buyer_contact?: string;
  status: string;
  notes?: StudioFieldNote[];
}

export interface AutoSalesChannel {
  id: string;
  name: string;
  status: "LIVE" | "PAUSED" | "SOLD" | string;
  price: string;
  metric_primary: string;
  metric_secondary?: string;
  ad_id?: string;
  handle?: string;
  email?: string;
  url?: string;
  last_checked_at?: string | null;
  note?: string;
}

export interface AutoSalesSnippet {
  id: string;
  label: string;
  hint?: string;
  text: string;
}

export interface AutoSalesSpecRow {
  label: string;
  value: string;
}

export interface AutoSalesVehicle {
  slug: string;
  emoji?: string;
  headline: string;
  subtitle?: string;
  price: string;
  status: "ACTIVE" | "PENDING" | "SOLD" | string;
  location: string;
  odometer: string;
  title: string;
  vin_prefix?: string;
  showroom_url: string;
  contact_email?: string;
  highlights: string[];
  channels: AutoSalesChannel[];
  snippets: AutoSalesSnippet[];
  specs: AutoSalesSpecRow[];
  disclosures: string[];
  last_qa_at?: string;
  last_qa_status?: string;
}

export interface GitOpsRepoEntry {
  name: string;
  url: string;
  status: "GREEN" | "YELLOW" | "RED" | string;
  is_archived?: boolean;
  stars: number;
  forks?: number;
  homepage_url?: string;
  topics?: string[];
  has_local?: boolean;
  local_path?: string | null;
  parity: string;
  dirty_count: number;
  dirty_files?: string[];
  red_reasons?: string[];
  yellow_reasons?: string[];
}

export interface GitOpsAuditReport {
  ok: boolean;
  verdict: "GREEN" | "YELLOW" | "RED" | string;
  overall: "GREEN" | "YELLOW" | "RED" | string;
  owner: string;
  generated_at: string;
  total_repos?: number;
  total_stars?: number;
  total_forks?: number;
  counts: {
    GREEN: number;
    YELLOW: number;
    RED: number;
  };
  repos: GitOpsRepoEntry[];
}

export type LaunchPlatform = "hn" | "linkedin" | "reddit";

export interface LaunchDeskItem {
  id: string;
  platform: LaunchPlatform | string;
  repo: string;
  submit_url: string;
  title: string;
  url: string;
  copy_text: string;
  status: "open" | "done" | string;
  turn_state?: "NEXT" | "DONE" | string;
  done_at?: string | null;
  prefill_requested_at?: string | null;
  updated_at?: string | null;
}

export interface LaunchDeskEvent {
  id: string;
  action: "done" | "reopen" | "prefill";
  created_at: string;
  synced?: boolean;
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
  queues?: Record<string, OutboxQueueItem[]>;
  last_run?: LastRunRecord;
  contract_ops_funnel?: ContractOpsFunnel;
  studio_field_ops?: StudioFieldOpsTarget[];
  auto_sales?: AutoSalesVehicle[];
  git_ops_audit?: GitOpsAuditReport;
  launch_desk?: LaunchDeskItem[];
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

export type TriggerCommand =
  | "run_rounds"
  | "check_email"
  | "scan_contract_ops"
  | "run_factory_round"
  | "audit_factory"
  | "contract_ops_dispatch_live"
  | "run_git_audit";

export type TriggerStatus = "queued" | "running" | "completed" | "failed";

export interface RemoteTrigger {
  id: string;
  command: TriggerCommand;
  factory?: string;
  comp_tier?: CompTierKey | string;
  status: TriggerStatus;
  requested_at: string;
  result_summary?: string;
}

export interface PocketRadarState {
  snapshot: PocketSnapshot;
  decisions: Record<string, DecisionRecord>;
  messages: RadarMessage[];
  reminders: ReminderRecord[];
  completed: CompletedEntry[];
  push_subscriptions_count: number;
  last_seen_at?: Record<string, string>;
  queues?: Record<string, OutboxQueueItem[]>;
  triggers?: RemoteTrigger[];
  queued_prompts?: QueuedPrompt[];
  factory_order?: string[];
  deal_reply_events?: Record<string, DealReplyOutboxEvent>;
}
