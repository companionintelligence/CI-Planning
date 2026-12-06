import { apiBase, needsServerSetup } from './server-config.js';
import { noteWrite } from './write-signal.js';

// '/api' on the web (same-origin, unchanged); '<server>/api' inside the Capacitor shell.
// See lib/server-config.ts.
const BASE = apiBase();

/**
 * A non-OK HTTP response, carrying the status alongside the server's message.
 *
 * The status is load-bearing for the op-log flush (stores/mutations.ts): a 4xx is
 * the server saying "this request is wrong and will stay wrong", while a transport
 * failure or a 5xx is worth retrying. Without the status those are the same event,
 * and the retry policy for one becomes the retry policy for both.
 *
 * `status` is 0 when the request never got an answer (offline / DNS / abort), which
 * is why callers must test `status >= 400` rather than truthiness.
 */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'ApiError';
  }
}

export type TaskAgentAction =
  | { kind: 'create_tasks'; tasks: Array<{ title: string; estimated_minutes?: number }>; target_block_id?: string; block_end_at?: string }
  | { kind: 'bulk_unschedule_tasks'; tasks: Array<{ task_id: string; title: string; scheduled_for: string | null; task_time: string | null }> }
  | { kind: 'bulk_reschedule_tasks'; tasks: Array<{ task_id: string; title: string; scheduled_for: string | null; task_time: string | null }>; scheduled_for: string; task_time?: string }
  | { kind: 'create_task'; title: string; priority?: number; scheduled_for?: string; task_time?: string }
  | { kind: 'update_task'; task_id: string; title?: string; priority?: number; scheduled_for?: string | null; task_time?: string | null; status?: 'open' | 'done' }
  | { kind: 'add_note'; task_id: string; body: string }
  | { kind: 'draft_task'; task_id: string; title?: string; priority?: number; scheduled_for?: string; task_time?: string; notes?: string }
  | { kind: 'move_task'; task_id: string; source_objective_id?: string; target_objective_id: string }
  | { kind: 'promote_suggestion'; possible_task_id: string; suggestion_title: string; mode: 'task' | 'flight_plan' | 'schedule' | 'someday'; title?: string; scheduled_for?: string; task_time?: string; estimated_minutes?: number }
  | { kind: 'merge_suggestion'; possible_task_id: string; suggestion_title: string; task_id: string }
  | { kind: 'dismiss_suggestion'; possible_task_id: string; suggestion_title: string };
export interface TaskAgentPlan {
  reply: string;
  actions: TaskAgentAction[];
  tasks: Array<{ id: string; title: string }>;
  objectives: Array<{ id: string; title: string }>;
  blocks?: Array<{ id: string; title: string; start_at: string; end_at: string; tag?: string | null }> ;
}
export interface TaskAgentScreenContext {
  path: string;
  tab: string;
  selectedTaskId: string | null;
  selectedBlockId: string | null;
  selectedEntity: { kind: string; id: string } | null;
  headings: string[];
}

/** Dispatched on `window` when an app request comes back 401 (see `request`). */
export const UNAUTHENTICATED_EVENT = 'auth:unauthenticated';

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  // Mobile shell, first run, before the user has chosen a server: BASE is a bare '/api',
  // which would hit the app's own bundle and come back as HTML. Fail as "never reached
  // a server" instead (status 0), which is what the callers already treat as offline.
  if (needsServerSetup()) throw new ApiError('No server selected', 0);
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    // Never reached the server — status 0 marks it retryable.
    throw new ApiError((err as Error).message, 0);
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    // The auth endpoints answer 401 to a wrong password; anywhere else it means the session ended.
    if (res.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new Event(UNAUTHENTICATED_EVENT));
    throw new ApiError((err as any).error ?? res.statusText, res.status);
  }
  // The server accepted a change from this client: let lib/sse.ts poll for its effects
  // sooner than the next tick (a no-op everywhere but the app shell).
  if (method !== 'GET') noteWrite();
  return res.json() as Promise<T>;
}

// ── Tasks ────────────────────────────────────────────────────────────────────
/**
 * People on work (0151) — ONE shape for both fields. `responsible` (who does the work)
 * and `beneficiaries` (who it is for) differ only by which set they are, never by
 * shape, which is what lets a single component render both.
 *
 * `is_self` is derived server-side (`account_id === owner_id`), never stored.
 * `account_id` non-null means this person is a permissioned account on this install —
 * the roster the `us` shortcut pre-fills from. It is NOT a condition on who may be
 * named: most people have no account, and both shortcuts reach both populations.
 */
export interface Person {
  id: string;
  display_name: string;
  account_id: string | null;
  is_self: boolean;
  /** false = provisionally created by ingest and never confirmed by you. */
  confirmed: boolean;
  /** How the DIRECTORY ROW came to exist ('manual' | 'account' | 'gcal' | …). */
  source: string | null;
  emails: string[];
  /**
   * How this person came to be ON THIS ITEM ('user' | 'llm' | 'calendar' | 'email').
   * Present only on entity reads (a task's or block's sets), absent on directory reads.
   * This — not "did the user touch the field this session" — is what makes a set a
   * suggestion.
   */
  attachment_source?: string | null;
}

/** A permissioned account, as offered to the `us` shortcut. Minimal by design: no
 *  email, no role — filling in a people field must not leak either. `person_id` is
 *  null until the account is picked (which materializes the directory row). */
export interface AccountRosterEntry {
  account_id: string;
  name: string;
  person_id: string | null;
}

/** Read-only summary for a task explicitly shared to this signed-in account. */
export interface SharedTask {
  id: string;
  title: string;
  status: string;
  priority: number;
  due_at: string | null;
  estimated_minutes: number | null;
  shared_as: Array<'shared' | 'responsible' | 'beneficiary'>;
}

export interface SharedPlannerItem {
  entity_kind: 'task' | 'objective';
  entity_id: string;
  title?: string;
}
export interface SharedPlannerInvite {
  id: string;
  email: string;
  status: 'pending' | 'active' | 'revoked';
  recipient_owner_id: string | null;
  recipient_name: string | null;
  recipient_role: string | null;
  items: SharedPlannerItem[];
  created_at: string;
  updated_at: string;
}
export interface GuestSharedContent {
  tasks: Array<{
    id: string; title: string; description: string | null; status: string;
    priority: number; due_at: string | null; scheduled_for: string | null; task_time: string | null;
    estimated_minutes: number | null; objective_id: string | null; objective_title: string | null;
    shared_as: Array<'shared' | 'beneficiary' | 'responsible'>;
  }>;
  objectives: Array<{
    id: string; title: string; description: string | null;
    target_date: string | null; status: string; priority: number;
  }>;
  blocks: Array<{ id: string; task_id: string; title: string; start_at: string; end_at: string }>;
}

export interface Task {
  id: string;
  title: string;
  description?: string;
  notes?: string;
  due_at?: string;
  scheduled_for?: string;
  defer_until?: string;
  task_time?: string;
  estimated_minutes?: number;
  /** Measured or entered minutes: the summed minutes of finished time_entries, or the number the
   *  owner typed into the close ritual (0 when neither; the ritual's pre-fill is never stored).
   *  Always serialized (taskToApi spreads the row) — it was simply never declared here. */
  actual_minutes?: number;
  priority: number;
  status: string;
  parent_id?: string;
  owner_id: string;
  /** Canonical task shared by another planner; edits sync to the source owner. */
  shared?: boolean;
  shared_by?: string;
  source_kind: string;
  auto_generated?: boolean;
  human_approved_at?: string | null;
  created_at: string;
  completed_at?: string;
  tags: string[];                 // primary tags (entity_tags level 1) — incl. the home/work/community direction
  secondary_tags?: string[];      // Phase 5: secondary tags (entity_tags level>1)
  categories?: string[];          // Phase B (0134): 1–3 category names, position order (stripe order)
  // Close ritual (0137) — all optional; a task closed by the plain checkbox has none.
  completion_score?: Score | typeof DECLINED_SCORE | null;
  completion_note?: string | null;
  /** When the reflection was recorded — NOT completed_at (the assumed task end). */
  reaction_at?: string | null;
  texture_enabled?: boolean;      // Phase B (0135): per-element texture toggle (default on)
  texture_color_token?: string | null; // Phase B (0135): colour override; null ⇒ derive from categories
  // Motivation axis (0141, §3b): who the work is for. null = UNLABELED (≠ 'us' —
  // "shared" is a positive claim). source: 'user' wins permanently; 'llm' = machine.
  motivation?: 'me' | 'us' | 'them' | null;
  motivation_source?: 'user' | 'llm' | null;
  // People on work (0151). Position-ordered; index 0 of `responsible` is the lead.
  responsible?: Person[];
  beneficiaries?: Person[];
  depends_on?: string[];
  blocked?: boolean;
  // Recurrence (Phase E): a template has recurrence_rule set + no parent; an
  // instance has recurrence_parent_id + occurrence_date. is_habit propagates.
  recurrence_rule?: string;
  recurrence_parent_id?: string;
  occurrence_date?: string;
  is_habit?: boolean;
  is_fast_task?: boolean; // ritual-local, hidden from the task list (Step 3)
  subtype?: 'standard' | 'habit' | 'quick'; // CON-2c canonical Task subtype (is_habit/is_fast_task kept as aliases)
  objective_id?: string | null; // §I: first linked objective — drives the 8-pointed star + its click target. Invariant: === objective_ids[0] ?? null
  objective_ids?: string[]; // AF-10: ALL linked objectives (owner-scoped, created_at,id order — first element == objective_id)
}

export interface TaskInput {
  title: string;
  description?: string;
  notes?: string;
  due_at?: string;
  scheduled_for?: string;
  defer_until?: string;
  task_time?: string;
  estimated_minutes?: number;
  priority?: number;
  parent_id?: string;
  owner_id?: string;
  tags?: string[];
  secondary_tags?: string[];
  /** Phase B: 1–3 category names (order = stripe order). undefined preserves; [] clears. */
  categories?: string[];
  texture_enabled?: boolean;
  texture_color_token?: string | null;
  /** Motivation (0141): a client-set value is user testimony; null un-labels.
   *  The wizard no longer sends this — it sends `beneficiary_ids` and the server
   *  derives the axis from that set. */
  motivation?: 'me' | 'us' | 'them' | null;
  /** People on work (0151): person ids, array order = position. undefined preserves;
   *  [] clears. Writing `beneficiary_ids` re-derives `motivation` server-side. */
  responsible_ids?: string[] | null;
  beneficiary_ids?: string[] | null;
  depends_on?: string[];
  recurrence_rule?: string | null;
  is_habit?: boolean;
  /** AB1: on create, place a start-anchored block at (scheduled_for, task_time) so the
   *  task lands on the Planner immediately. Server-side placeStartAnchoredTask; needs
   *  scheduled_for. Default off. */
  auto_place?: boolean;
  /** Opaque echo of the `quickParse` claim: add-mode task or habit create only. The
   *  server validates it and may silently ignore it; it is never sent on update. */
  classification_claim?: ClassificationClaim;
}

export interface Streak {
  templateId: string;
  current: number;
  recent: { date: string; status: string }[];
}

// ── Triality (0139, design §8) ────────────────────────────────────────────────
export type TrialitySlot = 'habitual' | 'contextual' | 'novel';
export type TrialityOutcome = 'opened' | 'staged' | 'dismissed';

// ── Confidence (v2.2 §4) — derived, reported, and never fed back into ranking.
// A `guess` still fills its slot: nothing on this wire suppresses, reorders or
// filters a pick, and no client code may start doing so on the strength of a band.
export type TrialityConfidenceBand = 'firm' | 'tentative' | 'guess';
/** Which level of the engine's lexicographic key [dot, S, ref] separated the winner
 *  from the runner-up. `uncontested` is NOT a tie: nothing else was eligible, so no
 *  comparison happened at all. Both arrive as margin 0 and they hedge differently, which
 *  is the whole reason this rides alongside the number. */
export type TrialityMarginBasis = 'uncontested' | 'dot' | 'score' | 'tie';
/** snake_case because this is the REST payload verbatim (routes/triality.ts pickToApi);
 *  the GraphQL surface carries the same fields camelCased. */
export interface TrialityConfidence {
  band: TrialityConfidenceBand;
  /** min(coverage, margin, evidence) — the WEAKEST LINK, never an average. */
  value: number;
  /** How many situation dims are pulling in a direction. NOT "how much was sensed": a
   *  quiet day and an unread day are the same 0 to the vector. */
  coverage: number;
  margin: number;
  evidence: number;
  margin_basis: TrialityMarginBasis;
  /** Which component set the minimum — the one the hedging copy names. */
  binding: 'coverage' | 'margin' | 'evidence';
  counts: {
    dims_informative: number;
    dims_active: number;
    /** UNCAPPED — the ratio must not pretend 43 completions is the same as 8. */
    evidence_rows: number;
    eligible: number;
  };
  /** Confidence model version; bumped when a server constant or formula changes. */
  v: number;
}

export interface TrialityPick {
  slot: TrialitySlot;
  action_kind: 'task' | 'routine' | 'flight' | 'template';
  action_ref: string;
  title: string;
  estimate_min: number | null;
  direction: string | null;
  categories: string[];
  motivation: 'me' | 'us' | 'them' | null;
  scores: { F: number; H: number; Q: number; N: number; C: number; total: number };
  ternary: [number, number, number];
  log_id: string | null;
  /** T9 garnish: one short "why now" line. Optional on the wire only because a
   *  cached/older response may predate the field — never absent from a fresh one. */
  rationale?: string;
  /** Honest labelling — the UI must show which clock wrote the line. */
  rationale_source?: 'ai' | 'template';
  /** Optional on the wire only because a cached/older response may predate the field —
   *  never absent from a fresh one. Absence renders NO marker: an unlabeled pill must
   *  never imply `firm`. */
  confidence?: TrialityConfidence;
}
export interface TrialityNext {
  refused?: 'sparse_history';
  have?: number;
  need?: number;
  /** habitual, contextual, novel order; a null entry is an honestly-empty slot. */
  picks?: (TrialityPick | null)[];
  empty_reasons?: Partial<Record<TrialitySlot, string>>;
  /** The situation vector used — the breakdown popover's "which dims fired". */
  vector?: { dims: Record<string, -1 | 0 | 1>; meta: { active: string[] } };
  computed_at?: string;
}

export interface TrialitySlotAcceptance {
  shown: number;
  taken: number;
  pending: number;
  rate: number | null; // null = nothing decided yet — no data is not 0%
}

