export interface ContextWindow {
  readonly percentage?: number;
  readonly used_percentage?: number | null;
  readonly remaining_percentage?: number | null;
  readonly tokens?: number;
  readonly token_count?: number;
  readonly total_input_tokens?: number;
  readonly total_output_tokens?: number | null;
  readonly size?: number;
  readonly context_window_size?: number;
  readonly input?: number;
  readonly output?: number;
  readonly cache_read?: number;
  readonly cache_creation?: number;
  readonly current_usage?: unknown;
  // Copilot CLI statusLine payload: reflects the *current* context fill,
  // as opposed to used_percentage/total_input_tokens which are cumulative.
  readonly current_context_used_percentage?: number | null;
  readonly current_context_tokens?: number;
  readonly displayed_context_limit?: number;
}

export interface RateLimit {
  readonly used?: number;
  readonly limit?: number;
  readonly percentage?: number;
  readonly used_percentage?: number;
  readonly reset_at?: string;
  readonly resets_at?: number;
  readonly remaining?: number;
  // Claude gateway / Enterprise spend limit (rate_limits.spend_limit).
  readonly used_usd?: number;
  readonly limit_usd?: number;
  readonly period?: 'daily' | 'weekly' | 'monthly';
}

export interface RateLimits {
  readonly session?: RateLimit;
  readonly week?: RateLimit;
  readonly day?: RateLimit;
  readonly [key: string]: RateLimit | undefined;
}

export interface Workspace {
  readonly current_dir?: string;
  readonly project_dir?: string;
  readonly added_dirs?: readonly string[];
}

export interface ModelInfo {
  readonly id?: string;
  readonly display_name?: string;
  readonly name?: string;
  readonly param_summary?: string;
  readonly max_mode?: boolean;
}

export interface VimState {
  readonly mode?: string;
}

export interface Worktree {
  readonly name?: string;
  readonly path?: string;
}

export interface OutputStyle {
  readonly name?: string;
}

export interface ApiInfo {
  readonly type?: 'subscription' | 'api_key' | 'bedrock' | 'vertex';
  readonly plan?: string;
  readonly base_url?: string;
}

export type PayloadKind = 'opencode' | 'cursor' | 'copilot-cli' | 'claude-hub' | 'claude';

export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface Effort {
  readonly level?: EffortLevel;
}

export type CreditUnit = 'usd' | 'requests';

export type CreditPool = 'on_demand' | 'included' | 'requests';

export interface Cost {
  readonly total_cost_usd?: number;
  readonly total_duration_ms?: number;
  readonly total_api_duration_ms?: number;
  readonly total_lines_added?: number;
  readonly total_lines_removed?: number;
  // Copilot CLI reports usage in premium requests instead of a USD cost.
  readonly total_premium_requests?: number;
}

export interface CreditBalance {
  readonly remaining?: number;
  readonly used?: number;
  readonly limit?: number;
  readonly used_percentage?: number;
  readonly unit?: CreditUnit;
  readonly pool?: CreditPool;
  readonly resets_at?: number;
}

export type CopilotQuotaUnit = 'aic' | 'requests' | 'usd';

export interface CopilotQuotaEntry {
  readonly id: string;
  readonly unit?: CopilotQuotaUnit;
  readonly used?: number;
  readonly entitlement?: number;
  readonly remaining?: number;
  readonly remainingPercentage: number;
  readonly overagePermitted?: boolean;
  readonly resetDate?: string;
}

// llm-hub's even share of a dollar quota for today (UTC day): what was left at the start of the day over the calendar days to the reset.
export interface CopilotDailyBudget {
  readonly quota: string;
  readonly day: string;
  // Null when the hub has no stored reading to start the day from.
  readonly todayUsedUsd: number | null;
  readonly remainingAtDayStartUsd: number;
  readonly daysLeft: number;
  readonly allowedPerDayUsd: number;
  readonly overBudget: boolean;
}

export interface CopilotQuotaState {
  readonly updatedAt: number;
  readonly polledAt?: number;
  readonly source?: string;
  readonly ghUpdatedAt?: number;
  readonly assistantUsageUpdatedAt?: number;
  readonly quotas: readonly CopilotQuotaEntry[];
  // Sent by llm-hub's usage endpoints since the daily-budget change; older hubs omit it.
  readonly dailyBudget?: CopilotDailyBudget;
}