export type TrialityCalibrationVerdict = 'insufficient' | 'ordered' | 'flat' | 'inverted';
export interface TrialityCalibrationBand {
  band: TrialityConfidenceBand;
  shown: number;   // decided rows — pending excluded, the acceptance tiles' exact rule
  taken: number;
  pending: number;
  rate: number | null; // null = nothing decided in this band — no data is not 0%
  /** Decided rows per slot. Disclosed because `firm` skews Habitual and `guess` skews
   *  Novel BY CONSTRUCTION (Novel's veto selects the low-history tail), so an `ordered`
   *  verdict may be the slot effect the acceptance tiles already show. */
  slotMix: Record<TrialitySlot, number>;
}
export interface TrialityCalibration {
  bands: TrialityCalibrationBand[]; // always three, firm → tentative → guess
  /** Shown before v2.2 — excluded from every band, never coerced to `guess`: those rows
   *  skew toward the feature's earliest period, so folding them in would bias the very
   *  comparison this measures. */
  unbanded: number;
  /** Scored by a different confidence model version — excluded, not mixed. */
  otherModel: number;
  /** The server's own thresholds, on the wire so the tile can name the adjacent pair an
   *  `inverted` verdict refers to without re-deriving them. The verdict itself is never
   *  recomputed here. */
  floor: number;
  minGap: number;
  verdict: TrialityCalibrationVerdict;
  confounded: boolean;
}

export interface TrialityMetrics {
  windowDays: number;
  acceptance: Record<TrialitySlot, TrialitySlotAcceptance>;
  novelTrend: { current: number | null; prior: number | null };
  deficitResponse: Array<{ category: string; takenPicks: number; currentShare: number | null; priorShare: number | null }>;
  weights: Array<{ slot: string; weights: Record<string, number>; sampleCount: number; computedDate: string }> | null;
  /** null when no row in the window carries a confidence at all; optional on the wire only
   *  because a cached/older response may predate the field. Both render the same
   *  "not measured yet" state — a third state would be a distinction the owner cannot act
   *  on. */
  calibration?: TrialityCalibration | null;
}

export interface ParsedQuick {
  title: string;
  dueAt?: string;
  scheduledFor?: string;
  taskTime?: string;
  tags: string[];
  categories?: string[]; // Phase B: classifier's 1–3 category names (best fit first)
  motivation?: 'me' | 'us' | 'them'; // 0141: overlay's constrained pick (unsure ⇒ absent)
  estimatedMinutes?: number;
  priority?: number;
  // D3 — best-time BAND (never a clock time; taskTime stays the parser's). Biases the
  // wizard's slot proposal via narrowToBand; never persisted as task_time.
  timeOfDay?: 'morning' | 'afternoon' | 'evening' | 'any';
  timeOfDayReason?: string;
  // D5 — the classifier thinks this needs breaking down; gates the subtask brainstorm.
  isComplex?: boolean;
}

export interface DurationSuggestion {
  minutes: number;
  minMinutes: number;
  maxMinutes: number;
  source: 'title_history' | 'tag_history' | 'quick_estimate' | 'default';
  samples: number;
  basis?: 'same title' | 'matching tags';
}

/**
 * "The model, not the owner, picked these categories for this text" — returned by
 * `quickParse` only when the classifier chose some. The client never builds or edits
 * one: it holds it while the preview is on screen and echoes it unchanged on Add, so the
 * owner's answer to the pick can be recorded as evidence (see `claimIfFaithful`).
 */
export interface ClassificationClaim {
  text: string;
  categories: string[];
}

/**
 * The close-ritual rating, 1-5 (server: services/task-close.ts).
 *
 * Produced by the three-face picker with an optional second pick:
 *   frown = 1 · frown+flat = 2 · flat = 3 · flat+smile = 4 · smile = 5
 * The opposite pair (frown+smile) is unreachable, so every value is a point on one
 * ordered scale.
 */
export type Score = 1 | 2 | 3 | 4 | 5;

/** "Prompted, and declined" — written by the queue's skip paths. NOT a rating: it is
 *  excluded from every aggregate and never stamps `reaction_at`. */
export const DECLINED_SCORE = 0;

export interface ScoreDistribution {
  counts: Record<Score, number>;
  /** Mean of the real ratings, 1dp. null with no samples. */
  mean: number | null;
  samples: number;
  declined: number;
}

export interface AxisMetrics {
  name: string;
  open: number;
  completed: number;
  /** Cancelled while holding a schedule slot — neither open nor completed. */
  cancelled: number;
  actualMinutes: number;
  /** Median actual/estimated; null under 3 samples. >1 means you run long. */
  estimateBias: number | null;
  score: ScoreDistribution;
  medianReactionLagMin: number | null;
}

export interface MetricsGroup {
  directions: AxisMetrics[];
  categories: AxisMetrics[];
  totals: { open: number; completed: number; cancelled: number; actualMinutes: number; score: ScoreDistribution };
}

export interface TaskMetrics extends MetricsGroup {
  window: { days: number; since: string };
  /** Habits, rolled up over a disjoint population — never blended into the task counts. */
  habits: MetricsGroup;
}

export interface CalibrationReading {
  computed_date: string;
  sample_count: number;
  bias_ratio: number | null;
  p25: number | null;
  p50: number | null;
  p75: number | null;
}

// ── Learning readouts (Settings → Learning) ──────────────────────────────────
// Four weekly learning passes write one row per period; these are the reads over them.
// Numbers arrive as SQLite returns them, so the 0/1 flags are numbers. A null rate means
// "nothing was measured in that period" and must never be shown as 0 (see
// lib/learning-stats.ts, which derives every rate from the counts instead).
// Row ORDER differs per endpoint and `limit` counts ROWS, not weeks; both are noted on the
// response types below because they are the two traps in this group.

export type ClassifiedField = 'category' | 'motivation';

export interface ClassificationAccuracyRun {
  field: ClassifiedField;
  computed_date: string;
  /** Answers actually scored (a failed or empty model answer is skipped, not counted wrong). */
  held_out: number;
  correct: number;
  /** correct / held_out, null when held_out is 0. */
  accuracy: number | null;
}
/**
 * NEWEST first (ORDER BY computed_date DESC, field). `limit` counts ROWS across both
 * fields (default 12, clamped 1-100), so 12 is about six weeks. A field below the
 * 2-correction floor writes NO row at all, which is different from a row with a null.
 */
export interface ClassificationAccuracyResponse {
  fields: ClassifiedField[];
  runs: ClassificationAccuracyRun[];
  /** What the weekly pass has to work with now, by field and by what the guess was about. Optional
   *  on the wire only because a cached or older response predates it; absent shows nothing. */
  evidence?: ClassificationEvidence[];
}

/** One field's decided rows and learnable corrections for one kind of thing (a task or a Time Block),
 *  over the days the pass reads, counted from when each guess was made. */
export interface ClassificationEvidence {
  field: ClassifiedField;
  entity_kind: string;
  decided: number;
  corrections: number;
}

export interface DismissalTrendRow {
  computed_date: string;
  period_days: number;
  /** Every suggestion created in the period, from every source. NOT the denominator of `rate`. */
  created: number;
  /** Approve or dismiss decisions the owner made by hand in the period. */
  decided: number;
  dismissed: number;
  rate: number | null;
  /** Past dismissals stored as of this run. */
  exemplars: number;
  /** 1 when a stored set existed before this run's rebuild. */
  hinted: 0 | 1;
}
/**
 * OLDEST first, the only one of the four that is. Default limit 90 (clamped 1-365). A row
 * is written every Monday, even with nothing decided.
 */
export interface DismissalTrendResponse {
  trend: DismissalTrendRow[];
}

export interface PlacementSurvivalRun {
  computed_date: string;
  period_days: number;
  /** accepted + corrected. */
  decided: number;
  accepted: number;
  corrected: number;
  survival_rate: number | null;
  /** Hour-preference keys stored as of this run. */
  keys_learned: number;
  /** 1 when preferences existed before this run's rebuild. */
  biased: 0 | 1;
}
/** NEWEST first. Default limit 12 (clamped 1-100); period_days is 28. A row is written every Monday. */
export interface PlacementSurvivalResponse {
  runs: PlacementSurvivalRun[];
}

export interface PlanLoopTrendRun {
  stage: string;
  computed_date: string;
  period_days: number;
  runs: number;
  passed: number;
  /** Gave up and used the plain order. passed + escaped = runs. */
  escaped: number;
  first_try_pass: number;
  avg_iterations: number | null;
  pass_rate: number | null;
}
/**
 * NEWEST first, then stage. Default limit 26 (clamped 1-365); `limit` counts ROWS across
 * stages. A week with no runs has NO row.
 */
export interface PlanLoopTrendResponse {
  runs: PlanLoopTrendRun[];
}

/** cleared 0 = nothing to clear (the server writes no audit row for that). */
export interface LearningResetResult {
  ok: boolean;
  cleared: number;
}