// Which llm-hub router made the pick: Copilot Auto or the hub-wide Smart Auto.
export type LlmHubMode = 'auto' | 'smart-auto';

// The lifecycle of a Smart Auto selection as the hub reports it.
export type LlmHubState = 'selected' | 'started' | 'completed' | 'rejected' | 'cancelled';

// A helper stage (judge, critic or repair) that is active next to the main model.
export interface LlmHubReviewer {
  readonly model: string;
  readonly effort?: string;
}

// The concrete model llm-hub picked for the session's latest turn, and the tier that picked it.
// Smart Auto adds the effective effort, role, state and helper stages; `stale` marks last-known data.
export interface LlmHubPrice {
  readonly inputPer1M: number;
  readonly outputPer1M: number;
}

export interface LlmHubAuto {
  readonly model: string;
  readonly complexity: string | null;
  readonly tier: string | null;
  readonly mode?: LlmHubMode;
  readonly effort?: string;
  readonly role?: string;
  readonly state?: LlmHubState;
  readonly reviewers?: readonly LlmHubReviewer[];
  readonly ageMs?: number;
  readonly stale?: boolean;
  readonly price?: LlmHubPrice;
}

// LlmHubClient returns null when the Smart Auto call failed; `selection: null` means the hub had none yet.
export interface LlmHubSelectionLookup {
  readonly selection: LlmHubAuto | null;
}

// LlmHubClient returns null when the hub call failed; `decision: null` means the hub had no decision yet.
export interface LlmHubDecisionLookup {
  readonly decision: LlmHubAuto | null;
}

/** What the agent session is doing now. The activity segment shows a spinner or an icon for it. */
export type ActivityState = 'running' | 'compacting' | 'permission' | 'question' | 'idle' | 'error' | 'interrupted';

export interface StatusJSON {
  readonly harness?: 'opencode';
  // Set by a harness adapter that knows the live state. Claude Code has none, so the parser reads the hook state file.
  readonly activity?: ActivityState;
  readonly cwd?: string;
  readonly model?: string | ModelInfo;
  readonly context_window?: ContextWindow;
  readonly rate_limits?: RateLimits;
  readonly workspace?: Workspace;
  readonly session_id?: string;
  readonly session_name?: string;
  readonly transcript_path?: string;
  readonly render_width_chars?: number;
  readonly autorun?: boolean;
  readonly hook_event_name?: string;
  readonly version?: string;
  readonly api?: ApiInfo;
  readonly effort?: Effort;
  readonly output_style?: OutputStyle;
  readonly vim?: VimState;
  readonly worktree?: Worktree;
  readonly credits?: CreditBalance;
  readonly cost?: Cost;
  // Copilot CLI-only fields used to detect its statusLine payload shape.
  readonly username?: string | null;
  readonly allow_all_enabled?: boolean;
  readonly ai_used?: { readonly total_nano_aiu?: number; readonly formatted?: string };
  readonly copilot_quota?: CopilotQuotaState;
  readonly llm_hub_auto?: LlmHubAuto;
  // Spend across all llm-hub profiles since local midnight, from the hub's stats endpoint.
  readonly llm_hub_today?: LlmHubToday;
}

export interface LlmHubToday {
  readonly costUsd: number;
  readonly requests: number;
}

export interface SubagentTask {
  readonly id: string;
  readonly name?: string;
  readonly type?: string;
  readonly status?: string;
  readonly description?: string;
  readonly label?: string;
  readonly startTime?: string;
  readonly model?: string;
  readonly effort?: EffortLevel | number;
  readonly contextWindowSize?: number;
  readonly tokenCount?: number;
  readonly tokenSamples?: unknown;
  readonly cwd?: string;
  readonly costUsd?: number;
}

export interface SubagentStatusLineInput {
  readonly session_id?: string;
  readonly columns?: number;
  readonly tasks?: readonly SubagentTask[];
}

export interface SubagentRowOutput {
  readonly id: string;
  readonly content: string;
}

export interface OpencodeStatusInput {
  readonly harness: 'opencode';
  // Live state from the TUI (activityTracker): running, idle, error, interrupted, permission, ...
  readonly activity?: ActivityState;
  readonly directory?: string;
  readonly model?: string;
  readonly modelId?: string;
  readonly providerId?: string;
  readonly sessionId?: string;
  readonly contextTokens?: number;
  readonly contextWindowSize?: number;
  readonly version?: string;
  readonly sessionCostUsd?: number;
}