export const api = {
  taskAgent: {
    plan: (text: string, history: Array<{ role: 'user' | 'assistant'; text: string }>, screen?: TaskAgentScreenContext) =>
      request<TaskAgentPlan>('POST', '/task-agent/plan', { text, history, screen }),
    notes: (taskId: string) => request<{ notes: Array<{ id: string; body: string; created_at: string }> }>('GET', `/task-agent/tasks/${encodeURIComponent(taskId)}/notes`),
    addNote: (taskId: string, body: string) => request<{ note: { id: string; body: string; created_at: string } }>('POST', `/task-agent/tasks/${encodeURIComponent(taskId)}/notes`, { body }),
    place: (taskId: string) => request<{ placement: { placed: boolean; startAt?: string; reason?: string } }>('POST', `/task-agent/tasks/${encodeURIComponent(taskId)}/place`, {}),
  },
  // Triality (0139, design §8) — the suggestion read + outcome write. Both 404
  // while the flag is off: gate every call on prefs().triality_enabled, never probe.
  triality: {
    next: () => request<TrialityNext>('GET', '/triality/next'),
    feedback: (logId: string, outcome: TrialityOutcome) =>
      request<{ changed: boolean }>('POST', '/triality/feedback', { log_id: logId, outcome }),
    // Deletes the owner's learned weights (T8's route; the tile's button only
    // renders once weights exist, so this is never callable before the route is).
    resetWeights: () => request<{ ok: boolean }>('DELETE', '/triality/weights'),
  },
  metrics: {
    // Two-axis task rollup for the Balance → Metrics tab.
    tasks: (days = 30) => request<TaskMetrics>('GET', `/metrics/tasks?days=${days}`),
    schedulingPreferences: (date?: string) =>
      request<SchedulingPreferenceSnapshot>('GET', `/metrics/scheduling-preferences${date ? `?date=${encodeURIComponent(date)}` : ''}`),
    // Triality outcome metrics (design §9.2) — 404s while the flag is off; the
    // tiles gate on prefs().triality_enabled and never probe.
    triality: (days = 30) => request<TrialityMetrics>('GET', `/metrics/triality?days=${days}`),
    // Dated estimate-bias readings (calibration_history), oldest→newest. The rollup table
    // only ever holds today's numbers, so this is the only source for a trend.
    calibration: (limit = 90) =>
      request<{ scope_kind: string; scope_ref: string; readings: CalibrationReading[] }>(
        'GET', `/metrics/calibration?limit=${limit}`,
      ),
  },
  // Settings → Learning. Four weekly readouts and the three clears. The defaults equal
  // LEARNING_LIMITS (lib/learning-stats.ts) and are ROWS, not weeks. Row order differs:
  // dismissalTrend is OLDEST first, the other three NEWEST first, so never trust it (the
  // normalisers in lib/learning-series.ts sort). A viewer credential can read all four
  // but gets 403 on every clear. There is deliberately NO resetPlanLoop: nothing in that
  // loop changes behaviour, so the server has no route for it.
  learning: {
    classificationAccuracy: (limit = 24) =>
      request<ClassificationAccuracyResponse>('GET', `/classification/accuracy?limit=${limit}`),
    resetClassification: () => request<LearningResetResult>('DELETE', '/classification/exemplars'),
    dismissalTrend: (limit = 12) =>
      request<DismissalTrendResponse>('GET', `/dismissal-learning/trend?limit=${limit}`),
    resetDismissal: () => request<LearningResetResult>('DELETE', '/dismissal-learning/exemplars'),
    placementSurvival: (limit = 12) =>
      request<PlacementSurvivalResponse>('GET', `/placement/survival?limit=${limit}`),
    resetPlacement: () => request<LearningResetResult>('DELETE', '/placement/preferences'),
    planLoopTrend: (limit = 24) =>
      request<PlanLoopTrendResponse>('GET', `/plan-loop/trend?limit=${limit}`),
  },
  // Review-gated suggestions (email and Companion Memory). `?review=1` narrows to sources that wait for
  // approval; promote/dismiss are the pre-existing explicit endpoints.
  possibles: {
    list: () => request<{ possibles: PossibleTask[] }>('GET', '/possible-tasks?review=1'),
    promote: (id: string, body: {
      mode?: 'task' | 'flight_plan' | 'schedule' | 'someday';
      title?: string;
      due_at?: string | null;
      priority?: number;
      estimated_minutes?: number | null;
      scheduled_for?: string | null;
      task_time?: string | null;
    } = {}) => request<{
      task: Task;
      flight_plan_added?: boolean;
      placement?: { placed: boolean; reason?: string; startAt?: string; endAt?: string };
    }>('POST', `/possible-tasks/${id}/promote`, body),
    merge: (id: string, task_id: string) =>
      request<{ task: Task }>('POST', `/possible-tasks/${id}/merge`, { task_id }),
    dismiss: (id: string) => request<{ ok: boolean }>('POST', `/possible-tasks/${id}/dismiss`),
  },
  sharedTasks: {
    list: () => request<{ tasks: SharedTask[] }>('GET', '/shared-tasks'),
  },
  guest: {
    shared: () => request<GuestSharedContent>('GET', '/guest/shared'),
  },
  tasks: {
    list: (params?: Record<string, string>) => {
      const q = params && Object.keys(params).filter(k => params[k]).length
        ? '?' + new URLSearchParams(Object.fromEntries(Object.entries(params).filter(([,v]) => v))).toString()
        : '';
      return request<{ tasks: Task[] }>('GET', `/tasks${q}`);
    },
    create: (body: TaskInput) => request<{ task: Task }>('POST', '/tasks', body),
    approve: (id: string) => request<{ task: Task }>('POST', `/tasks/${id}/approve`, {}),
    quick: (text: string) => request<{ task: Task; parsed: ParsedQuick; llm: boolean }>('POST', '/tasks/quick', { text }),
    // T14 (#350) — parse-only twin of `quick`: zero writes; the wizard previews the
    // parse in its own fields and the user approves via the normal Add path.
    quickParse: (text: string, timeBlock = false) => request<{
      parsed: ParsedQuick;
      llm: boolean;
      durationSuggestion?: DurationSuggestion;
      classification_claim?: ClassificationClaim;
    }>('POST', '/tasks/quick/parse', { text, timeBlock }),
    // The close ritual: complete (if still open) + record mood/note/corrected duration.
    // Accepted on an already-done task too — reflecting later is the normal case.
    close: (id: string, body: { score?: Score | typeof DECLINED_SCORE; note?: string; actual_minutes?: number }) =>
      request<{ task: Task; closed: { completed_at: string; reaction_at: string | null; score: Score | null; actual_minutes: number } }>(
        'POST', `/tasks/${id}/close`, body,
      ),
    // Best-effort LLM auto-tag for the wizard, constrained to existing tags ([] if Ollama down).
    // SUGGEST-ONLY — writes nothing. For the bulk sweep use `autoTag` below, not a loop here.
    suggestTags: (title: string) => request<{ tags: string[] }>('POST', '/tasks/suggest-tags', { title }),
    // D5 — SUGGEST-ONLY subtask brainstorm. Returns strings; creating any of them is a
    // separate, explicit user action through the normal create path. [] when Ollama is down.
    suggestSubtasks: (title: string, context?: string) =>
      request<{ subtasks: string[] }>('POST', '/tasks/suggest-subtasks', { title, context }),
    // D4 — memory-backed enrichment for one task (description + direction). Always 200;
    // `enriched:false` with a `reason` is the normal "memory off / nothing related" answer.
    enrich: (id: string) =>
      request<{ enriched: boolean; reason?: string; description?: string; direction?: string; categories?: string[]; sources?: string[] }>(
        'POST', `/tasks/${id}/enrich`, {},
      ),
    // Bulk auto-tag, server-side: one request tags every still-untagged task in `taskIds`
    // (omit for owner-wide). Shares the `tag_tasks` cron's service, so the LLM call, the
    // heuristic fallback, and the direction/intention leveling all live on the server.
    autoTag: (taskIds?: string[]) =>
      request<{ tagged: number; total: number; log: string }>('POST', '/tasks/auto-tag', taskIds ? { task_ids: taskIds } : {}),
    update: (
      id: string,
      // due_at / scheduled_for / task_time / defer_until accept null so a "clear" sends
      // an explicit null (JSON.stringify drops `undefined`, so undefined would no-op
      // server-side — services/tasks.ts's `input.defer_until !== undefined` guard is
      // what makes a real null clear it there, same as the other three).
      body: Partial<
        Omit<TaskInput, 'due_at' | 'scheduled_for' | 'task_time' | 'defer_until'> & {
          status: string;
          completed: boolean;
          completed_at?: string | null;
          due_at?: string | null;
          scheduled_for?: string | null;
          task_time?: string | null;
          defer_until?: string | null;
        }
      >,
      scope?: 'instance' | 'series',
    ) => request<{ task: Task }>('PATCH', `/tasks/${id}${scope === 'series' ? '?scope=series' : ''}`, body),
    archive: (id: string) => request<{ task: Task }>('POST', `/tasks/${id}/archive`, {}),
    delete: (id: string, scope?: RecurringScope) =>
      request<{ task: Task }>('DELETE', `/tasks/${id}${scope === 'following' ? '?scope=following' : ''}`),
    subtasks: (id: string) => request<{ subtasks: Task[] }>('GET', `/tasks/${id}/subtasks`),
    skip: (id: string) => request<{ task: Task; skipped: string }>('POST', `/tasks/${id}/skip`, {}),
    streak: (id: string) => request<Streak>('GET', `/tasks/${id}/streak`),
    // Make a (possibly ritual-local) task a habit — flags it + ensures its Habit pattern.
    promoteHabit: (id: string) => request<{ task: Task }>('POST', `/tasks/${id}/promote-habit`, {}),
    // Surface a task in the objectives tree as its own leaf objective. Idempotent —
    // promoting twice reuses the task's objective. 422 when the task is ephemeral
    // (quick / recurrence instance) and so can't carry one.
    promoteObjective: (id: string) => request<{ objective: Objective }>('POST', `/tasks/${id}/promote-objective`, {}),
    // DEAD SURFACE (zero callers — see #392). Superseded: Today's DueCard defers via
    // tasks.update({ due_at }) on purpose — this endpoint moves scheduled_for, the
    // wrong axis for the shipped one-tap defer (see Today.tsx's defer comment).
    reschedule: (id: string, days: number) =>
      request<{
        task: Task;
        scheduled_for: string;
        // Schedule mode only: the engine booked the reopened task into a slot.
        placement?: { placed: boolean; blockId?: string; startAt?: string; endAt?: string; reason?: string };
      }>('POST', `/tasks/${id}/reschedule`, { days }),
    // DEAD SURFACE (zero callers — see #392): no Recall action exists anywhere in the
    // UI. Clone a (shelved/Past) task to a brand-new task — cockpit-v2 Phase 6.
    recall: (id: string) => request<{ task: Task }>('POST', `/tasks/${id}/recall`, {}),
  },

  blocks: {
    list: (from?: string, to?: string) => {
      const q = new URLSearchParams();
      if (from) q.set('from', from);
      if (to)   q.set('to', to);
      return request<{ blocks: Block[] }>('GET', `/blocks?${q}`);
    },
    create: (body: Partial<Block> & { title: string; start_at: string; end_at: string }) =>
      request<{ block: Block }>('POST', '/blocks', body),
    // `scope:'following'` forks the series here so the edit lands on this occurrence and
    // every later one, leaving earlier ones untouched.
    update: (id: string, body: Partial<Block>, scope?: RecurringScope) =>
      request<{ block: Block }>('PATCH', `/blocks/${id}${scope === 'following' ? '?scope=following' : ''}`, body),
    // Attach existing tasks to a Time-Block container: scatters them into its free time
    // as child task blocks (parent_block_id set). Used by the New/Edit Time-Block modal.
    addTasks: (id: string, task_ids: string[]) =>
      request<{ ok: boolean; blocksCreated: number; placed: number; unplaced: number; skipped: number }>('POST', `/blocks/${id}/add-tasks`, { task_ids }),
    // children:'delete' also removes a Plan's member task blocks; default keeps them (FK SET NULL).
    // `scope:'following'` also stops the series from this occurrence onward; the default
    // removes only this one.
    delete: (id: string, opts?: { children?: 'delete'; scope?: RecurringScope }) => {
      const q = new URLSearchParams();
      if (opts?.children === 'delete') q.set('children', 'delete');
      if (opts?.scope === 'following') q.set('scope', 'following');
      const qs = q.toString();
      return request<{ ok: boolean }>('DELETE', `/blocks/${id}${qs ? `?${qs}` : ''}`);
    },
    // Shift a Plan + all its members by one minute delta, atomically (PR-C). `id` may
    // be the Plan or any member; returns the whole moved group.
    moveGroup: (id: string, delta_minutes: number) =>
      request<{ blocks: Block[] }>('POST', `/blocks/${id}/move-group`, { delta_minutes }),
    // Someday Time Blocks have no real time — fetch them all (owner-scoped) for the horizon lane.
    listConcepts: () => request<{ blocks: Block[] }>('GET', '/blocks?state=someday'),
    // Promote a Concept into a scheduled Plan at the chosen start (end ⇐ duration).
    promote: (id: string, start_at: string, opts?: { end_at?: string; all_day?: boolean }) =>
      request<{ block: Block }>('POST', `/blocks/${id}/promote`, { start_at, ...opts }),
    // Clear ONLY auto-placed task blocks for a local day (T-CORE-4). Preserves
    // user-placed, locked, calendar meetings, and habit/pattern placements.
    clearDay: (date: string) =>
      request<{ ok: boolean; cleared: number }>('POST', `/days/${date}/clear`, {}),
    // Phase Z · Z3 — "Keep working": plan (confirm omitted) or apply (confirm:true)
    // a block extension. Flag-gated server-side (rejects when Time-Sense is off).
    extend: (id: string, body?: { minutes?: number; confirm?: boolean }) =>
      request<ExtendResult>('POST', `/blocks/${id}/extend`, body ?? {}),
    // Phase Z · Z3 — "Schedule again": skip this attempt, re-stage the same task.
    reschedule: (id: string) =>
      request<{ ok: boolean; task_id: string; staged: boolean }>('POST', `/blocks/${id}/reschedule`, {}),
    // Phase Z · Z4 — arm/clear the block's background focus cues (tab-closed push).
    armFocusReminders: (id: string) =>
      request<{ ok: boolean; armed: number }>('POST', `/blocks/${id}/focus-reminders`, {}),
    clearFocusReminders: (id: string) =>
      request<{ ok: boolean }>('DELETE', `/blocks/${id}/focus-reminders`),
    // Phase Z · Z7 — the T4 "what's next" line, rendered server-side through the Voice loop.
    whatsNext: (id: string) =>
      request<{ text: string; next: { title: string; start_at: string } | null }>('GET', `/blocks/${id}/whats-next`),
  },

  // ── Patterns (Phase G, G1) — typed, reusable task collections ────────────────
  patterns: {
    list: () => request<{ patterns: Pattern[] }>('GET', '/patterns'),
    // Dead surface (zero callers — see #392); every UI read goes through list().
    get: (id: string) => request<{ pattern: Pattern }>('GET', `/patterns/${id}`),
    create: (body: PatternInput) => request<{ pattern: Pattern }>('POST', '/patterns', body),
    update: (id: string, body: Partial<PatternInput>) =>
      request<{ pattern: Pattern }>('PATCH', `/patterns/${id}`, body),
    delete: (id: string) => request<{ ok: boolean }>('DELETE', `/patterns/${id}`),
    addTask: (id: string, task_id: string, position?: number) =>
      request<{ pattern_id: string; task_ids: string[] }>('POST', `/patterns/${id}/tasks`, { task_id, position }),
    removeTask: (id: string, taskId: string) =>
      request<{ pattern_id: string; task_ids: string[] }>('DELETE', `/patterns/${id}/tasks/${taskId}`),
    // Fast tasks — ritual-local, hidden from the task list (Step 3).
    addFastTask: (id: string, body: { title: string; estimated_minutes?: number }) =>
      request<{ task: Task }>('POST', `/patterns/${id}/fast-tasks`, body),
    removeFastTask: (id: string, taskId: string) =>
      request<{ ok: boolean }>('DELETE', `/patterns/${id}/fast-tasks/${taskId}`),
    // Auto-place the pattern's tasks into today's free gaps (PR-C+, Phase C) —
    // replaces the old "stage into flight-plan" flow. `block_id` scopes to a Plan.
    placeToday: (id: string, body?: { date?: string; block_id?: string | null }) =>
      request<{ result: PlacePatternResult; blocks: Block[] }>('POST', `/patterns/${id}/place-today`, body ?? {}),
    // Three Routine-promotion endpoints (Phase E + F): same backend write path,
    // different sources (a placed Plan's members; a saved template's tasks; a
    // multi-selection of task ids).
    // Dead surface (zero callers — see #392); the UI calls promoteFromPlanTemplate.
    promoteFromPlan: (plan_block_id: string, name?: string) =>
      request<{ pattern: Pattern }>('POST', '/patterns/promote-from-plan', { plan_block_id, name }),
    promoteFromPlanTemplate: (template_id: string, name?: string) =>
      request<{ pattern: Pattern }>('POST', '/patterns/promote-from-plan-template', { template_id, name }),
    promoteFromTasks: (task_ids: string[], name?: string) =>
      request<{ pattern: Pattern }>('POST', '/patterns/promote-from-tasks', { task_ids, name }),
  },

  patternTypes: {
    list: () => request<{ pattern_types: PatternType[] }>('GET', '/pattern-types'),
    create: (body: PatternTypeInput) =>
      request<{ pattern_type: PatternType }>('POST', '/pattern-types', body),
    update: (id: string, body: Partial<PatternTypeInput>) =>
      request<{ pattern_type: PatternType }>('PATCH', `/pattern-types/${id}`, body),
    delete: (id: string) => request<{ ok: boolean }>('DELETE', `/pattern-types/${id}`),
  },

  // ── Flight-plan + two-step Auto (Phase G, G4) ────────────────────────────────
  flightPlan: {
    // `can_undo` is SERVER state (is there a placement run whose blocks still exist?), not
    // a memory of what this tab did — it is what lets the Undo button survive a reload.
    list: () => request<{ flight_plan: FlightPlanItem[]; can_undo?: boolean }>('GET', '/flight-plan'),
    addTask: (task_id: string) =>
      request<{ flight_plan: FlightPlanItem[]; added: number }>('POST', '/flight-plan', { task_id }),
    // Dead surface (zero callers — see #392).
    addPattern: (pattern_id: string) =>
      request<{ flight_plan: FlightPlanItem[]; added: number }>('POST', '/flight-plan', { pattern_id }),
    update: (taskId: string, body: { selected?: boolean; position?: number }) =>
      request<{ flight_plan: FlightPlanItem[] }>('PATCH', `/flight-plan/${taskId}`, body),
    remove: (taskId: string) =>
      request<{ flight_plan: FlightPlanItem[] }>('DELETE', `/flight-plan/${taskId}`),
    reset: () => request<{ ok: boolean; cleared: number }>('POST', '/flight-plan/reset', {}),
  },

  // Explicit two-path Auto: fill proposes candidates; run places them + workday fill.
  auto: {
    // Fill Flight Plan: propose open-task candidates into the staging area. Never places.
    fill: (body?: { date?: string }) =>
      request<{ result: AutoResult; flight_plan: FlightPlanItem[] }>('POST', '/auto/fill', body ?? {}),
    // Auto Schedule: place selected staged items (Plans → direction windows → workday fill).
    // horizon_days (T-SCHED-2): explicitly place across N days; omit to let the server
    // apply the Schedule-mode horizon (planning_horizon_days) in Schedule mode.
    // smart (T9): opt-in — author every horizon day via the LLM loop instead of the
    // default day-0-smart/rest-deterministic split. Gate on `aiAvailable()`.
    run: (body?: { block_id?: string; date?: string; horizon_days?: number; smart?: boolean }) =>
      request<{ result: AutoResult; flight_plan: FlightPlanItem[] }>('POST', '/auto/run', body ?? {}),
    // Undo the last placement run (D2): delete its blocks, re-stage its tasks.
    undo: () =>
      request<{ result: { removed: number; restaged: number }; flight_plan: FlightPlanItem[] }>('POST', '/auto/undo', {}),
  },

  // Phase M B4 — escalation accept/dismiss. reauthor forces an AI re-author of the day
  // (the only reactive LLM path); dismiss drops the outstanding nudge.
  plan: {
    // The outstanding nudge (or null) — the ReplanBanner hydrates from this on mount
    // so a reload re-surfaces a still-open suggestion.
    suggestion: () => request<{ suggestion: ReplanSuggestion | null }>('GET', '/plan/suggestion'),
    reauthor: (date: string) => request<{ ok: boolean; date: string }>('POST', '/plan/reauthor', { date }),
    dismiss: (date: string) => request<{ ok: boolean }>('POST', '/plan/reauthor/dismiss', { date }),
    // §A4: parse a natural-language instruction → pinned blocks + persisted hints
    // (hints are enforced by the next autoplan run: hard tag windows in placement,
    // soft constraint line in smart-mode authoring).
    instruct: (text: string, date?: string) => request<InstructResponse>('POST', '/plan/instruct', { text, date }),
  },

  blockTemplates: {
    list: () => request<{ block_templates: BlockTemplate[] }>('GET', '/block-templates'),
    // AF-8: pass `upsert: true` to update the owner's existing template of the same
    // (case-insensitive) name instead of duplicating it; the response then carries
    // `updated` (true = refreshed an existing template, false = created new).
    create: (body: { name: string; tag?: string; default_minutes?: number; tasks?: TemplateTask[]; upsert?: boolean }) =>
      request<{ block_template: BlockTemplate; updated?: boolean }>('POST', '/block-templates', body),
    update: (id: string, body: { name?: string; tag?: string | null; default_minutes?: number }) =>
      request<{ block_template: BlockTemplate }>('PATCH', `/block-templates/${id}`, body),
    delete: (id: string) => request<{ ok: boolean }>('DELETE', `/block-templates/${id}`),
    instantiate: (id: string, start_at: string, end_at?: string) =>
      request<{ block: Block }>('POST', `/block-templates/${id}/instantiate`, { start_at, end_at }),
    applyToBlock: (id: string, block_id: string) =>
      request<{ ok: boolean }>('POST', `/block-templates/${id}/apply-to-block`, { block_id }),
  },

  tags: {
    list: () => request<{ tags: Tag[] }>('GET', '/tags'),
    create: (name: string, opts?: { kind?: 'direction' | 'intention' | 'category'; directions?: string[]; categories?: string[] }) =>
      request<{ tag: Tag }>('POST', '/tags', { name, ...opts }),
    // PATCH: directions/categories REPLACE membership (drag-move = single target);
    // direction_toggle flips one category↔direction scope; name renames; muted toggles.
    update: (
      id: string,
      body: {
        directions?: string[];
        categories?: string[];
        direction_toggle?: { directionTagId: string; enabled: boolean };
        name?: string;
        muted?: boolean;
        color_token?: string | null;
      },
    ) => request<{ tag: Tag }>('PATCH', `/tags/${id}`, body),
    remove: (id: string) => request<{ ok: boolean }>('DELETE', `/tags/${id}`),
  },

  prefs: {
    get: () => request<{ prefs: Prefs }>('GET', '/prefs'),
    update: (body: Partial<Prefs>) => request<{ prefs: Prefs; pruned?: number }>('PATCH', '/prefs', body),
  },

  // Phase P · P2 — Clear Date Range. `dry_run:true` previews counts; otherwise applies
  // (server snapshots first). Open-ended (no end) stops repeats forever from `start`;
  // bounded skips just the window.
  planner: {
    clearRange: (body: { start: string; end?: string; dry_run?: boolean }) =>
      request<ClearRangeResult>('POST', '/planner/clear', body),
  },

  // ── Notifications + Web Push (Phase H) ───────────────────────────────────────
  push: {
    vapidKey: () => request<{ key: string }>('GET', '/push/vapid-key'),
    subscribe: (subscription: PushSubscriptionJSON) => request<{ ok: boolean }>('POST', '/push/subscribe', { subscription }),
    unsubscribe: (endpoint: string) => request<{ ok: boolean }>('DELETE', '/push/subscribe', { endpoint }),
  },
  reminders: {
    list: () => request<{ reminders: Reminder[] }>('GET', '/reminders'),
    create: (body: ReminderInput) => request<{ reminder: Reminder }>('POST', '/reminders', body),
    remove: (id: string) => request<{ ok: boolean }>('DELETE', `/reminders/${id}`),
    snooze: (id: string, minutes: number) => request<{ reminder: Reminder }>('POST', `/reminders/${id}/snooze`, { minutes }),
  },

  memory: {
    // Dead surface (zero callers — see #392); the UI reads the richer integrations().
    status: () => request<MemoryStatus>('GET', '/memory/status'),
    sync: () => request<{ ok: boolean; syncedAt?: string }>('POST', '/memory/sync', {}),
    // AA0 — CI-Server connection (pull). api_key travels once on connect; it is
    // stored KEK-encrypted server-side and never echoed back.
    connect: (body: { url: string; api_key?: string }) => request<MemoryStatus>('POST', '/memory/connect', body),
    // AA0b — begin the CI-Portal SSO connect flow. Returns the authorize URL for a
    // top-level browser navigation (the callback stores an offline_access refresh token).
    ciportalStart: (native = false) => request<{ url: string }>('GET', `/memory/ciportal/start${native ? '?native=1' : ''}`),
    // (No `disconnect` wrapper: memory is dropped through the one provider-agnostic
    // route, api.connections.disconnect('ci_memory', account). POST /memory/disconnect
    // still exists server-side — it answers with the full MemoryStatus — but delegates
    // to the same implementation, so the UI has no reason to prefer it.)
    // AA1 — manual "pull suggestions now" trigger.
    // Dead surface (zero callers — see #392) — the intended manual 'pull now' trigger
    // if ever surfaced; suggestions only arrive via the memory_suggest cron today.
    suggest: () => request<MemorySuggestResult>('POST', '/memory/suggest', {}),
  },

  jobs: {
    list: () => request<{ jobs: Job[] }>('GET', '/jobs'),
    run: (id: string) => request<{ ok: boolean; message: string }>('POST', `/jobs/${id}/run`, {}),
    // FTUE · T12 — the owner's own ingest, right now (write-scoped, NOT admin-gated,
    // unlike run() above). Awaited: the wizard shows a real per-kind result.
    runNow: () => request<{ ok: boolean; ran: RunNowOutcome[] }>('POST', '/jobs/run-now', {}),
  },

  schedule: { run: (date?: string) => request<unknown>('POST', '/schedule/run', { date }) },

  summary: {
    get: (date?: string) => {
      const q = date ? `?date=${date}` : '';
      return request<DaySummary>('GET', `/summary${q}`);
    },
    refresh: (date: string) => request<DaySummary>('GET', `/summary?date=${date}&refresh=1`),
    // Phase O · O0 — Today's Brief top-tasks list (non-habit, non-routine, day-ranked).
    topTasks: (date: string) => request<{ tasks: TopTask[] }>('GET', `/summary/top-tasks?date=${date}`),
  },

  calibration: {
    // Phase Z · Z6 — suggest-only estimate nudge (404s when Time-Sense is off →
    // callers treat any failure as "no suggestion").
    suggest: (taskId: string) =>
      request<{ suggestion: EstimateSuggestion | null }>('GET', `/calibration/suggest/${taskId}`),
    // #390 — the §2.3 hybrid confirm workflow: the system detects divergent tag-combo
    // biases; a POSTed pin is the explicit human confirmation that persists (and
    // triggers an immediate recompute). All three 404 when Time-Sense is off.
    scopes: () => request<CalibrationScopes>('GET', '/calibration/scopes'),
    addPin: (tag_ids: string[]) =>
      request<{ ok: boolean; scope_ref: string }>('POST', '/calibration/pins', { tag_ids }),
    /** scope_ref is a '+'-joined tag-id tuple — encode it (the '+' survives no raw URL). */
    removePin: (scopeRef: string) =>
      request<{ ok: boolean }>('DELETE', `/calibration/pins/${encodeURIComponent(scopeRef)}`),
  },

  review: {
    week: (anchor?: string) => {
      const q = anchor ? `?anchor=${anchor}` : '';
      return request<WeekReview>('GET', `/review/week${q}`);
    },
    month: (end?: string) => {
      const q = end ? `?end=${end}` : '';
      return request<MonthReview>('GET', `/review/month${q}`);
    },
    calibration: () => request<Calibration>('GET', '/calibration'),
    // The top-bar refresh: run the review sweep now (owner-scoped review_day engine).
    // Auto-defers past-due tasks, revives stuck 'missed' one-offs, and (Schedule mode)
    // places everything reopened into its new day.
    sweep: () =>
      request<{ result: { missed: number; deferred: number; revived: number; placed: number; restaged: number } }>(
        'POST', '/review/sweep', {},
      ),
  },

  llm: {
    // Force a live Ollama probe, bypassing the server's PROBE_TTL_MS cache, then throw
    // the payload away — the caller re-reads the richer integrations() right after.
    // This replaced a zero-caller `status()` wrapper over the same route: the route is a
    // real diagnostic endpoint and stays, but the only thing the UI needs from it is the
    // cache bust behind Settings → "Re-check", so the wrapper says that instead.
    recheck: () => request<unknown>('GET', '/llm/status?fresh=1'),
    integrations: () => request<Integrations>('GET', '/integrations'),
  },

  priorities: {
    list: () => request<{ priorities: Priority[] }>('GET', '/priorities'),
    save: (priorities: Priority[]) => request<{ priorities: Priority[] }>('POST', '/priorities', { priorities }),
    history: () => request<BalanceHistory>('GET', '/priorities/history'),
  },

  patternBlocks: {
    list: () => request<{ workday: PatternWindows; weekend: PatternWindows }>('GET', '/pattern-blocks'),
    forDay: (dayType: string) => request<{ windows: PatternWindows }>('GET', `/pattern-blocks/${dayType}`),
    forDate: (date: string) => request<{ date: string; dayType: string; windows: PatternWindows; overriddenDirections: string[] }>('GET', `/pattern-blocks/date/${date}`),
    set:  (dirTagId: string, dayType: string, ranges: Omit<PatternRange, 'id'>[]) =>
            request<{ ranges: PatternRange[] }>('PUT', `/pattern-blocks/${dirTagId}/${dayType}`, { ranges }),
    setForDate: (dirTagId: string, date: string, ranges: Omit<PatternRange, 'id'>[]) =>
            request<{ ranges: PatternRange[] }>('PUT', `/pattern-blocks/date/${date}/${dirTagId}`, { ranges }),
    clearDate: (date: string) => request<{ ok: boolean }>('DELETE', `/pattern-blocks/date/${date}`),
  },

  // Day types (T-SCHED-3): the catalog, the weekly default map (dow→key), and
  // per-date overrides. resolveDayType picks which pattern_blocks windows Auto uses.
  // Phase 7 — day-type conflicts and the confirmed reflow. `conflicts` and `preview`
  // are reads; only `apply` mutates, which is the feature's whole contract.
  dayReflow: {
    conflicts: (date: string) =>
      request<DayConflictReport>('GET', `/days/${date}/conflicts`),
    preview: (date: string) =>
      request<ReflowProposal>('GET', `/days/${date}/reflow/preview`),
    apply: (date: string) =>
      request<{ moved: number; unscheduled: number; restaged: number }>('POST', `/days/${date}/reflow/apply`),
  },

  dayTypes: {
    list: () => request<{ day_types: DayType[] }>('GET', '/day-types'),
    resolve: (date: string) => request<{ date: string; key: string; source: 'assignment' | 'map' | 'default' }>('GET', `/day-types/resolve/${date}`),
    create: (key: string, name: string) => request<{ day_type: DayType }>('POST', '/day-types', { key, name }),
    rename: (id: string, name: string) => request<{ day_type: DayType }>('PATCH', `/day-types/${id}`, { name }),
    remove: (id: string) => request<{ ok: boolean }>('DELETE', `/day-types/${id}`),
    weekMap: () => request<{ map: Record<number, string> }>('GET', '/day-types/week-map'),
    setWeekMap: (map: Record<number, string>) => request<{ map: Record<number, string> }>('PUT', '/day-types/week-map', { map }),
    // Dead surface (zero callers — see #392).
    assignments: () => request<{ assignments: Record<string, string> }>('GET', '/day-types/assignments'),
    assign: (date: string, dayTypeKey: string) =>
      request<{ date: string; day_type_key: string }>('PUT', `/day-types/assignments/${date}`, { day_type_key: dayTypeKey }),
    clearAssignment: (date: string) => request<{ ok: boolean }>('DELETE', `/day-types/assignments/${date}`),
  },

  patternPrefs: {
    list: (): Promise<PatternPrefsResponse> =>
      request<PatternPrefsResponse>('GET', '/pattern-prefs'),
    set: (patternTagId: string, patch: Partial<PatternPref>): Promise<{ pref: PatternPref }> =>
      request<{ pref: PatternPref }>('PUT', `/pattern-prefs/${patternTagId}`, patch),
  },

  connectionPrefs: {
    list: (): Promise<ConnectionPrefsResponse> =>
      request<ConnectionPrefsResponse>('GET', '/connection-prefs'),
    // Accounts are email addresses — encode so '@'/'+' survive the path.
    set: (provider: string, account: string, patch: Partial<ConnectionPref>): Promise<{ pref: ConnectionPref }> =>
      request<{ pref: ConnectionPref }>('PUT', `/connection-prefs/${encodeURIComponent(provider)}/${encodeURIComponent(account)}`, patch),
  },
  categoryPrefs: {
    list: (): Promise<CategoryPrefsResponse> =>
      request<CategoryPrefsResponse>('GET', '/category-prefs'),
    set: (categoryTagId: string, patch: Partial<CategoryPref>): Promise<{ pref: CategoryPref }> =>
      request<{ pref: CategoryPref }>('PUT', `/category-prefs/${categoryTagId}`, patch),
  },

  backup: {
    import: (json: unknown) =>
      request<{ imported: Record<string, number> }>('POST', '/import', json),
  },

  // ── Phase L: field-level sync batch endpoint ────────────────────────────────
  sync: {
    // The route answers `{ results }` (server routes/sync.ts), not a bare array.
    // This was typed as the array for a long time, so `for (const r of results)` in
    // the flush loop threw before a single op could be acked — every op stayed
    // 'inflight' and the outbox only ever grew. Unwrap here so the declared type
    // and the wire format agree.
    apply: (ops: SyncOp[]) =>
      request<{ results: (SyncResult | SyncError)[] }>('POST', '/sync', { ops })
        .then((r) => r.results),
    // The polling twin of the SSE stream, for the app shell (lib/live-poll.ts). Leave
    // `since` out to ask where "now" is; an old server answers 404.
    changes: (since?: number) =>
      request<SyncChanges>('GET', `/sync/changes${since === undefined ? '' : `?since=${since}`}`),
  },

  // ── Phase N0: daily + weekly goals (reflections table) ───────────────────────
  reflections: {
    get: (period: string) =>
      request<ReflectionsResponse>('GET', `/reflections?period=${encodeURIComponent(period)}`),
    setToday: (body: ReflectionWrite & { period_key: string }) =>
      request<{ ok: boolean }>('PUT', '/reflections/today', body),
    setWeekly: (position: 0 | 1 | 2, body: ReflectionWrite & { period_key: string }) =>
      request<{ ok: boolean }>('PUT', `/reflections/weekly/${position}`, body),
    setDone: (kind: 'today_goal' | 'weekly_goal', position: number, period_key: string, done: boolean) =>
      request<{ ok: boolean }>('POST', `/reflections/${kind}/${position}/done`, { period_key, done }),
    // Dead surface (zero callers — see #392); goals are cleared via empty-body set*.
    delete: (kind: 'today_goal' | 'weekly_goal', position: number, period_key: string) =>
      request<{ ok: boolean }>('DELETE', `/reflections/${kind}/${position}?period_key=${encodeURIComponent(period_key)}`),
    // Phase O · O1 — the one-per-day free-text note. Empty body deletes.
    setNote: (period_key: string, body: string) =>
      request<{ ok: boolean }>('PUT', '/reflections/note', { period_key, body }),
    // Phase O · O1 — dates in [from, to] that have a day note (calendar dots).
    notedDays: (from: string, to: string) =>
      request<{ dates: string[] }>('GET', `/reflections/notes?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
    // #389 — the EOD Alignment narrative (Time-Sense; 404 when the flag is off).
    // open() authors it (idempotent: an existing row returns as-is with llm null
    // unless refresh); llm is true iff the MODEL wrote the prose — the badge's truth.
    openEvening: (period_key: string, refresh?: boolean) =>
      request<{ period_key: string; body: string; llm: boolean | null; created: boolean }>(
        'POST', '/reflections/evening/open', { period_key, ...(refresh ? { refresh: true } : {}) }),
    /** Hand-edit the narrative. An EMPTY body deletes it (the server's contract). */
    setEvening: (period_key: string, body: string) =>
      request<{ ok: boolean }>('PUT', '/reflections/evening', { period_key, body }),
  },

  // ── Phase O · O2/O3: the five-star day score ─────────────────────────────────
  stars: {
    // One range call backs a whole calendar month; per date: frozen row or live.
    range: (from: string, to: string) =>
      request<DayStar[]>('GET', `/stars?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
  },

  // ── Phase N1: objectives ──────────────────────────────────────────────────────
  objectives: {
    /** The live tree. `{ archived: '1' }` returns the archive instead — a FLAT list. */
    list: (params?: { archived?: '1' }) =>
      request<{ objectives: Objective[] }>('GET', `/objectives${params?.archived ? '?archived=1' : ''}`),
    /** Returns the RAW row — the tree-only computed fields come from `list` alone. */
    create: (body: ObjectiveInput) => request<{ objective: ObjectiveRecord }>('POST', '/objectives', body),
    update: (id: string, body: Partial<ObjectiveInput>) => request<{ objective: ObjectiveRecord }>('PATCH', `/objectives/${id}`, body),
    /** ARCHIVES (0129) — the objective is kept and restorable, not destroyed. */
    delete: (id: string) => request<{ ok: boolean }>('DELETE', `/objectives/${id}`),
    restore: (id: string) => request<{ ok: boolean }>('POST', `/objectives/${id}/restore`, {}),
    /** Request permanent deletion — reversible until `purge_after`. */
    purge: (id: string) => request<{ ok: boolean; purge_after: string }>('POST', `/objectives/${id}/purge`, {}),
    /** The reversal — cancel a pending permanent deletion. */
    cancelPurge: (id: string) => request<{ ok: boolean }>('DELETE', `/objectives/${id}/purge`),
    linkTask: (id: string, task_id: string) => request<{ ok: boolean }>('POST', `/objectives/${id}/tasks`, { task_id }),
    createTask: (id: string, title: string) => request<{ task: Task }>('POST', `/objectives/${id}/tasks/create`, { title }),
    unlinkTask: (id: string, task_id: string) => request<{ ok: boolean }>('DELETE', `/objectives/${id}/tasks/${task_id}`),
    moveTask: (sourceObjectiveId: string, taskId: string, targetObjectiveId: string) =>
      request<{ ok: boolean }>('POST', `/objectives/${sourceObjectiveId}/tasks/${taskId}/move`, { target_objective_id: targetObjectiveId }),
    board: {
      list: () => request<ObjectiveBoard>('GET', '/objectives/board'),
      addColumn: (name: string) => request<{ column: ObjectiveBoardColumn }>('POST', '/objectives/board/columns', { name }),
      removeColumn: (id: string) => request<{ ok: boolean }>('DELETE', `/objectives/board/columns/${encodeURIComponent(id)}`),
      moveTask: (taskId: string, columnId: string, beforeTaskId?: string) =>
        request<{ ok: boolean }>('POST', `/objectives/board/tasks/${encodeURIComponent(taskId)}/move`, {
          column_id: columnId, before_task_id: beforeTaskId,
        }),
    },
    // Dead surface (zero callers — see #392); progress recomputes server-side on link
    // and task changes — no UI needs the manual kick.
    recompute: (id: string) => request<{ ok: boolean }>('POST', `/objectives/${id}/recompute`),
  },

  // ── FTUE · T1: plan-my-week session log ───────────────────────────────────────
  planWeek: {
    session: {
      open: (entry_branch: PlanWeekEntryBranch) =>
        request<{ session: PlanningSession }>('POST', '/plan-week/sessions', { entry_branch }),
      /** Newest first — the order the Logs tab renders. */
      list: () => request<{ sessions: PlanningSession[] }>('GET', '/plan-week/sessions'),
      get: (id: string) => request<{ session: PlanningSession }>('GET', `/plan-week/sessions/${id}`),
      /** `ts` is stamped server-side when omitted, so the log isn't ordered by a client clock. */
      append: (id: string, message: PlanWeekMessage) =>
        request<{ session: PlanningSession }>('PATCH', `/plan-week/sessions/${id}`, { message }),
      close: (id: string, patch: { status: PlanWeekSessionStatus; summary?: string; llm_used?: boolean }) =>
        request<{ session: PlanningSession }>('PATCH', `/plan-week/sessions/${id}`, patch),
      remove: (id: string) => request<{ ok: boolean }>('DELETE', `/plan-week/sessions/${id}`),
    },
    /**
     * T3 preview — read-only; writes nothing, so it is safe to re-run per horizon change.
     * Takes no start date on purpose: `/api/auto/fill` always stages against the owner's
     * today, so the preview anchors on the same day and echoes it back as `start`.
     */
    candidates: (params: { horizon: number }) =>
      request<PlanWeekCandidates>('GET', `/plan-week/candidates?horizon=${params.horizon}`),
    /** T5 recap — one request for the whole week. Omit `anchor` for the week that just ended. */
    review: (anchor?: string) =>
      request<PlanWeekReview>('GET', `/plan-week/review${anchor ? `?anchor=${anchor}` : ''}`),
    /** T7 — never rejects on Ollama being down; the server degrades to `source: 'fallback'`
     *  and echoes `fallbackQuestion`/`fallbackOptions` back verbatim. Call only when
     *  `aiAvailable()` is true — when false, use the branch's local fixed top-3 directly. */
    nextStep: (input: PlanWeekNextStepInput) =>
      request<PlanWeekNextStep>('POST', '/plan-week/next-step', input),
    /** T8 — parse-only: reuses `parseInstruction`, never applies. `date` defaults to
     *  today server-side when omitted. Call only when `aiAvailable()` is true — there is
     *  no deterministic fallback parser. */
    parse: (text: string, date?: string) =>
      request<PlanWeekParseResponse>('POST', '/plan-week/parse', { text, date }),
    /** T10 — collapses the given session ids into one prose summary; always works
     *  offline (degrades to a deterministic digest, `source: 'fallback'`). Non-
     *  destructive — no source session is deleted. */
    consolidateSessions: (ids: string[]) =>
      request<{ summary: string; source: 'model' | 'fallback' }>('POST', '/plan-week/sessions/consolidate', { ids }),
  },

  // ── Auth (U1/U2/U3) ──────────────────────────────────────────────────────────
  // Session lives in an httpOnly cookie set by the server; same-origin fetch sends
  // it automatically, so these need no token handling. `config` is public (the
  // pre-login mode probe); `me` 401s when unauthenticated.
  auth: {
    config: () => request<AuthConfigResponse>('GET', '/auth/config'),
    me: () => request<AuthMe>('GET', '/auth/me'),
    login: (username: string, password: string) =>
      request<{ ok: boolean }>('POST', '/auth/login', { username, password }),
    mobileComplete: (ticket: string, codeVerifier: string) =>
      request<{ ok: boolean }>('POST', '/auth/ciportal/mobile-complete', { ticket, code_verifier: codeVerifier }),
    logout: () => request<{ ok: boolean }>('POST', '/auth/logout'),
    // V — password reset (local sign-in). reset-request always resolves to a neutral 200.
    // `delivery`/`message` are config-derived only (email vs. server-log fallback when
    // SMTP is unconfigured) — never account-derived, so anti-enumeration holds.
    resetRequest: (identifier: string) =>
      request<{ ok: boolean; delivery: 'email' | 'log'; message: string }>('POST', '/auth/reset-request', { identifier }),
    reset: (token: string, newPassword: string) =>
      request<{ ok: boolean }>('POST', '/auth/reset', { token, newPassword }),
    // B2 — local self-serve sign-up. `signupRequirements` is public and config-derived
    // (is the page on at all; is an invite code needed). `signup` creates the account
    // and sets the session cookie: 404 when off, 400 for a bad/spent code or invalid
    // input, 409 when the username is taken, 429 when rate-limited.
    signupRequirements: () => request<SignupRequirements>('GET', '/auth/signup/requirements'),
    signup: (body: SignupBody) =>
      request<{ ok: boolean; ownerId: string; role: OwnerRole }>('POST', '/auth/signup', body),
  },

  // V — the authenticated owner's own account settings (backup reset-email + profile).
  owner: {
    setBackupEmail: (backupEmail: string | null) =>
      request<{ ok: boolean; backup_email: string | null }>('PATCH', '/owner/backup-email', { backup_email: backupEmail }),
    updateProfile: (body: { name?: string; email?: string | null; username?: string }) =>
      request<{ ok: boolean; name: string; email: string | null; username: string | null }>('PATCH', '/owner/profile', body),
  },

  // In-app Google connection setup (admin-gated; GET 403s for non-admin credentials).
  googleConfig: {
    get: () => request<GoogleConfigState>('GET', '/google-config'),
    save: (body: { client_id?: string; client_secret?: string | null; enabled: boolean; mode?: 'live' | 'fixture' }) =>
      request<GoogleConfigState>('PUT', '/google-config', body),
  },

  /**
   * FTUE "Try with sample data" — installs a small, curated, wholly generic set (three
   * tasks, five habits, one objective with its steps, and a Deep-work Time Block on
   * today). Idempotent: a second call returns `skipped` instead of duplicating it.
   *
   * This used to be `googleConfig.save({ mode: 'fixture' })` followed by an ingest run,
   * which quietly left the owner with a connector configured that they never chose.
   */
  demo: {
    sampleData: () =>
      request<{ tasks: number; habits: number; objectives: number; blocks: number; skipped?: string }>(
        'POST', '/demo/sample-data',
      ),
  },

  // FTUE · T12 (#348) — the Google OAuth connect flow, lifted out of Settings.tsx's
  // own raw fetch() calls (marked "(assumed)" in comments there) so it's a typed,
  // shared contract like every other endpoint in this file, instead of a bespoke
  // fetch duplicated once for Settings and once for the onboarding wizard.
  oauth: {
    // Connect only. Disconnecting is provider-agnostic — api.connections.disconnect
    // (the server-side DELETE /api/oauth/google/accounts/:account duplicate is gone).
    googleStart: (native = false) => request<{ url: string }>('GET', `/oauth/google/start${native ? '?native=1' : ''}`),
  },

  // T13 (#349) — provider-agnostic connection surface for the Settings Connections tab.
  // `list` returns ConnectionRecord[] — one shape for every provider (google, ci_memory,
  // …), no token material and no raw status column; `disconnect` is THE disconnect route
  // for any stored provider (Google also revokes server-side).
  connections: {
    list: () => request<{ connections: ConnectionRecord[] }>('GET', '/connections'),
    disconnect: (provider: string, account: string) =>
      request<{ disconnected: { provider: string; account: string } }>(
        'DELETE',
        `/connections/${encodeURIComponent(provider)}/${encodeURIComponent(account)}`,
      ),
  },

  // Phase AG — operator account management (operator-gated; 403s for everyone else).
  // Onboarding is by email invite: create mints a password-less account and sends a
  // set-your-password link; with no SMTP the link comes back for the operator to
  // forward. `invite` (re)sends it — a fresh invite or a reset link, by state.
  accounts: {
    list: () => request<{ accounts: OwnerAccount[] }>('GET', '/accounts'),
    create: (body: { username: string; email: string; name?: string; role?: OwnerRole }) =>
      request<{ account: OwnerAccount; invite: InviteResult }>('POST', '/accounts', body),
    invite: (id: string) => request<{ ok: boolean; invite: InviteResult }>('POST', `/accounts/${id}/invite`),
    update: (id: string, body: { role?: OwnerRole; name?: string; email?: string | null }) =>
      request<{ account: OwnerAccount }>('PATCH', `/accounts/${id}`, body),
    delete: (id: string) => request<{ ok: boolean }>('DELETE', `/accounts/${id}`),
    // B2 — invite codes for /signup (AUTH_SIGNUP=invite). `create` returns the raw
    // code exactly once; the list only ever carries status + note (hashed at rest).
    // `create` 409s when the policy isn't `invite` (open needs no code; off can't use one).
    signupCodes: {
      list: () => request<{ codes: SignupCode[] }>('GET', '/accounts/signup-codes'),
      create: (note?: string) =>
        request<{ code: string; signupCode: SignupCode }>('POST', '/accounts/signup-codes', { note: note ?? null }),
      revoke: (id: string) => request<{ ok: boolean; signupCode: SignupCode }>('DELETE', `/accounts/signup-codes/${id}`),
    },
  },

  // People on work (0151) — the person directory behind both the Responsible and the
  // Beneficiaries fields. Available to every signed-in session, unlike `accounts`
  // above: naming somebody on a task is ordinary use, not administration.
  people: {
    list: () => request<{ people: Person[] }>('GET', '/people'),
    create: (body: { display_name: string; emails?: string[] }) =>
      request<{ person: Person }>('POST', '/people', body),
    update: (id: string, body: { display_name?: string; confirmed?: boolean; emails?: string[]; notes?: string | null }) =>
      request<{ person: Person }>('PATCH', `/people/${id}`, body),
    delete: (id: string) => request<void>('DELETE', `/people/${id}`),
    merge: (id: string, mergeId: string) =>
      request<{ person: Person }>('POST', `/people/${id}/merge`, { merge_id: mergeId }),
    /** The `us` roster. Pure read — picking is what materializes a directory row. */
    accounts: () => request<{ accounts: AccountRosterEntry[] }>('GET', '/people/accounts'),
    /** Find-or-create the directory row for an account. Idempotent; call it freely
     *  whenever the user picks somebody off the roster. */
    fromAccount: (accountId: string) =>
      request<{ person: Person }>('POST', `/people/accounts/${accountId}`),
    shares: {
      list: () => request<{ invites: SharedPlannerInvite[] }>('GET', '/people/shares'),
      create: (email: string, items: SharedPlannerItem[]) =>
        request<{ invite: SharedPlannerInvite; delivery: 'email' | 'link'; invite_link?: string }>('POST', '/people/shares', { email, items }),
      update: (id: string, items: SharedPlannerItem[]) =>
        request<{ invite: SharedPlannerInvite }>('PATCH', `/people/shares/${id}`, { items }),
      resend: (id: string) => request<{ ok: boolean; delivery: 'email' | 'link'; invite_link?: string }>('POST', `/people/shares/${id}/resend`, {}),
      revoke: (id: string) => request<{ ok: boolean }>('DELETE', `/people/shares/${id}`),
    },
  },
};

export interface SchedulingActionPreference {
  action: string;
  good_probability: number;
  samples: number;
  confidence: number;
  preferred_time_band: string | null;
  time_samples: number;
  preferred_window_type: string | null;
}

export interface SchedulingTimePreference {
  band: string;
  good_probability: number;
  samples: number;
  confidence: number;
}

export interface SchedulingSuggestion {
  task_id: string;
  title: string;
  priority: number;
  estimated_minutes: number | null;
  due_at: string | null;
  action: string | null;
  probability_good: number;
  confidence: number;
  samples: number;
  preferred_time_band: string | null;
  reason: string;
}

export interface SchedulingPreferenceSnapshot {
  history_days: number;
  history_samples: number;
  action_preferences: SchedulingActionPreference[];
  time_preferences: SchedulingTimePreference[];
  suggestions: SchedulingSuggestion[];
}

/** How an account invite went out: emailed, or handed back as a link (no SMTP). */
export type InviteResult = { delivery: 'email'; to: string } | { delivery: 'link'; link: string };

export interface GoogleConfigState {
  source: 'env' | 'app' | 'off';
  mode: 'live' | 'fixture' | 'off';
  envPinned: boolean;
  kekAvailable: boolean;
  clientId: string | null;
  hasClientSecret: boolean;
  enabled: boolean;
  redirectUri: string;
}

export type AuthMode = 'test' | 'standalone' | 'sso';
/**
 * A4 — which sign-up affordance the login screen offers. `portal` whenever Companion
 * Portal is on (B1: the portal owns sign-up); otherwise the local policy (B2:
 * `invite` = /signup with a code, `open` = /signup without) or `off`.
 */
export type AuthSignupAffordance = 'portal' | 'invite' | 'open' | 'off';
export interface AuthConfigResponse {
  mode: AuthMode;
  /** @deprecated still sent for clients built before `portal` / `local`; this client reads those. */
  disableOidc: boolean;
  /** "Continue with Companion Portal" is available (mode sso, OIDC not disabled). */
  portal: boolean;
  /** Username/password login is available (mode sso — both sub-modes since A3). */
  local: boolean;
  signup: AuthSignupAffordance;
}
/** B2 — what /signup needs before it renders (public, config-derived only). */
export interface SignupRequirements {
  enabled: boolean;
  codeRequired: boolean;
}
export interface SignupBody {
  name: string;
  username: string;
  email: string;
  password: string;
  /** Required when `SignupRequirements.codeRequired`; ignored under AUTH_SIGNUP=open. */
  code?: string;
}
/** B2 — one invite code as the operator sees it. Never the raw code (shown once at mint). */
export interface SignupCode {
  id: string;
  note: string | null;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  usedByName: string | null;
  revokedAt: string | null;
  status: 'active' | 'used' | 'revoked' | 'expired';
}
export interface AuthMe {
  ownerId: string;
  name: string;
  email: string | null;
  username: string | null;
  backupEmail: string | null; // V — fallback password-reset destination
  role: OwnerRole; // Phase AG — operator/member/viewer
  isOperator: boolean; // derived server-side: role === 'operator'
}
// Phase AG — the operator/tenant role split (docs/AG-multitenant-rbac.md).
export type OwnerRole = 'operator' | 'member' | 'viewer' | 'guest';
export interface OwnerAccount {
  id: string;
  name: string;
  username: string | null;
  email: string | null;
  role: OwnerRole;
  // false ⇒ either OIDC-only (no username; signs in via CI-Portal) OR a local
  // account whose invite hasn't been accepted yet ("invite pending" in the UI).
  hasPassword: boolean;
}
/** True when this deployment gates the SPA behind a login screen (U3). */
export function authGateActive(cfg: AuthConfigResponse): boolean {
  return cfg.mode === 'sso';
}
/** Where the "Continue with Companion Portal" button sends the browser (a top-level nav, not fetch). */
export const CIPORTAL_START = `${BASE}/auth/ciportal/start`;

// ── Types ────────────────────────────────────────────────────────────────────
export interface Block {
  id: string; task_id?: string; title: string; block_kind: string;
  tag?: string | null; // top-level/grouping tag (G3); set on 'timeblock' containers
  secondary_tags?: string[]; // Phase 5: diluted secondary tags (entity_tags level>1)
  // CON-4 recurring Time Blocks: a template carries recurrence_rule; rendered rows
  // are materialized instances (recurrence_parent_id + occurrence_date set).
  recurrence_rule?: string | null;
  recurrence_dtstart?: string | null;
  recurrence_parent_id?: string | null;
  occurrence_date?: string | null;
  // Plan/Concept container typing (0019). block_type is set on 'timeblock' containers.
  block_type?: 'scheduled' | 'someday' | null;
  goal_start_date?: string | null; // YYYY-MM-DD goal day for concepts (null = someday)
  duration_minutes?: number | null; // concept duration (no start/end semantics)
  note?: string | null; // optional saved note on a Plan/Concept container (0021)
  parent_block_id?: string | null; // the containing Plan for a member task block (PR-C / 0023)
  category_id?: string | null; // LEGACY single category column — retired from the write path (0135); read `categories`
  categories?: string[]; // Phase B: EFFECTIVE category names (own rows, else the task's), position order
  texture_enabled?: boolean; // Phase B (0135): per-element texture toggle (default on)
  texture_color_token?: string | null; // Phase B (0135): colour override; null ⇒ derive from categories
  // People on work (0151). EFFECTIVE sets: the block's own rows, else (task-backed,
  // none of its own) the task's — each set inherited independently.
  responsible?: Person[];
  beneficiaries?: Person[];
  // Whether the set above is the TASK's rather than this block's own. Not derivable
  // client-side: an empty set means "nobody" when pinned and "inherit" when not.
  responsible_inherited?: boolean;
  beneficiaries_inherited?: boolean;
  color_token?: string | null; // frozen category color stamped at create-time — forward-only (0069)
  rationale?: string | null; // §A3 "why now" — joined from daily_plan via block_id (AI-authored placements only)
  start_at: string; end_at: string; is_locked: boolean; is_auto: boolean;
  all_day?: boolean; // all-day events render in a pinned header lane (0010); absent ⇒ false (pre-migration)
  source_kind: string; status: string; created_at: string;
  // Which connection mirrored this block in (null for anything created locally).
  // `source_kind` says 'google' but not WHICH account, and per-connection colour /
  // texture is meaningless without the account.
  source_provider?: string | null;
  source_account?: string | null;
}

// ── Phase G: patterns, flight-plan, block templates ───────────────────────────
/** A pattern type: Routine ▢ / Habit ◯ / Ritual △ (+ user-defined). icon_shape drives textures. */
export interface PatternType {
  id: string; owner_id: string; name: string;
  icon_shape: string;                    // square | circle | triangle | <custom>
  reminder_config: unknown | null;       // per-type reminder defaults (Phase H reads)
  is_builtin: boolean;
  // Per-type display/config defaults (0017).
  color_token: string | null;            // CI-Hub token key (e.g. 'chart-1'); null = default
  texture: string | null;                // motif override; null = derive from tag
  default_est_minutes: number | null;    // default est for this category
  notify: boolean;                       // per-type reminder toggle (Phase H fires)
}

export interface PatternTypeInput {
  name: string; icon_shape: string;
  reminder_config?: unknown;
  color_token?: string | null; texture?: string | null;
  default_est_minutes?: number | null; notify?: boolean;
}

/**
 * A pattern: a typed, reusable, many-to-many collection of tasks. Habit + Routine
 * patterns may carry an RRULE (PR-C+ / 0025); Ritual patterns may not (flag-off
 * in V1, server returns 422 if asked). A non-null `recurrence_rule` is what the
 * 06:00 `place_patterns` cron expands daily.
 */
export interface Pattern {
  id: string; owner_id: string; type_id: string | null;
  // AF-11: `tag` is the LEGACY authored column (always null after migration 0120);
  // `directions`/`intentions` are DERIVED server-side — the union of member tasks'
  // tags, kind-classified. Multiple directions per routine are legal.
  name: string; tag: string | null; notes: string | null;
  directions: string[]; intentions: string[];
  recurrence_rule: string | null; recurrence_dtstart: string | null;
  /** #391 (0133) — per-ITEM colour token; null = inherit the type's colour. */
  color_token: string | null;
  created_at: string; task_ids: string[];
}

// AF-11: no `tag` — routines author no tags (the server accepts-and-ignores one
// from old clients; new code must not send it).
export interface PatternInput {
  type_id?: string | null; name: string;
  notes?: string | null; task_ids?: string[];
  recurrence_rule?: string | null; recurrence_dtstart?: string | null;
  /** #391 — per-item colour; explicit null clears (inherit the type's). */
  color_token?: string | null;
}

/** A flight-plan row: a staged task (+ its nominating source). */
export interface FlightPlanItem {
  task_id: string; selected: boolean; position: number;
  source_kind: string; source_ref: string | null; added_at: string;
  title: string; priority: number | null; estimated_minutes: number | null; status: string;
  is_recurring?: boolean;
}

/** Result of POST /api/auto/run — `fill` (step 1) proposes; `place` (step 2) schedules. */
export interface AutoResult {
  step: 'fill' | 'place';
  candidatesAdded?: number;              // step 1
  blocksCreated?: number; placed?: number; unplaced?: number; // step 2
  days?: number;                          // T-SCHED-2: Schedule-mode horizon span (>1 only)
  llm?: boolean;                         // T9: true iff at least one authored day used the LLM loop
}

/** Phase M B1/B3: one block a reactive reflow moved (its before/after windows). */
export interface BlockMove {
  block_id: string;
  task_id: string;
  before: { start_at: string; end_at: string };
  after: { start_at: string; end_at: string };
}

/**
 * Phase M B3: the `schedule:done` SSE payload — what a reactive reflow changed.
 * Mirrors the server's ReflowDiff (auto-defense.ts) plus the trigger `reason`.
 */
export interface ReplanDiff {
  reason?: string;
  moved: BlockMove[];
  removed: { block_id: string; task_id: string }[];
  added: { block_id: string; task_id: string }[];
  unplaced: string[];
}

/** Phase M B4: an outstanding "re-plan with AI?" nudge (the `replan:suggested` payload). */
export interface ReplanSuggestion {
  date: string;
  reason?: string;
  summary?: string;
}

/** Phase M A4: a parsed NL planning instruction. Pins are applied as locked blocks;
 *  hints persist to plan_hints and are enforced on the next autoplan run. */
export interface PlanPin { title: string; start_at: string; end_at: string }
export interface PlanHint { kind: 'tag_before' | 'tag_after' | 'batch'; tag: string; time?: string }
export interface InstructResponse { ok: boolean; date: string; pins: PlanPin[]; hints: PlanHint[]; created: number }

/** FTUE · T8 — the parse-only twin of InstructResponse: no `created`, nothing was applied. */
export interface PlanWeekParseResponse { ok: boolean; date: string; pins: PlanPin[]; hints: PlanHint[] }

/** Result of POST /api/patterns/:id/place-today (PR-C+, Phase C). */
export interface PlacePatternResult {
  patternId: string;
  date: string;
  blocksCreated: number;
  placed: number;                        // tasks with >= 1 session placed
  unplaced: number;                      // tasks with no fit
  skippedAlreadyPlaced: boolean;         // marker query short-circuited
}

/** A task saved inside a Plan template — recreated at start + offset on instantiate. */
export interface TemplateTask { title: string; tag: string | null; estimated_minutes: number | null; offset_minutes: number }

/** A reusable Time-Block template (named, tagged container + default duration + saved tasks). */
export interface BlockTemplate {
  id: string; owner_id: string; name: string; tag: string | null; default_minutes: number;
  tasks?: TemplateTask[];
}

export interface Tag {
  id: string; name: string; count: number;
  // Tag taxonomy (0036; 'category' added 0069): 'pattern' = top-level grouping (brand-set
  // home/work/community); 'intention' = grouped under patterns; 'category' = a SECOND
  // grouping over intentions ("Time Block Category"). `used` blocks delete. `directions` =
  // member pattern names (empty intention = Unsorted).
  kind: 'direction' | 'intention' | 'category';
  color_token?: string | null;
  muted: boolean;
  is_base: boolean;
  used: boolean;
  directions: string[];
  categories?: string[];        // intention only: member category names ([] = Unsorted on the Category tab) (0069)
  direction_optouts?: string[]; // category only: pattern (direction) names turned OFF (empty = all directions on) (0069)
}

/**
 * Cross-device UI view-state (server migration 0111, stored as one JSON blob),
 * one sibling per surface. Every key is optional — a missing/malformed blob degrades
 * to built-in defaults (filter = all shown, night hours = both collapsed) so hydration
 * can never crash. `calendar.deselected` holds hidden tag names per axis (sorted arrays
 * on the wire ↔ Sets in the store); `planner` holds the Planner's own night-hour
 * collapse flags. Both are persisted the same way.
 */
export interface ViewPrefs {
  calendar?: {
    deselected?: { direction?: string[]; intention?: string[]; category?: string[] };
    prio?: number[];
    topExpanded?: boolean;
    bottomExpanded?: boolean;
    /** Events-only ("free time") view: hide movable task blocks. Absent = off (show all). */
    eventsOnly?: boolean;
  };
  planner?: {
    topExpanded?: boolean;
    bottomExpanded?: boolean;
    /** Configurable night-collapse boundaries (minute-of-day). Absent = 07:00 / 21:00. */
    topEndMin?: number;
    bottomStartMin?: number;
  };
  /** Today view display settings. */
  today?: {
    /**
     * The hours the Open Time card reports, minute-of-day. Availability windows can
     * legitimately run 07:00–23:00 — that is when work is allowed, not when you would
     * choose to schedule — so the card clamps to this range. Display only: placement is
     * unaffected, and a block outside the range still counts as busy inside it.
     * Absent = 09:00 / 20:00.
     */
    openStartMin?: number;
    openEndMin?: number;
  };
  /** Cross-view appearance switches. */
  appearance?: {
    /** Routine/direction background textures on cards & planner chips. Absent = on. */
    direction_textures?: boolean;
    texture_color_source?: 'direction' | 'category' | 'tag' | 'responsible';
  };
  /**
   * Phase Z · Z3b — how the Focus Ritual looks and how long a "Start now" session
   * runs. Display-only: nothing here is ever written back onto a task or a block.
   * See lib/focus-appearance.ts for the defaults and the resolution order.
   */
  focus?: {
    /** Ritual surface. Absent = 'breath'. */
    style?: 'breath' | 'signal';
    /** Owner's tint override (a token key, e.g. 'tag-6'). Absent/null = follow the task's direction. */
    colorToken?: string | null;
    /** Fixed "Start now" length in minutes. Absent/null = use the task's own estimate. */
    sessionMinutes?: number | null;
  };
}

export interface Prefs {
  id: string; owner_id: string;
  auto_fill_workday?: boolean; // gates the workday fallback fill (0028)
  // Trust dial (0070) — governs auto-blocking/planning. The top-bar Suggest/Schedule
  // toggle maps Schedule ⇔ 'hands_off' (auto-schedule on ingest) and Suggest ⇔
  // 'balanced'; 'cautious' also displays as Suggest. (Replaced the vestigial
  // auto_mode column, dropped in 0123.)
  trust_mode?: 'cautious' | 'balanced' | 'hands_off';
  // Leftover workday fill ordering (0055); default 'priority'. 'new_today' gives tasks
  // created on the owner's today the earliest slots, each half still deadline-first.
  fill_order?: 'priority' | 'overdue' | 'new_today';
  deep_work_windows?: { start: string; end: string }[];
  max_focus_block_minutes: number; min_break_minutes: number;
  // Time-Block container duration bounds (0017); default duration (0072).
  max_time_block_minutes?: number; min_time_block_minutes?: number; default_time_block_minutes?: number;
  // Plan/Concept Time-Block config (0018). Plan horizon = planning_horizon_days.
  plan_allday_always?: boolean; plan_daylong_for_promoted?: boolean; plan_autofill_gaps?: boolean;
  concept_default_minutes?: number; concept_autosurface?: boolean; concept_horizon_days?: number;
  concept_tags?: { name: string; minutes: number }[]; // canonical Block-Wizard concept tags (0021)
  enable_rituals?: boolean; // feature flag (0024); default false — Rituals hidden
  enable_routines?: boolean; // feature flag; default false — Routines hidden from Add dialog
  time_sense_enabled?: boolean; // Phase Z master flag (0106); default false — Time-Sense surfaces hidden
  // Phase Z · Z5 per-cue prefs matrix (0108). Read only while time_sense_enabled is on.
  focus_ritual_enabled?: boolean; // master gate for the Focus screen
  haptic_cues_enabled?: boolean; // T1–T4 haptics (arm-derived on first enable)
  ambient_color_enabled?: boolean; // depletion + breathing animation (arm-derived)
  calibration_loop_enabled?: boolean; // estimate prompt + scoped nudge (§2)
  balance_bias_enabled?: boolean; // balance-targets wave: bias gate (default true)
  motivation_recap_enabled?: boolean; // 0176: me / us / them block in the weekly recap (default false)
  z_experiment_arm?: 'A' | 'B' | 'C' | 'D' | null; // fixed A/B bucket, server-assigned; read-only
  day_theme?: Record<string, string>; planning_mode: string;
  timezone?: string; planning_horizon_days?: number;
  recurrence_horizon_days?: number; // Phase P: how far ahead recurrence materializes (7/15/30/60/90/180)
  // Ollama model overrides (null/'' = use env default).
  fast_model?: string | null; quality_model?: string | null; embed_model?: string | null;
  // Opt-in "thinking" pass on generation calls (0155); default false. See
  // server/src/mcp/ollama.ts generate() — needs a wider timeout, and some thinking
  // models return an empty response under format:json regardless of this setting.
  llm_thinking_enabled?: boolean;
  // Companion Memory sync.
  memory_sync_enabled?: boolean; memory_sync_completed?: boolean;
  memory_sync_habits?: boolean; memory_sync_reflections?: boolean;
  memory_account?: string | null; memory_last_synced_at?: string | null;
  // Companion Memory pull (Phase AA): feed the CI-Server memory graph into suggestions.
  memory_pull_enabled?: boolean;
  // Ingestion windows (0147). Opposite directions on purpose: the memory pull surfaces
  // UPCOMING events so it looks forward; an inbox is only ever read backwards.
  memory_window_days?: number;  // days ahead the memory pull reads (1–30)
  email_lookback_days?: number; // days back a Gmail ingest may reach (1–90)
  triality_enabled?: boolean; // Triality master flag (0139); default false — banner + tiles hidden
  // Onboarding Priorities Wizard (0128): weekly hours reserved for sleep (unschedulable,
  // attributed to Health). Default 63 = 9h/night × 7; schedulable pool = 168 − this.
  sleep_hours_per_week?: number;
  // 0156: replaces workday_start/workday_end as the source for the AI-authoring
  // "capacity today" hint. Default 56 = 8h/day × 7.
  capacity_hours_per_week?: number;
  // Cross-device calendar view-state (0111); null/absent = use built-in defaults.
  view_prefs?: ViewPrefs | null;
  // FTUE · T11 (0132): null = onboarding wizard not yet completed/skipped; non-null
  // ISO-8601 = onboarded (and doubles as the completion timestamp).
  onboarded_at?: string | null;
}

// Phase P · P2 — result of POST /api/planner/clear (also the dry-run preview shape).
export interface ClearRangeResult {
  mode: 'open-ended' | 'bounded';
  blocksDeleted: number;
  dailyPlanDeleted: number;
  generators: { kind: 'block' | 'pattern'; id: string; label: string; action: string; daysSuppressed: number }[];
  backup?: string; // present only on a real apply (server-side snapshot path)
}

export interface MemoryStatus {
  enabled: boolean; connected: boolean; account: string | null;
  lastSyncedAt: string | null; available: boolean;
  scopes: { completed: boolean; habits: boolean; reflections: boolean };
  // Phase AA — pull-side connection state (CI-Server memory graph). `authKind` (AA0b):
  // 'oidc' = connected via CI-Portal SSO, 'manual' = pasted key/bearer, null otherwise.
  pull: {
    enabled: boolean; available: boolean;
    source: 'settings' | 'env' | null;
    authKind: 'manual' | 'oidc' | null;
    host: string | null;
  };
}

// Phase AA · AA1 — result of POST /api/memory/suggest.
export interface MemorySuggestResult {
  status: 'ran'; pulled: number; created: number; updated: number;
  skippedDismissed: number; skippedCap: number;
  /** Compatibility field; Companion Memory suggestions now remain pending for review. */
  promoted?: number;
  /** AF-CU1: batch-promotion outcome split (optional until that lane lands). */
  duplicates?: number;
  failed?: number;
}

// ── Reminders (Phase H) ────────────────────────────────────────────────────────
export interface Reminder {
  id: string; task_id: string | null; block_id: string | null;
  fire_at: string; status: string; fired_at?: string | null;
  /** 'manual' | 'auto' — listReminders returns it; #388's card badges auto rows
   * (the engine may re-derive a deleted auto reminder on the next task edit). */
  source?: string;
}
/** Create input: exactly one target (taskId|blockId) + `fireAt` (UTC ISO) or `date`+`time`. */
export interface ReminderInput {
  taskId?: string; blockId?: string; fireAt?: string; date?: string; time?: string;
}

export interface Job {
  id: string; name: string; kind: string; cron: string; enabled: boolean;
  last_run_at?: string; last_started?: string; last_status?: string;
  // Many job kinds report their real work via items_updated with items_created
  // pinned at 0 (fire_reminders, reset_routines, tag_tasks, …) — read both.
  items_created?: number;
  items_updated?: number;
  /** The last run's human-readable outcome line (e.g. "Fired 5 reminder(s)"). */
  log?: string | null;
}

/** FTUE · T12 (#348) — one job's result from `POST /api/jobs/run-now`. */
export interface RunNowOutcome {
  kind: string;
  status: string;
  itemsCreated: number;
  itemsUpdated: number;
  log: string;
}

export interface FocusItem { taskId: string; title: string; reason: string }

export interface Capacity {
  scheduled_minutes: number;
  focus_minutes: number;
  workday_minutes: number;
}

export interface DaySummary {
  date: string; prose: string; llm: boolean;
  stats: { overdue: number; dueToday: number; open: number; blocks: number };
  focus: FocusItem[];
  capacity: Capacity;
  // Phase Z · Z2 — last night's EOD Alignment folded in (present only when
  // Time-Sense is on). prose null = the evening modal wasn't opened (degrade).
  evening?: {
    date: string;
    prose: string | null;
    carry_forward: { task_id: string; title: string; status: string }[];
  };
}

// Phase Z · Z3 — "Keep working" block extension result (§1.1a).
export interface ExtendMove {
  block_id: string;
  task_id: string | null;
  title: string;
  before: { start_at: string; end_at: string };
  after: { start_at: string; end_at: string };
}
export interface ExtendResult {
  fits: boolean;
  committed: boolean;
  newEndAt: string;
  movedSet: ExtendMove[];
  blockedBy: { block_id: string; title: string; start_at: string } | null;
}

// Phase Z · Z6 — suggest-only estimate nudge for one task (null = nothing to say).
export interface EstimateSuggestion {
  task_id: string;
  current_minutes: number;
  suggested_minutes: number;
  delta_minutes: number;
  bias_ratio: number;
  scope_kind: string;
  scope_ref: string;
  scope_label: string;
  confidence: 'tentative' | 'confident';
  message?: string; // Z7 — the chip line rendered through the Voice loop (server-side)
}

// #390 — GET /api/calibration/scopes (mirror of services/calibration.ts shapes).
// Suggestions are pre-filtered server-side (unpinned, ≥5 samples, ≥0.25 divergence
// from every component tag) and pre-sorted — render in server order.
export interface ComboSuggestion {
  /** Sorted '+'-joined tag-id tuple — the canonical tag_combo scope_ref. */
  scope_ref: string;
  tag_ids: string[];
  sample_count: number;
  combo_bias: number;
  /** The component-tag bias the combo diverges from most. */
  component_bias: number;
}
export interface CalibrationScopes {
  rows: {
    scope_kind: string; scope_ref: string; computed_at: string; sample_count: number;
    bias_ratio: number | null; p25: number | null; p50: number | null; p75: number | null;
  }[];
  pins: { scope_ref: string; created_at: string }[];
  suggestions: ComboSuggestion[];
}

export interface WeekReview {
  week_key: string;
  days: string[];
  tasks_completed: number;
  tasks_overdue: number;
  open_due_tasks: Array<{ id: string; title: string; due_at: string }>;
  blocks_count: number;
  weekly_goals: Array<{ position: number; body: string; done_at: string | null }>;
  objectives_rotting: number;
  objectives_need_attention: Array<{ id: string; title: string }>;
}

export interface MonthReview {
  range_start: string;
  range_end: string;
  tasks_completed: number;
  tasks_overdue: number;
  open_due_tasks: Array<{ id: string; title: string; due_at: string }>;
  blocks_count: number;
  objectives_rotting: number;
  objectives_need_attention: Array<{ id: string; title: string }>;
}

export type Calibration =
  | { calibrated: false; sample_count: number }
  | { calibrated: true; sample_count: number; bias_ratio: number; p25: number; p50: number; p75: number; computed_at: string; label: string };

// ── Connections ────────────────────────────────────────────────────────────────
// ONE shape for a stored connection, mirroring the server's ConnectionRecord
// (server/src/lib/connections.ts) EXACTLY — it replaced the old ConnectionHealth
// (google-only health) and ConnectionSummary (all-provider list) pair. Served by both
// GET /api/connections (every provider) and GET /api/integrations → google.connections.
// `status` is always the MAPPED status, never the raw connection_tokens.status column;
// token material (accessToken/refreshToken/ciphertext/iv/auth_tag/key_version) is never
// present — by design. 'connected' means the server OPENED the stored token, so both
// endpoints answer identically; a token it can no longer decrypt reads 'inactive'.
export interface ConnectionRecord {
  provider: string;
  account: string;
  status: 'connected' | 'expired' | 'inactive';
  createdAt: string;
  /** Null when the connection is inactive or its token carries no usable expiry. */
  expiresAt: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  /** Google only — ABSENT, never 0, for other providers. */
  mappedEventCount?: number;
}

/** A life-priority row (life_priorities, 0127). The wizard sends the four core fields;
 *  GET returns them plus id/owner/timestamps, which the client ignores. */
export interface Priority {
  category: string;
  satisfaction: number;
  importance: number;
  target_hours_per_week: number;
}

/** GET /api/priorities/history (bal-7) — the frozen balance_week_log readout, per
 *  dimension. `recent` is newest-first and already capped server-side; a dimension with
 *  no logged weeks simply does not appear. */
export interface BalanceHistory {
  weeks_recorded: number;
  dimensions: Array<{
    category: string;
    met_weeks: number;
    counted_weeks: number;
    recent: Array<{ week_start: string; met: boolean }>;
  }>;
}

export interface Integrations {
  // `available` = Ollama answered; `ready` = the models that will actually be used are
  // pulled (gate AI surfaces on `ready` — see aiAvailable). `fastModel`/`qualityModel`/
  // `embedModel` are the EFFECTIVE picks (Settings override → env pin → auto-selected),
  // and `missingModels` lists any of them that aren't installed. `ready`/`missingModels`
  // are optional so a client can talk to a server that predates them.
  ollama: {
    available: boolean;
    ready?: boolean;
    /** Which API answered: Ollama's native one, or the AI endpoint the CI-Hub set up. Absent on older servers, which were Ollama-only. */
    provider?: 'ollama' | 'openai';
    models: string[];
    fastModel: string;
    qualityModel: string;
    embedModel: string;
    missingModels?: string[];
    /** How each pick was chosen — `auto` means the server guessed from what is installed. */
    modelSources?: { fast: string; quality: string; embed: string };
    /** Cautions about AUTO-SELECTED picks only (e.g. no tool-use capability). */
    modelWarnings?: string[];
  };
  google: { mode: string; liveEnabled: boolean; source: 'env' | 'app' | 'off'; connections: ConnectionRecord[] };
  push?: { configured: boolean }; // Phase H: VAPID keys present → Web Push can deliver
}

// ── Phase L: multi-device sync ─────────────────────────────────────────────────
/** One field-scoped mutation to apply on the server. */
export interface SyncOp {
  opId: string;
  entity: 'task' | 'block' | 'objective' | 'objective_task';
  entityId: string;
  fields: Record<string, unknown>;
  baseVersion: number;
  clientTs: string;
}

/** Server applied the op; `dropped` lists fields that lost a LWW race. */
export interface SyncResult {
  opId: string;
  entityId: string;
  version: number;
  applied: Record<string, unknown>;
  dropped: string[];
}

/** Server rejected the op entirely (404 / auth / validation). */
export interface SyncError {
  opId: string;
  error: string;
}

/** `GET /api/sync/changes` (server routes/sync.ts): the `sync_events` after a cursor. */
export interface SyncChanges {
  events: { seq: number; event: string; data: unknown }[];
  /** Send this back as `since`. */
  cursor: number;
  /** The gap was too long to replay: refetch everything, then carry on from `cursor`. */
  resync: boolean;
}

// ── Pattern-blocks (noun 8) ────────────────────────────────────────────────────
export interface PatternRange { id: string; start_time: string; end_time: string }
export type PatternWindows = Record<string, PatternRange[]>; // dirTagId → ranges

// ── Day types (0068, T-SCHED-3): a date resolves to one of these keys, selecting
// the pattern_blocks windows Auto places into. Builtins workday/weekend are rename-only.
export interface DayType { id: string; key: string; name: string; is_builtin: boolean }

// ── Pattern-prefs (0039): per-pattern auto_fill + reminder offsets + block display ──
export interface PatternPref {
  auto_fill: boolean;
  reminder_offsets: number[];  // minutes before scheduled start; 0 = at start time
  icon_shape: string;          // circle | square | triangle — pattern-block display
  color_token: string;         // CI-Hub token key (never hex)
  default_minutes: number;     // fallback estimate when a task has no intention tag
  show_open_time: boolean;     // 0170: show this direction's free windows on the Today Open Time card
}

export interface PatternPrefsResponse {
  prefs: Record<string, PatternPref>;
}

// ── Category-prefs (0069): per-category color + default block length ──
export interface CategoryPref {
  color_token: string;     // CI-Hub token key (never hex)
  default_minutes: number; // prefills the wizard's block length when this category is picked
}

export interface CategoryPrefsResponse {
  prefs: Record<string, CategoryPref>;
}

/** Which occurrences of a repeating item an edit or delete applies to. */
export type RecurringScope = 'instance' | 'following';

// ── Possible tasks — the review-gated suggestion queue ──
/** An ingest-produced suggestion awaiting the owner's approval. Snake_case read shape. */
export interface PossibleTask {
  id: string;
  raw_title: string;
  raw_summary?: string | null;
  proposed_due_at?: string | null;
  proposed_priority?: number | null;
  proposed_estimated_minutes?: number | null;
  proposed_scheduled_for?: string | null;
  proposed_task_time?: string | null;
  source_kind?: string | null;
  source_ref?: string | null;
  /** Producer-specific extras (Drizzle json-mode column, already parsed server-side —
   *  never a string over the wire). For source_kind 'gmail': the sender + subject line
   *  ingest read off the raw message. Other producers may populate different keys. */
  source_payload?: { from?: string; subject?: string } | null;
  confidence?: number | null;
  status: string;
  created_at: string;
  /** 0151: people ingest RECOGNISED on this suggestion (already in the directory).
   *  Unknown addresses stay hints until promotion, so they are absent here by design. */
  detected_people?: { id: string; display_name: string; role: string }[];
}

// ── Connection-prefs (0145): per-source colour + stripe texture ──
/** Stripe geometries a connection can be given. Mirrors CONNECTION_TEXTURES server-side. */
export const CONNECTION_TEXTURES = ['none', 'diagonal', 'reverse', 'vertical', 'horizontal', 'grid'] as const;
export type ConnectionTexture = (typeof CONNECTION_TEXTURES)[number];

export interface ConnectionPref {
  color_token: string;         // CI-Hub token key (never hex)
  texture: ConnectionTexture;  // 'none' ⇒ unstyled, exactly as before it was configured
}

/** Keyed `provider:account` — the same key the block's source_provider/source_account form. */
export interface ConnectionPrefsResponse {
  prefs: Record<string, ConnectionPref>;
}

// ── Phase N0: reflections (today + weekly goals) ─────────────────────────────
export interface ReflectionGoal {
  body: string;
  category_id: string | null;
  color_token: string | null;
  done_at: string | null;
  // Phase O · O0 — optional link to the work this focus references.
  source_kind: 'manual' | 'task' | 'objective';
  source_ref: string | null;
}

export interface WeeklyGoal extends ReflectionGoal {
  position: number;
}

// Phase O · O1 — the one free-text note per day (reflections kind='day_note').
export interface DayNote {
  body: string;
  updated_at: string;
}

export interface ReflectionsResponse {
  today: ReflectionGoal | null;
  weekly: WeeklyGoal[];
  note: DayNote | null;
}

export interface ReflectionWrite {
  body: string;
  category_id?: string | null;
  // Phase O · O0 — link a focus to a task ('task') or objective ('objective').
  source_kind?: 'manual' | 'task' | 'objective';
  source_ref?: string | null;
}

// ── Phase O · O2/O3: the five-star day score ──────────────────────────────────
/** The five derived booleans for a day (GET /api/stars). Live for today, frozen for the past. */
export interface DayStars {
  objective: boolean;
  habits: boolean;
  tasks: boolean;
  bonus: boolean;
  note: boolean;
  total: number;
}

/** One row of GET /api/stars — a date's stars plus whether it's the frozen snapshot. */
export interface DayStar extends DayStars {
  date: string;
  frozen: boolean;
}

// ── Phase O · O0: Today's Brief top-tasks row ─────────────────────────────────
export interface TopTask {
  id: string;
  title: string;
  status: string;
  priority: number;
  planned: boolean;
  done: boolean;
}

// ── Phase N1: Objectives ───────────────────────────────────────────────────────
export interface ObjectiveNextAction {
  id: string;
  title: string;
  status: string;
  scheduled_date: string | null;
}

/** AF-2: compact linked-task rows GET /objectives attaches to every node. */
export interface ObjectiveTaskSummary {
  id: string;
  title: string;
  status: string;
  priority: number | null;
  due_at: string | null;
  scheduled_for: string | null;
  parent_id: string | null;
  completed_at: string | null;
  estimated_minutes?: number | null;
  auto_generated?: boolean;
  human_approved_at?: string | null;
}

export interface ObjectiveBoardColumn {
  id: string;
  name: string;
  system_key: 'open' | 'in_work' | 'done' | null;
  position: number;
}

export interface ObjectiveBoardCard {
  id: string;
  title: string;
  /** Task-only search corpus (description, notes, tags, and categories). */
  search_text?: string;
  status: string;
  priority: number | null;
  due_at: string | null;
  estimated_minutes: number | null;
  auto_generated?: boolean;
  human_approved_at?: string | null;
  objective_ids: string[];
  column_id: string;
  position: number;
}

export interface ObjectiveBoard {
  columns: ObjectiveBoardColumn[];
  cards: ObjectiveBoardCard[];
}

export interface Objective {
  id: string;
  owner_id: string;
  parent_id: string | null;
  level: 'goal' | 'project' | 'objective';
  horizon: 'year' | 'quarter' | 'month' | 'week' | 'none';
  title: string;
  description: string | null;
  target_date: string | null;
  status: 'active' | 'paused' | 'done' | 'dropped';
  category_id: string | null;
  progress_cache: number | null;
  cadence: 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'none';
  last_advanced_at: string | null;
  priority: number;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  /** Set when the objective was auto-promoted from a task (mig 0086); NULL for manual ones. */
  source_task_id: string | null;
  /** #391 (0133) — per-item colour token; null = the Planner accent's hash fallback. */
  color_token?: string | null;
  /** 0129 — non-null ⇒ archived (absent from the live tree, kept indefinitely). */
  archived_at?: string | null;
  /** 0129 — the objective whose archiving cascaded to this row; NULL on the root. */
  archive_root_id?: string | null;
  /** 0129 — non-null ⇒ permanent deletion requested; restorable until this deadline. */
  purge_after?: string | null;
  // Server-precomputed fields returned by GET /objectives:
  next_action: ObjectiveNextAction | null;
  effective_target: string | null;
  pace_expected: number | null;
  has_tasks: boolean;
  /** AF-2: linked open/done-recent tasks — any objective node may carry these. */
  tasks: ObjectiveTaskSummary[];
  children: Objective[];
}

/**
 * What POST /objectives and PATCH /objectives/:id actually return: the raw table row.
 * Only GET /objectives runs buildTree(), which computes next_action / effective_target /
 * pace_expected / has_tasks / tasks / children — create/update responses never carry
 * them (`request<T>` is a blind cast, so typing them as Objective was a latent lie:
 * `.children.length` on an update response would crash at runtime).
 */
export type ObjectiveRecord = Omit<
  Objective,
  'next_action' | 'effective_target' | 'pace_expected' | 'has_tasks' | 'tasks' | 'children'
>;

// ── FTUE · T1: plan-my-week session log (server: services/planning-sessions.ts) ──
export type PlanWeekEntryBranch = 'fill_week' | 'schedule_tasks' | 'review' | 'onboarding';
export type PlanWeekSessionStatus = 'open' | 'completed' | 'abandoned';

/**
 * `ts` is optional on the way OUT (the server stamps it) and always present coming back.
 * `kind` machine-tags the step that produced the entry (`plan_week:horizon`, …) so the
 * Logs tab can render a flow structurally instead of parsing prose; absent on plain turns.
 */
export interface PlanWeekMessage { role: 'system' | 'user'; text: string; ts?: string; kind?: string }

export interface PlanningSession {
  id: string;
  owner_id: string;
  started_at: string;
  /** NULL until the session closes. */
  ended_at: string | null;
  entry_branch: PlanWeekEntryBranch;
  status: PlanWeekSessionStatus;
  llm_used: boolean;
  /** `ts` is always stamped server-side; `kind` stays optional (plain turns have none). */
  transcript: (PlanWeekMessage & { ts: string })[];
  summary: string | null;
  created_at: string;
}

/** T3 — the read-only "what would Fill do?" summary. */
export interface PlanWeekCandidateTask { id: string; title: string; priority: number | null; due_at: string | null }
export interface PlanWeekCandidates {
  /** Server-clamped to 1..60, matching autoRun — may differ from what was requested. */
  horizon: number;
  start: string;
  /** `count` is the untruncated eligible total; `will_stage` applies fill's cap of 20. */
  open_tasks: { count: number; will_stage: number; items: PlanWeekCandidateTask[] };
  flight_plan: { count: number };
  objectives: { count: number };
  recurring: { count: number };
}

/** T5 — the whole weekly recap in one payload (server composes it; see plan-week-review.ts). */
export interface PlanWeekReview {
  /** The anchor actually used — echoed so the client never recomputes the week math. */
  anchor: string;
  week: WeekReview;
  calibration: Calibration;
  stars: DayStar[];
  note_dates: string[];
  sessions: PlanningSession[];
  /** Present only when the owner turned on `motivation_recap_enabled` (0176). */
  motivation_balance?: MotivationBalance;
}

/** Timed minutes by who the work was for. `unlabeled` is time on tasks with no label, never `us`. */
export interface MotivationMinutes {
  me: number; us: number; them: number; unlabeled: number;
  /** me + us + them + unlabeled. */
  total: number;
}
export interface MotivationBalanceCategory extends MotivationMinutes { category: string }
/** The recap's me / us / them block (server: services/motivation-balance.ts). */
export interface MotivationBalance {
  week_start: string;
  basis: 'timed';
  /** Most minutes first. A task's minutes count in each of its categories, so rows can add up to
   *  more than the week; `overall` counts each entry once. */
  categories: MotivationBalanceCategory[];
  overall: MotivationMinutes;
}

/**
 * T7 — the hybrid follow-up layer: a model-phrased question + 3 chips on top of a
 * branch's own fixed deterministic question/options (server: services/plan-week.ts).
 */
export interface PlanWeekNextStepInput {
  branch: string;
  context?: Record<string, unknown>;
  fallbackQuestion: string;
  /** Exactly 3 non-empty strings — the branch's own deterministic top-3. */
  fallbackOptions: string[];
}
export interface PlanWeekNextStep {
  question: string;
  options: string[];
  source: 'model' | 'fallback';
}

export interface ObjectiveInput {
  title: string;
  parent_id?: string | null;
  horizon?: 'year' | 'quarter' | 'month' | 'week' | 'none';
  status?: 'active' | 'paused' | 'done' | 'dropped';
  cadence?: 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'none';
  target_date?: string | null;
  category_id?: string | null;
  priority?: number;
  description?: string | null;  /** #391 — per-item colour token; explicit null clears (fall back to the accent hash). */
  color_token?: string | null;
}

/** Phase 7 — a task block now sitting outside its direction's windows. */
export interface DayConflict {
  block_id: string;
  task_id: string | null;
  title: string;
  start_at: string;
  end_at: string;
  directions: string[];
  is_locked: boolean;
}

export interface DayConflictReport {
  date: string;
  day_type: string;
  conflicts: DayConflict[];
}

export interface ReflowMove {
  block_id: string;
  task_id: string | null;
  title: string;
  from: { start_at: string; end_at: string };
  to: { start_at: string; end_at: string };
}

export interface ReflowUnschedule {
  block_id: string;
  task_id: string | null;
  title: string;
  reason: 'no_room';
}

export interface ReflowProposal {
  date: string;
  day_type: string;
  moves: ReflowMove[];
  unschedule: ReflowUnschedule[];
  kept_locked: DayConflict[];
}