export interface SessionSpendEntry {
  readonly start_usd: number;
  readonly last_usd: number;
  readonly carried_usd: number;
  readonly updated_at: string;
}

export interface SpendLimitCache {
  readonly limit_usd?: number;
  readonly refresh_attempted_at?: string;
  // Last spend reading from the Claude API for its month; the status line shows max(api, local sum).
  readonly api?: { readonly month?: string; readonly used_usd?: number; readonly captured_at?: string };
}

export interface UsageSnapshot {
  readonly api?: ApiInfo | null;
  readonly rate_limits?: RateLimits;
  readonly credits?: CreditBalance;
  readonly session_id?: string;
  readonly captured_at?: string;
}

export type RgbColor = readonly [number, number, number];

export interface SegmentColorConfig {
  readonly bg: RgbColor;
  readonly fg: RgbColor;
}

export type SeparatorStyle = 'powerline' | 'spaces';

export interface SegmentVisibility {
  readonly folder: boolean;
  readonly git: boolean;
  readonly ghx: boolean;
  readonly model: boolean;
  readonly version: boolean;
  readonly context: boolean;
  readonly auth: boolean;
  readonly rateLimits: boolean;
  readonly slug: boolean;
  readonly effort: boolean;
  readonly workflow: boolean;
  readonly vim: boolean;
  readonly worktree: boolean;
  readonly autorun: boolean;
  readonly yolo: boolean;
  readonly lines: boolean;
  readonly activity: boolean;
  readonly background: boolean;
  readonly automations: boolean;
  readonly goals: boolean;
  readonly goal: boolean;
}

export interface SegmentColorMap {
  readonly folder: SegmentColorConfig;
  readonly git: SegmentColorConfig;
  readonly ghx: SegmentColorConfig;
  readonly model: SegmentColorConfig;
  readonly version: SegmentColorConfig;
  readonly ctxHealthy: SegmentColorConfig;
  readonly ctxWarning: SegmentColorConfig;
  readonly ctxCritical: SegmentColorConfig;
  readonly authSubscription: SegmentColorConfig;
  readonly authApi: SegmentColorConfig;
  readonly rateHealthy: SegmentColorConfig;
  readonly rateWarning: SegmentColorConfig;
  readonly rateCritical: SegmentColorConfig;
  readonly slug: SegmentColorConfig;
  readonly effort: SegmentColorConfig;
  readonly workflow: SegmentColorConfig;
  readonly vim: SegmentColorConfig;
  readonly worktree: SegmentColorConfig;
  readonly autorun: SegmentColorConfig;
  readonly yolo: SegmentColorConfig;
  readonly lines: SegmentColorConfig;
  readonly activityRunning: SegmentColorConfig;
  readonly activityWaiting: SegmentColorConfig;
  readonly activityIdle: SegmentColorConfig;
  readonly activityError: SegmentColorConfig;
  readonly activityStopped: SegmentColorConfig;
  readonly background: SegmentColorConfig;
}

export interface Config {
  readonly separatorStyle: SeparatorStyle;
  readonly segments: SegmentVisibility;
  readonly refreshInterval: number;
  readonly colors: SegmentColorMap;
  // JS weekdays, 0 = Sunday to 6 = Saturday.
  readonly workDays: readonly number[];
  // Copilot AIC count beside the dollar quota; off shows dollars only.
  readonly showAic: boolean;
}

export interface Segment {
  readonly icon: string;
  readonly label: string;
  readonly value: string;
  readonly fg: RgbColor;
  readonly bg: RgbColor;
}

export const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',

  fgBlack: '\x1b[30m',
  fgRed: '\x1b[31m',
  fgGreen: '\x1b[32m',
  fgYellow: '\x1b[33m',
  fgBlue: '\x1b[34m',
  fgMagenta: '\x1b[35m',
  fgCyan: '\x1b[36m',
  fgWhite: '\x1b[37m',
  fgBrightBlack: '\x1b[90m',
  fgBrightWhite: '\x1b[97m',

  bgBlack: '\x1b[40m',
  bgRed: '\x1b[41m',
  bgGreen: '\x1b[42m',
  bgYellow: '\x1b[43m',
  bgBlue: '\x1b[44m',
  bgMagenta: '\x1b[45m',
  bgCyan: '\x1b[46m',
  bgWhite: '\x1b[47m',
  bgBrightBlack: '\x1b[100m',
} as const;

export type AnsiCode = keyof typeof ANSI;
