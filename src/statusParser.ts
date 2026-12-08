import type { StatusJSON, Segment, RateLimit, Config, RgbColor, SegmentColorMap, CreditBalance, CopilotDailyBudget, CopilotQuotaState, CopilotQuotaEntry, LlmHubAuto, LlmHubPrice, LlmHubReviewer, LlmHubToday } from './types.ts';
import { formatTokenCount, formatTokenLimit, formatTokenPair } from './shared/tokenFormat.ts';
import { ensureSessionSlug } from './shared/sessionSlug.ts';
import { readWorkflowActiveState } from './shared/workflowActiveState.ts';
import { CursorAutoModelReader } from './shared/cursorAutoModelReader.ts';
import { CopilotEffortReader } from './shared/copilotEffortReader.ts';
import { PayloadClassifier } from './shared/payloadClassifier.ts';
import { SessionActivityReader } from './shared/sessionActivityReader.ts';
import { ActivitySegment } from './shared/activitySegment.ts';
import { BackgroundTaskReader } from './shared/backgroundTaskReader.ts';
import { BackgroundTaskSegment } from './shared/backgroundTaskSegment.ts';
import { OrchStateReader } from './opencode/orchStateReader.ts';
import { OpencodeJobReader } from './opencode/jobStateReader.ts';
import { JobSegment } from './shared/jobSegment.ts';
import { OpencodeScheduleReader } from './opencode/scheduleStateReader.ts';
import { ScheduleSegment } from './shared/scheduleSegment.ts';
import { formatHarnessVersion, HarnessVersionReader } from './shared/harnessVersion.ts';
import * as path from 'path';
import * as fs from 'fs';

export class StatusParser {
  private static readonly MINI_BAR_BLOCKS = [' ', '▏', '▎', '▍', '▌', '▋', '▊', '▉', '█'] as const;
  private static readonly MINI_BAR_WIDTH = 5;
  private static readonly KNOWN_RATE_LIMIT_KEYS: ReadonlyArray<string> = ['session', 'five_hour', 'week', 'seven_day', 'day'];
  private static readonly WORKFLOW_STALE_AFTER_SECONDS = 120;
  private static readonly CTX_VALUE_SEPARATOR = '·';
  private static readonly CONTEXT_SIZE_IN_NAME = /\b\d+(?:\.\d+)?\s*[kKmM]\b/;
  private static readonly MAX_MODE_SUFFIX = ' · max';
  private static readonly AUTO_MODEL_NAMES: ReadonlyArray<string> = ['auto', 'default'];
  private static readonly LLM_HUB_AUTO_LABEL = 'Auto';
  private static readonly LLM_HUB_SMART_AUTO_LABEL = 'Smart Auto';
  private static readonly LLM_HUB_SMART_AUTO_MODEL = /^hub\/smart-auto/;
  private static readonly LLM_HUB_AUTO_ARROW = ' → ';
  private static readonly LLM_HUB_FLAG_SEPARATOR = ' · ';
  private static readonly LLM_HUB_SELECTING = 'selecting';
  private static readonly LLM_HUB_RETRYING = 'retrying';
  private static readonly LLM_HUB_REVIEWING = 'reviewing';
  private static readonly LLM_HUB_REVIEWERS = 'reviewers';
  private static readonly LLM_HUB_STALE = 'stale';
  private static readonly MS_PER_SECOND = 1000;
  private static readonly SECS_PER_MINUTE = 60;
  private static readonly MINUTES_PER_HOUR = 60;
  private static readonly AUTORUN_LABEL = 'autorun';
  private static readonly AUTORUN_VALUE = 'on';
  private static readonly YOLO_LABEL = 'yolo';
  private static readonly YOLO_VALUE = 'on';
  private static readonly CTX_PERCENT_MIN = 0;
  private static readonly CTX_PERCENT_MAX = 100;
  private static readonly CREDITS_LABEL = 'credits';
  private static readonly ON_DEMAND_LABEL = 'on-demand';
  private static readonly INCLUDED_LABEL = 'included';
  private static readonly CREDITS_ICON = '💳 ';
  private static readonly DOLLAR_DECIMALS = 2;
  private static readonly SESSION_COST_LABEL = 'cost';
  private static readonly SESSION_COST_ICON = '💵 ';
  private static readonly LINES_LABEL = 'lines';
  private static readonly LINES_ICON = '✏ ';
  private static readonly SPEND_LIMIT_KEY = 'spend_limit';
  private static readonly SPEND_LABEL = 'spend';
  private static readonly SECS_PER_DAY = 24 * 3600;
  private static readonly NANO_PER_AI_CREDIT = 1_000_000_000;
  private static readonly USD_PER_AI_CREDIT = 0.01;
  // Fixed English layout to match the rest of the line.
  private static readonly QUOTA_LOCALE = 'en-US';

  private readonly autoModelReader: CursorAutoModelReader;
  private readonly copilotEffortReader: CopilotEffortReader;
  private readonly activityReader: SessionActivityReader;
  private readonly activitySegment = new ActivitySegment();
  private readonly backgroundReader = new BackgroundTaskReader();
  private readonly backgroundSegment = new BackgroundTaskSegment();
  private readonly orchReader: OrchStateReader;
  private readonly jobReader: OpencodeJobReader;
  private readonly jobSegment = new JobSegment();
  private readonly scheduleReader: OpencodeScheduleReader;
  private readonly scheduleSegment = new ScheduleSegment();
  private readonly payloadClassifier = new PayloadClassifier();
  private readonly harnessVersionReader = new HarnessVersionReader();
  private readonly quotaAmountFormat = new Intl.NumberFormat(StatusParser.QUOTA_LOCALE, { maximumFractionDigits: 0 });

  constructor(
    autoModelReader?: CursorAutoModelReader,
    copilotEffortReader?: CopilotEffortReader,
    activityReader?: SessionActivityReader,
    orchReader?: OrchStateReader,
    jobReader?: OpencodeJobReader,
    scheduleReader?: OpencodeScheduleReader,
  ) {
    this.autoModelReader = autoModelReader ?? new CursorAutoModelReader();
    this.copilotEffortReader = copilotEffortReader ?? new CopilotEffortReader();
    this.activityReader = activityReader ?? new SessionActivityReader();
    this.orchReader = orchReader ?? new OrchStateReader();
    this.jobReader = jobReader ?? new OpencodeJobReader();
    this.scheduleReader = scheduleReader ?? new OpencodeScheduleReader();
  }


  parse(raw: string): StatusJSON {
    if (!raw.trim()) {
      return {};
    }
    try {
      return JSON.parse(raw) as StatusJSON;
    } catch {
      return {};
    }
  }

  buildSegments(status: StatusJSON, config: Config): Segment[] {
    const segments: Segment[] = [];
    const { colors, segments: visibility, workDays, showAic } = config;

    const sessionId = this.resolveSessionId(status);
    const orch = sessionId ? this.orchReader.read(sessionId) : null;
    if (visibility.activity) {
      const activity = status.activity ?? this.activityReader.read(sessionId, status.transcript_path);
      if (activity) {
        segments.push(this.activitySegment.build(activity, colors));
      }
      if (orch) {
        segments.push(this.activitySegment.buildOrch(orch, colors));
        if (orch.runTitle) {
          segments.push(this.activitySegment.buildRun(orch.runTitle, colors));
        }
      }
    }

    if (visibility.folder) {
      const folder = this.extractFolder(status);
      if (folder) {
        segments.push({ icon: '📁 ', label: '', value: folder, fg: colors.folder.fg, bg: colors.folder.bg });
      }
    }

    if (visibility.worktree) {
      const worktree = this.extractWorktree(status);
      if (worktree) {
        segments.push({ icon: '🌿 ', label: '', value: worktree, fg: colors.worktree.fg, bg: colors.worktree.bg });
      }
    }

    if (visibility.slug) {
      const slug = this.extractSlug(status);
      if (slug) {
        segments.push({ icon: '🏷 ', label: '', value: slug, fg: colors.slug.fg, bg: colors.slug.bg });
      }
    }

    if (visibility.git) {
      const cwd = status.cwd ?? status.workspace?.current_dir;
      if (cwd) {
        const branch = this.detectGitBranch(cwd);
        if (branch && branch !== 'HEAD') {
          segments.push({ icon: '⎇ ', label: 'git', value: branch, fg: colors.git.fg, bg: colors.git.bg });
        }
      }
    }

    if (visibility.ghx) {
      const cwd = status.cwd ?? status.workspace?.current_dir;
      const profile = cwd ? this.detectGhxProfile(cwd) : null;
      if (profile) {
        segments.push({ icon: '👤 ', label: 'ghx', value: profile, fg: colors.ghx.fg, bg: colors.ghx.bg });
      }
    }

    const effort = visibility.effort ? this.extractEffort(status) : null;

    const model = visibility.model ? this.extractModel(status, effort) : null;
    if (model) {
      segments.push({
        icon: '🤖 ',
        label: '',
        value: model,
        fg: colors.model.fg,
        bg: colors.model.bg,
      });
    }

    if (visibility.version) {
      const version = this.extractHarnessVersion(status);
      if (version) {
        segments.push({
          icon: '',
          label: '',
          value: version,
          fg: colors.version.fg,
          bg: colors.version.bg,
        });
      }
    }

    if (effort && !status.llm_hub_auto) {
      segments.push({ icon: '🧠 ', label: '', value: effort, fg: colors.effort.fg, bg: colors.effort.bg });
    }

    if (visibility.vim) {
      const vimMode = this.extractVimMode(status);
      if (vimMode) {
        segments.push({ icon: '⌨ ', label: '', value: vimMode, fg: colors.vim.fg, bg: colors.vim.bg });
      }
    }

    const contextPercent = this.extractContextPercent(status);

    if (visibility.context && contextPercent !== null) {
      const colorConfig = this.ctxColor(contextPercent, colors);
      const value = this.formatContextValue(status, contextPercent);
      segments.push({ icon: '⏳ ', label: 'ctx', value, fg: colorConfig.fg, bg: colorConfig.bg });
    }

    if (visibility.auth) {
      const authSeg = this.buildAuthSegment(status, colors);
      if (authSeg) {
        segments.push(authSeg);
      }
    }

    if (visibility.background) {
      const jobs = status.harness === 'opencode' || this.isCopilotCliPayload(status) ? this.jobReader.read(sessionId) : null;
      const counts = this.backgroundReader.read(sessionId, status.transcript_path);
      const background = this.backgroundSegment.build({
        ...counts,
        commands: jobs && jobs.bgCount > 0 ? 0 : counts.commands,
        agents: jobs && jobs.subCount > 0 ? 0 : counts.agents,
        loops: (counts.loops ?? 0) + (orch?.loops ?? 0),
        monitors: counts.monitors + (orch?.monitors ?? 0),
      }, colors);
      if (background) {
        segments.push(background);
      }
      if (jobs) {
        segments.push(...this.jobSegment.build(jobs, colors));
      }
    }

    if (visibility.workflow && this.extractWorkflowActive(status)) {
      segments.push({ icon: '⚙ ', label: 'workflow', value: 'active', fg: colors.workflow.fg, bg: colors.workflow.bg });
    }

    if (visibility.automations || visibility.goal || visibility.goals) {
      const work = this.scheduleReader.read(sessionId);
      segments.push(...this.scheduleSegment.buildAutomations(work.automations, colors, Date.now(), visibility.automations));
      const goal = this.scheduleSegment.buildGoal(work.goal, colors, visibility.goal);
      if (goal) {
        segments.push(goal);
      }
      const goals = this.scheduleSegment.buildGoals(work.goals, colors, visibility.goals);
      if (goals) {
        segments.push(goals);
      }
    }

    if (visibility.autorun && status.autorun === true) {
      segments.push({
        icon: '▶ ',
        label: StatusParser.AUTORUN_LABEL,
        value: StatusParser.AUTORUN_VALUE,
        fg: colors.autorun.fg,
        bg: colors.autorun.bg,
      });
    }

    if (visibility.yolo && status.allow_all_enabled === true) {
      segments.push({
        icon: '🔥 ',
        label: StatusParser.YOLO_LABEL,
        value: StatusParser.YOLO_VALUE,
        fg: colors.yolo.fg,
        bg: colors.yolo.bg,
      });
    }

    if (visibility.lines) {
      const lines = this.buildLinesSegment(status, colors);
      if (lines) {
        segments.push(lines);
      }
    }

    if (visibility.rateLimits) {
      const copilotQuota = this.buildCopilotQuotaSegment(status.copilot_quota, colors, workDays, showAic);
      if (copilotQuota) {
        segments.push(copilotQuota);
      }
      const copilotPerDay = this.buildCopilotPerWorkDaySegment(status.copilot_quota, colors, workDays);
      if (copilotPerDay) {
        segments.push(copilotPerDay);
      }
      const hubToday = this.buildHubTodaySegment(status.llm_hub_today, colors);
      if (hubToday) {
        segments.push(hubToday);
      }
      const credits = this.buildCreditsSegment(status, colors);
      if (credits) {
        segments.push(credits);
      }
      const rateLimits = this.extractRateLimits(status, colors, workDays);
      segments.push(...rateLimits);

      const hasSpendLimit = status.rate_limits?.[StatusParser.SPEND_LIMIT_KEY] !== undefined;
      if (!credits && (rateLimits.length === 0 || hasSpendLimit)) {
        const sessionCost = this.buildSessionCostSegment(status, colors);
        if (sessionCost) {
          segments.push(sessionCost);
        }
      }
    }

    return segments;
  }

  private buildAuthSegment(status: StatusJSON, colors: SegmentColorMap): Segment | null {
    const apiType = status.api?.type;
    const serverName = process.env['ANTHROPIC_SERVER_NAME'];

    if (apiType === 'bedrock' || apiType === 'vertex') {
      const hostname = serverName ?? (status.api?.base_url ? this.extractHostname(status.api.base_url) : apiType);
      return { icon: '🌐 ', label: 'auth', value: hostname, fg: colors.authApi.fg, bg: colors.authApi.bg };
    }

    if (apiType === 'api_key') {
      const key = process.env['ANTHROPIC_API_KEY'] ?? '';
      const display = key.length >= 8 ? `API Key: ${key.slice(0, 8)}...` : 'API Key';
      return { icon: '🔑 ', label: 'auth', value: display, fg: colors.authApi.fg, bg: colors.authApi.bg };
    }

    // opencode on llm-hub carries the gateway only in the payload (api.base_url), not in the environment.
    const baseUrl = process.env['ANTHROPIC_BASE_URL'] || this.payloadGatewayUrl(status);
    if (baseUrl) {
      const hostname = serverName ?? this.authDisplayName(baseUrl, status);
      return { icon: '🌐 ', label: 'auth', value: hostname, fg: colors.authApi.fg, bg: colors.authApi.bg };
    }

    const apiKey = process.env['ANTHROPIC_API_KEY'];
    if (apiKey) {
      const display = apiKey.length >= 8 ? `API Key: ${apiKey.slice(0, 8)}...` : 'API Key';
      return { icon: '🔑 ', label: 'auth', value: display, fg: colors.authApi.fg, bg: colors.authApi.bg };
    }

    if (this.isCursorPayload(status) && !status.api) {
      return null;
    }

    if (this.isCopilotCliPayload(status) && !status.api) {
      return null;
    }

    const plan = status.api?.plan;
    const value = plan ? (plan.charAt(0).toUpperCase() + plan.slice(1)) : 'Sub';
    return { icon: '✨ ', label: 'auth', value, fg: colors.authSubscription.fg, bg: colors.authSubscription.bg };
  }

  // A gateway URL from the payload itself; Anthropic's own API is the subscription, not a gateway.
  private payloadGatewayUrl(status: StatusJSON): string | undefined {
    const baseUrl = status.api?.base_url;
    if (!baseUrl) {
      return undefined;
    }
    try {
      return /(^|\.)anthropic\.com$/.test(new URL(baseUrl).hostname) ? undefined : baseUrl;
    } catch {
      return undefined;
    }
  }


  private authDisplayName(baseUrl: string, status: StatusJSON): string {
    if (this.isOpencodeHubStatus(status)) {
      return 'llm-hub';
    }
    return this.extractHostname(baseUrl);
  }

  private isOpencodeHubStatus(status: StatusJSON): boolean {
    return this.payloadClassifier.hubModelId(status) !== null;
  }

  private extractHarnessVersion(status: StatusJSON): string {
    if (status.version !== undefined) {
      return formatHarnessVersion(status.version);
    }
    return this.harnessVersionReader.read(this.payloadClassifier.classify(status));
  }

  private isCursorPayload(status: StatusJSON): boolean {
    return typeof status.render_width_chars === 'number' || typeof status.autorun === 'boolean';
  }

  private isCopilotCliPayload(status: StatusJSON): boolean {
    return status.ai_used !== undefined || status.allow_all_enabled !== undefined || status.username !== undefined;
  }

  private extractHostname(url: string): string {
    try {
      return new URL(url).hostname;
    } catch {
      return url;
    }
  }

  private ctxColor(percent: number, colors: SegmentColorMap): { fg: RgbColor; bg: RgbColor } {
    if (percent > 80) { return colors.ctxCritical; }
    if (percent > 60) { return colors.ctxWarning; }
    return colors.ctxHealthy;
  }

  buildMiniBar(percent: number): string {
    const clamped = Math.max(0, Math.min(100, percent));
    const totalEighths = Math.round((clamped / 100) * StatusParser.MINI_BAR_WIDTH * 8);
    const fullBlocks = Math.min(Math.floor(totalEighths / 8), StatusParser.MINI_BAR_WIDTH);
    const remainder = totalEighths % 8;
    const hasPartial = fullBlocks < StatusParser.MINI_BAR_WIDTH && remainder > 0;
    const partialChar = hasPartial ? (StatusParser.MINI_BAR_BLOCKS[remainder] ?? ' ') : '';
    const emptyCount = StatusParser.MINI_BAR_WIDTH - fullBlocks - (hasPartial ? 1 : 0);
    return '█'.repeat(fullBlocks) + partialChar + ' '.repeat(emptyCount);
  }

  protected detectGitBranch(cwd: string): string | null {
    try {
      if (!fs.statSync(cwd).isDirectory()) {
        return null;
      }
    } catch {
      return null;
    }
    const result = Bun.spawnSync(['git', '-C', cwd, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (result.exitCode !== 0 || !result.stdout) {
      return null;
    }
    const branch = result.stdout.toString('utf-8').trim();
    if (!branch || branch === 'HEAD') {
      return null;
    }
    return branch;
  }

  protected detectGhxProfile(cwd: string): string | null {
    try {
      if (!Bun.which('ghx') || !fs.statSync(cwd).isDirectory()) {
        return null;
      }
      const result = Bun.spawnSync(['ghx', 'ghx', 'current'], { cwd, stdout: 'pipe', stderr: 'pipe' });
      if (result.exitCode !== 0 || !result.stdout) {
        return null;
      }
      return result.stdout.toString('utf-8').trim() || null;
    } catch {
      return null;
    }
  }

  private extractFolder(status: StatusJSON): string | null {
    const dir = status.cwd ?? status.workspace?.current_dir;
    if (!dir) {
      return null;
    }
    return path.basename(dir);
  }

  private extractSlug(status: StatusJSON): string | null {
    const sessionName = typeof status.session_name === 'string' && status.session_name.length > 0
      ? status.session_name
      : null;
    return ensureSessionSlug({ sessionId: this.resolveSessionId(status), title: sessionName, transcriptPath: status.transcript_path, cwd: status.cwd ?? status.workspace?.current_dir }) ?? sessionName;
  }

  private resolveSessionId(status: StatusJSON): string | undefined {
    return status.session_id
      ?? process.env['CURSOR_CONVERSATION_ID']
      ?? process.env['CLAUDE_CODE_SESSION_ID']
      ?? process.env['CODEX_THREAD_ID']
      ?? process.env['GROK_SESSION_ID']
      ?? process.env['GEMINI_SESSION_ID']
      ?? process.env['DSH_SESSION_ID']
      ?? process.env['DEEPSEEK_SESSION_ID'];
  }

  private extractModel(status: StatusJSON, shownEffort: string | null): string | null {
    if (status.llm_hub_auto) { return this.formatLlmHubAuto(status.llm_hub_auto, shownEffort); }
    const raw = status.model;
    if (!raw) { return null; }
    if (typeof raw === 'string') { return this.withResolvedAutoModel(raw, status); }
    const name = raw.display_name ?? raw.name ?? raw.id;
    if (typeof name !== 'string' || name.length === 0) { return null; }
    let value = this.withResolvedAutoModel(name, status);
    const summary = raw.param_summary;
    if (typeof summary === 'string' && summary.length > 0) {
      value = `${value} ${summary}`;
    }
    if (raw.max_mode === true) {
      value = `${value}${StatusParser.MAX_MODE_SUFFIX}`;
    }
    return this.withCopilotContextSize(value, status, shownEffort);
  }

  // The hub's applied effort appears once, inside the label; helper stages, retries and staleness follow after " · ".
  private formatLlmHubAuto(auto: LlmHubAuto, effort: string | null): string {
    const label = auto.mode === 'smart-auto' ? StatusParser.LLM_HUB_SMART_AUTO_LABEL : StatusParser.LLM_HUB_AUTO_LABEL;
    const tier = auto.tier === null ? '' : ` (${auto.tier.charAt(0).toUpperCase()}${auto.tier.slice(1)})`;
    // Smart Auto shows the qualified id: the same model name can exist on two profiles.
    const model = auto.mode === 'smart-auto' ? auto.model : this.bareModel(auto.model);
    const priced = auto.price === undefined || model.length === 0
      ? model
      : `${model} · ${this.formatPrice(auto.price)}`;
    const head = priced.length === 0
      ? `${label}${tier}`
      : `${label}${tier}${StatusParser.LLM_HUB_AUTO_ARROW}${priced}${effort === null ? '' : ` (🧠 ${effort})`}`;
    return [head, ...this.llmHubFlags(auto)].join(StatusParser.LLM_HUB_FLAG_SEPARATOR);
  }

  // Zero list price (local profile) shows as "free"; whole dollars stay bare ($4), fractions keep up to two decimals ($0.1).
  private formatPrice(price: LlmHubPrice): string {
    if (price.inputPer1M === 0 && price.outputPer1M === 0) {
      return 'free';
    }
    return `$${Number(price.inputPer1M.toFixed(2))}/$${Number(price.outputPer1M.toFixed(2))} per 1M`;
  }

  // A selection with no main model yet is still selecting; a stale one keeps its age so it is never read as current.
  private llmHubFlags(auto: LlmHubAuto): string[] {
    const flags: string[] = [];
    if (auto.model.length === 0 || auto.state === 'selected') { flags.push(StatusParser.LLM_HUB_SELECTING); }
    if (auto.state === 'rejected') { flags.push(StatusParser.LLM_HUB_RETRYING); }
    flags.push(...this.reviewerFlags(auto.reviewers ?? []));
    if (auto.stale === true) {
      flags.push(auto.ageMs === undefined ? StatusParser.LLM_HUB_STALE : `${StatusParser.LLM_HUB_STALE} ${this.formatAge(auto.ageMs)}`);
    }
    return flags;
  }

  // One helper shows its model; several show a count, because one main label cannot name them all.
  private reviewerFlags(reviewers: readonly LlmHubReviewer[]): string[] {
    const only = reviewers[0];
    if (reviewers.length > 1) { return [`${reviewers.length} ${StatusParser.LLM_HUB_REVIEWERS}`]; }
    if (only === undefined) { return []; }
    return [`${StatusParser.LLM_HUB_REVIEWING}: ${this.bareModel(only.model)}`];
  }

  // llm-hub ids are qualified ("copilot/claude-sonnet-5-5"); show only the bare model.
  private bareModel(id: string): string {
    const slash = id.indexOf('/');
    return slash === -1 ? id : id.slice(slash + 1);
  }

  private formatAge(ageMs: number): string {
    const seconds = Math.floor(ageMs / StatusParser.MS_PER_SECOND);
    if (seconds < StatusParser.SECS_PER_MINUTE) { return `${seconds}s`; }
    const minutes = Math.floor(seconds / StatusParser.SECS_PER_MINUTE);
    if (minutes < StatusParser.MINUTES_PER_HOUR) { return `${minutes}m`; }
    return `${Math.floor(minutes / StatusParser.MINUTES_PER_HOUR)}h`;
  }

  // Copilot's display_name embeds the effort (e.g. "claude-opus-5.5 · medium"); drop it when the 🧠 segment shows it.
  private withCopilotContextSize(rawName: string, status: StatusJSON, shownEffort: string | null): string {
    if (!this.isCopilotCliPayload(status)) { return rawName; }
    const effortSuffix = shownEffort === null ? null : ` ${StatusParser.CTX_VALUE_SEPARATOR} ${shownEffort}`;
    const name = effortSuffix !== null && rawName.endsWith(effortSuffix) ? rawName.slice(0, -effortSuffix.length) : rawName;
    const size = this.extractContextWindowSize(status);
    if (size === null || StatusParser.CONTEXT_SIZE_IN_NAME.test(name)) { return name; }
    return `${name} (${formatTokenLimit(size)})`;
  }

  private withResolvedAutoModel(name: string, status: StatusJSON): string {
    if (!StatusParser.AUTO_MODEL_NAMES.includes(name.trim().toLowerCase())) { return name; }
    const label = this.autoModelReader.readResolvedLabel(this.resolveSessionId(status));
    if (label === null) { return name; }
    return `${name} (${label})`;
  }

  private extractWorktree(status: StatusJSON): string | null {
    const name = status.worktree?.name;
    if (!name) { return null; }
    const folder = this.extractFolder(status);
    if (folder !== null && name === folder) { return null; }
    return name;
  }

  private extractVimMode(status: StatusJSON): string | null {
    const mode = status.vim?.mode;
    if (!mode) { return null; }
    return mode;
  }

  // The hub's applied effort replaces the harness setting; an unobserved Smart Auto shows no effort rather than a guess.
  private extractEffort(status: StatusJSON): string | null {
    if (status.llm_hub_auto) { return status.llm_hub_auto.effort ?? null; }
    if (this.isSmartAutoModel(status)) { return null; }
    if (status.effort?.level) { return status.effort.level; }
    if (!this.isCopilotCliPayload(status)) { return null; }
    return this.copilotEffortReader.readEffort(status.session_id);
  }

  private isSmartAutoModel(status: StatusJSON): boolean {
    const id = this.payloadClassifier.hubModelId(status);
    return id !== null && StatusParser.LLM_HUB_SMART_AUTO_MODEL.test(id);
  }

  private extractWorkflowActive(status: StatusJSON): boolean {
    return readWorkflowActiveState(this.resolveSessionId(status), StatusParser.WORKFLOW_STALE_AFTER_SECONDS);
  }

  private extractContextPercent(status: StatusJSON): number | null {
    const ctx = status.context_window;
    if (!ctx) { return null; }
    const isCopilotCli = this.isCopilotCliPayload(status);
    if (isCopilotCli) {
      const currentPercent = this.normalizeCopilotContextPercent(ctx.current_context_used_percentage);
      if (currentPercent !== null) { return Math.round(currentPercent); }
    }
    const currentSize = this.extractContextWindowSize(status);
    if (!isCopilotCli
      && typeof ctx.current_context_tokens === 'number' && Number.isFinite(ctx.current_context_tokens)
      && ctx.current_context_tokens >= 0 && currentSize !== null) {
      return Math.round((ctx.current_context_tokens / currentSize) * 100);
    }
    if (typeof ctx.current_context_used_percentage === 'number'
      && Number.isFinite(ctx.current_context_used_percentage)
      && ctx.current_context_used_percentage >= StatusParser.CTX_PERCENT_MIN
      && ctx.current_context_used_percentage <= StatusParser.CTX_PERCENT_MAX) {
      return Math.round(ctx.current_context_used_percentage);
    }
    if (typeof ctx.used_percentage === 'number') { return Math.round(ctx.used_percentage); }
    if (typeof ctx.percentage === 'number') { return Math.round(ctx.percentage); }
    if (typeof ctx.remaining_percentage === 'number') {
      const used = Math.round(StatusParser.CTX_PERCENT_MAX - ctx.remaining_percentage);
      return Math.max(StatusParser.CTX_PERCENT_MIN, Math.min(StatusParser.CTX_PERCENT_MAX, used));
    }
    const tokens = ctx.total_input_tokens ?? ctx.tokens ?? ctx.token_count ?? ctx.input;
    const size = ctx.context_window_size ?? ctx.size;
    if (typeof tokens === 'number' && typeof size === 'number' && size > 0) {
      return Math.round((tokens / size) * 100);
    }
    return null;
  }

  private normalizeCopilotContextPercent(percent: number | null | undefined): number | null {
    if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < StatusParser.CTX_PERCENT_MIN) {
      return null;
    }
    const normalized = percent > StatusParser.CTX_PERCENT_MAX ? percent / 10 : percent;
    if (normalized > StatusParser.CTX_PERCENT_MAX) { return null; }
    return normalized;
  }

  private formatContextValue(status: StatusJSON, percent: number): string {
    if (this.isCopilotCliPayload(status)) { return this.formatCopilotContextValue(status, percent); }
    const tokens = this.extractTokenCount(status);
    if (typeof tokens !== 'number' || !Number.isFinite(tokens)) { return `${percent}%`; }
    const size = this.extractContextWindowSize(status);
    const absolute = size === null ? formatTokenCount(tokens) : formatTokenPair(tokens, size);
    return `${percent}% ${StatusParser.CTX_VALUE_SEPARATOR} ${absolute}`;
  }

  // Copilot's current_context_tokens is cumulative, so derive live usage from the live percentage.
  private formatCopilotContextValue(status: StatusJSON, percent: number): string {
    const livePercent = this.normalizeCopilotContextPercent(status.context_window?.current_context_used_percentage);
    const size = this.extractContextWindowSize(status);
    if (livePercent === null || size === null) { return `${percent}%`; }
    const used = Math.round((livePercent / StatusParser.CTX_PERCENT_MAX) * size);
    return `${percent}% ${StatusParser.CTX_VALUE_SEPARATOR} ${formatTokenPair(used, size)}`;
  }

  private extractContextWindowSize(status: StatusJSON): number | null {
    const ctx = status.context_window;
    if (!ctx) { return null; }
    const size = ctx.displayed_context_limit ?? ctx.context_window_size ?? ctx.size;
    if (typeof size !== 'number' || size <= 0) { return null; }
    return size;
  }

  private extractTokenCount(status: StatusJSON): number | null {
    const ctx = status.context_window;
    if (!ctx) { return null; }
    return ctx.current_context_tokens ?? ctx.total_input_tokens ?? ctx.tokens ?? ctx.token_count ?? ctx.input ?? null;
  }

  private buildCreditsSegment(status: StatusJSON, colors: SegmentColorMap): Segment | null {
    const credits = status.credits;
    if (!credits) {
      return null;
    }
    const value = this.formatCredits(credits);
    if (!value) {
      return null;
    }
    const pct = this.creditUsedPercent(credits);
    const colorConfig = pct === null
      ? colors.rateHealthy
      : pct > 80
        ? colors.rateCritical
        : pct > 50
          ? colors.rateWarning
          : colors.rateHealthy;
    const reset = credits.resets_at ? ` ~${this.formatResetTime(credits.resets_at)}` : '';
    return {
      icon: StatusParser.CREDITS_ICON,
      label: this.creditsLabel(credits),
      value: `${value}${reset}`,
      fg: colorConfig.fg,
      bg: colorConfig.bg,
    };
  }

  private buildCopilotQuotaSegment(quota: CopilotQuotaState | undefined, colors: SegmentColorMap, workDays: readonly number[], showAic: boolean): Segment | null {
    const entry = quota?.quotas
      .filter((item) => item.remainingPercentage >= 0 && item.remainingPercentage <= 100)
      .sort((left, right) => left.remainingPercentage - right.remainingPercentage)[0];
    if (!entry) {
      return null;
    }

    const used = Math.round((StatusParser.CTX_PERCENT_MAX - entry.remainingPercentage) * 10) / 10;
    const colorConfig = used > 80
      ? colors.rateCritical
      : used > 50
        ? colors.rateWarning
        : colors.rateHealthy;
    const reset = entry.resetDate ? this.formatCopilotQuotaReset(entry, workDays) : null;
    const overDay = this.formatCopilotDayOverBudget(quota?.dailyBudget, entry, workDays);
    const shownColor = overDay !== null && colorConfig === colors.rateHealthy ? colors.rateWarning : colorConfig;
    return {
      icon: StatusParser.CREDITS_ICON,
      label: 'quota',
      value: [this.formatCopilotQuotaAmount(entry, showAic), `${used}% used`, reset ? `reset ${reset}` : null, overDay]
        .filter((part): part is string => part !== null)
        .join(' · '),
      fg: shownColor.fg,
      bg: shownColor.bg,
    };
  }

  // "⚠ day $spent/$allowed" when today's spend (llm-hub dailyBudget) is above the allowance. The allowance is this status
  // line's per-work-day figure when it has one, so the output shows one figure; else the hub's calendar-day share and verdict.
  private formatCopilotDayOverBudget(budget: CopilotDailyBudget | undefined, entry: CopilotQuotaEntry, workDays: readonly number[]): string | null {
    if (!budget || budget.todayUsedUsd === null) {
      return null;
    }
    const share = this.copilotWorkDayShare(entry, workDays);
    const perWorkDayUsd = share ? share.leftUsd / share.workDaysLeft : null;
    const allowedUsd = perWorkDayUsd ?? budget.allowedPerDayUsd;
    const over = perWorkDayUsd !== null ? budget.todayUsedUsd > perWorkDayUsd : budget.overBudget;
    if (!over) {
      return null;
    }
    const usd = (value: number): string => `$${value.toFixed(StatusParser.DOLLAR_DECIMALS)}`;
    return `⚠ day ${usd(budget.todayUsedUsd)}/${usd(allowedUsd)}`;
  }

  // Dollars left of an AIC quota and the work days until its reset, counting today; null when either cannot be computed.
  private copilotWorkDayShare(entry: CopilotQuotaEntry, workDays: readonly number[]): { leftUsd: number; workDaysLeft: number } | null {
    if (entry.unit !== 'aic' || entry.used === undefined || entry.entitlement === undefined || !entry.resetDate) {
      return null;
    }
    const resetMs = Date.parse(entry.resetDate);
    if (Number.isNaN(resetMs)) {
      return null;
    }
    const workDaysLeft = this.countWorkDays(resetMs / 1000, workDays, Date.now() / 1000);
    if (workDaysLeft <= 0) {
      return null;
    }
    return { leftUsd: Math.max(0, entry.entitlement - entry.used) * StatusParser.USD_PER_AI_CREDIT, workDaysLeft };
  }

  // Spend on llm-hub since local midnight, every profile. Uses the healthy color: it is information, not a warning.
  private buildHubTodaySegment(today: LlmHubToday | undefined, colors: SegmentColorMap): Segment | null {
    if (!today) {
      return null;
    }
    return {
      icon: StatusParser.SESSION_COST_ICON,
      label: 'today',
      value: `$${today.costUsd.toFixed(StatusParser.DOLLAR_DECIMALS)} · ${today.requests} req`,
      fg: colors.rateHealthy.fg,
      bg: colors.rateHealthy.bg,
    };
  }

  // What is left of the Copilot quota, and the average per work day until it resets, counting today.
  // Dollars use the same 100 AIC = $1 rate as the quota segment. Omitted when the quota has no AIC amounts.
  private buildCopilotPerWorkDaySegment(quota: CopilotQuotaState | undefined, colors: SegmentColorMap, workDays: readonly number[]): Segment | null {
    const entry = quota?.quotas
      .filter((item) => item.remainingPercentage >= 0 && item.remainingPercentage <= 100)
      .sort((left, right) => left.remainingPercentage - right.remainingPercentage)[0];
    const share = entry ? this.copilotWorkDayShare(entry, workDays) : null;
    if (!entry || !share) {
      return null;
    }

    const { leftUsd, workDaysLeft } = share;
    const leftPercent = Math.max(0, Math.round(entry.remainingPercentage * 10) / 10);
    const perDayUsd = leftUsd / workDaysLeft;
    const perDayPercent = Math.round((leftPercent / workDaysLeft) * 10) / 10;
    const colorConfig = leftPercent < 20
      ? colors.rateCritical
      : leftPercent < 50
        ? colors.rateWarning
        : colors.rateHealthy;
    return {
      icon: StatusParser.CREDITS_ICON,
      label: 'left',
      value: [
        `$${leftUsd.toFixed(StatusParser.DOLLAR_DECIMALS)} (${leftPercent}%)`,
        `per work day $${perDayUsd.toFixed(StatusParser.DOLLAR_DECIMALS)} (${perDayPercent}%)`,
      ].join(' · '),
      fg: colorConfig.fg,
      bg: colorConfig.bg,
    };
  }

  // AIC values lag github.com billing slightly, hence the leading "~"; 100 AIC = $1. showAic adds the AIC count before the dollars.
  private formatCopilotQuotaAmount(entry: CopilotQuotaEntry, showAic: boolean): string | null {
    if (entry.used === undefined || entry.entitlement === undefined) {
      return null;
    }
    const amounts = `${this.quotaAmountFormat.format(entry.used)}/${this.quotaAmountFormat.format(entry.entitlement)}`;
    if (entry.unit === 'aic') {
      const usd = (credits: number): string =>
        `$${(credits * StatusParser.USD_PER_AI_CREDIT).toFixed(StatusParser.DOLLAR_DECIMALS)}`;
      const dollars = `${usd(entry.used)}/${usd(entry.entitlement)}`;
      return showAic ? `~${amounts} AIC (${dollars})` : `~${dollars}`;
    }
    if (entry.unit === 'usd') {
      return `$${entry.used.toFixed(StatusParser.DOLLAR_DECIMALS)}/$${entry.entitlement.toFixed(StatusParser.DOLLAR_DECIMALS)}`;
    }
    return entry.unit === 'requests' ? `${amounts} req` : null;
  }

  private formatCopilotQuotaReset(entry: CopilotQuotaEntry, workDays: readonly number[]): string | null {
    if (!entry.resetDate) {
      return null;
    }
    const resetMs = Date.parse(entry.resetDate);
    if (Number.isNaN(resetMs)) {
      return null;
    }
    return this.formatResetIn(resetMs / 1000, workDays);
  }


  private creditsLabel(credits: CreditBalance): string {
    if (credits.pool === 'on_demand') {
      return StatusParser.ON_DEMAND_LABEL;
    }
    if (credits.pool === 'included' || credits.pool === 'requests') {
      return StatusParser.INCLUDED_LABEL;
    }
    return StatusParser.CREDITS_LABEL;
  }

  private formatCredits(credits: CreditBalance): string | null {
    if (typeof credits.used === 'number' && typeof credits.limit === 'number') {
      return credits.unit === 'requests'
        ? `${Math.round(credits.used)}/${Math.round(credits.limit)}`
        : `$${credits.used.toFixed(StatusParser.DOLLAR_DECIMALS)}/$${credits.limit.toFixed(StatusParser.DOLLAR_DECIMALS)}`;
    }
    if (typeof credits.remaining === 'number') {
      return credits.unit === 'requests'
        ? `${Math.round(credits.remaining)} left`
        : `$${credits.remaining.toFixed(StatusParser.DOLLAR_DECIMALS)} left`;
    }
    if (typeof credits.used_percentage === 'number') {
      return `${Math.round(credits.used_percentage)}% used`;
    }
    return null;
  }

  private buildSessionCostSegment(status: StatusJSON, colors: SegmentColorMap): Segment | null {
    const totalUsd = status.cost?.total_cost_usd ?? this.aiUsedUsd(status);
    if (typeof totalUsd === 'number' && Number.isFinite(totalUsd)) {
      return {
        icon: StatusParser.SESSION_COST_ICON,
        label: StatusParser.SESSION_COST_LABEL,
        value: `$${totalUsd.toFixed(StatusParser.DOLLAR_DECIMALS)} session`,
        fg: colors.rateHealthy.fg,
        bg: colors.rateHealthy.bg,
      };
    }

    return null;
  }

  private aiUsedUsd(status: StatusJSON): number | null {
    const nano = status.ai_used?.total_nano_aiu;
    if (typeof nano === 'number' && Number.isFinite(nano)) {
      return (nano / StatusParser.NANO_PER_AI_CREDIT) * StatusParser.USD_PER_AI_CREDIT;
    }
    const credits = Number.parseFloat(status.ai_used?.formatted ?? '');
    return Number.isFinite(credits) ? credits * StatusParser.USD_PER_AI_CREDIT : null;
  }

  private buildLinesSegment(status: StatusJSON, colors: SegmentColorMap): Segment | null {
    if (!this.isCopilotCliPayload(status)) {
      return null;
    }
    const added = status.cost?.total_lines_added;
    const removed = status.cost?.total_lines_removed;
    if (typeof added !== 'number' || typeof removed !== 'number') {
      return null;
    }
    if (added === 0 && removed === 0) {
      return null;
    }
    return {
      icon: StatusParser.LINES_ICON,
      label: StatusParser.LINES_LABEL,
      value: `+${added}/-${removed}`,
      fg: colors.lines.fg,
      bg: colors.lines.bg,
    };
  }

  private creditUsedPercent(credits: CreditBalance): number | null {
    if (typeof credits.used_percentage === 'number') {
      return Math.round(credits.used_percentage);
    }
    if (typeof credits.used === 'number' && typeof credits.limit === 'number' && credits.limit > 0) {
      return Math.round((credits.used / credits.limit) * StatusParser.CTX_PERCENT_MAX);
    }
    if (typeof credits.remaining === 'number' && typeof credits.limit === 'number' && credits.limit > 0) {
      return Math.round(((credits.limit - credits.remaining) / credits.limit) * StatusParser.CTX_PERCENT_MAX);
    }
    return null;
  }

  private extractRateLimits(status: StatusJSON, colors: SegmentColorMap, workDays: readonly number[]): Segment[] {
    const limits = status.rate_limits;
    if (!limits) {
      return [];
    }

    const segments: Segment[] = [];

    for (const key of StatusParser.KNOWN_RATE_LIMIT_KEYS) {
      const limit = limits[key];
      if (!limit) { continue; }
      const seg = this.buildRateLimitSegment(key, limit, colors, workDays);
      if (seg) { segments.push(seg); }
    }

    for (const key of Object.keys(limits)) {
      if (StatusParser.KNOWN_RATE_LIMIT_KEYS.includes(key)) { continue; }
      const limit = limits[key];
      if (!limit) { continue; }
      const seg = this.buildRateLimitSegment(key, limit, colors, workDays);
      if (seg) { segments.push(seg); }
    }

    return segments;
  }

  private buildRateLimitSegment(key: string, limit: RateLimit, colors: SegmentColorMap, workDays: readonly number[]): Segment | null {
    const pct = this.calcUsedPercent(limit);
    if (pct === null) {
      return null;
    }
    if (key === StatusParser.SPEND_LIMIT_KEY) {
      return this.buildSpendLimitSegment(limit, pct, colors, workDays);
    }
    const icon = (key === 'session' || key === 'five_hour' || key === 'day') ? '⏱ ' : (key === 'week' || key === 'seven_day') ? '📅 ' : '⚡ ';
    const label = key === 'five_hour' || key === 'day' ? 'daily' : key === 'week' || key === 'seven_day' ? 'weekly' : key;
    const colorConfig = pct > 80 ? colors.rateCritical : pct > 50 ? colors.rateWarning : colors.rateHealthy;
    const reset = limit.resets_at ? ` ~${this.formatResetTime(limit.resets_at)}` : '';
    return { icon, label, value: `${pct}% used${reset}`, fg: colorConfig.fg, bg: colorConfig.bg };
  }

  private buildSpendLimitSegment(limit: RateLimit, pct: number, colors: SegmentColorMap, workDays: readonly number[]): Segment {
    const colorConfig = pct > 80 ? colors.rateCritical : pct > 50 ? colors.rateWarning : colors.rateHealthy;
    const parts: string[] = [];
    if (typeof limit.used_usd === 'number' && typeof limit.limit_usd === 'number') {
      parts.push(`${this.formatUsd(limit.used_usd)}/${this.formatUsd(limit.limit_usd)}`);
    }
    parts.push(`${pct}%`);
    if (limit.resets_at) {
      parts.push(`resets ${this.formatResetIn(limit.resets_at, workDays)}`);
    }
    return {
      icon: StatusParser.CREDITS_ICON,
      label: limit.period ?? StatusParser.SPEND_LABEL,
      value: parts.join(` ${StatusParser.CTX_VALUE_SEPARATOR} `),
      fg: colorConfig.fg,
      bg: colorConfig.bg,
    };
  }

  private formatUsd(amount: number): string {
    return `$${amount.toLocaleString('en-US', {
      minimumFractionDigits: StatusParser.DOLLAR_DECIMALS,
      maximumFractionDigits: StatusParser.DOLLAR_DECIMALS,
    })}`;
  }

  // Days and hours until the reset. A reset a day or more away also shows the work days left, counting today.
  private formatResetIn(resetsAt: number, workDays: readonly number[], nowSecs: number = Date.now() / 1000): string {
    const days = Math.floor((resetsAt - nowSecs) / StatusParser.SECS_PER_DAY);
    if (days < 1) {
      return `in ${this.formatResetTime(resetsAt, nowSecs)}`;
    }
    const dayText = `in ${days} ${days === 1 ? 'day' : 'days'}`;
    const work = this.countWorkDays(resetsAt, workDays, nowSecs);
    return `${dayText} (${work} ${work === 1 ? 'work day' : 'work days'})`;
  }

  // Local calendar days from today up to, not including, the reset day, that fall on a configured work weekday.
  private countWorkDays(resetsAt: number, workDays: readonly number[], nowSecs: number): number {
    const end = new Date(resetsAt * 1000);
    end.setHours(0, 0, 0, 0);
    let cursor = new Date(nowSecs * 1000);
    cursor.setHours(0, 0, 0, 0);
    let count = 0;
    while (cursor < end) {
      if (workDays.includes(cursor.getDay())) {
        count++;
      }
      cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + 1);
    }
    return count;
  }


  private formatResetTime(resetsAt: number, nowSecs: number = Date.now() / 1000): string {
    const secs = Math.max(0, resetsAt - nowSecs);
    if (secs < 60) { return 'soon'; }
    const mins = Math.floor(secs / 60);
    if (mins < 60) { return `${mins}m`; }
    const hours = Math.floor(mins / 60);
    const remMins = mins % 60;
    if (hours < 24) { return remMins > 0 ? `${hours}h${remMins}m` : `${hours}h`; }
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return remHours > 0 ? `${days}d${remHours}h` : `${days}d`;
  }

  private calcUsedPercent(limit: RateLimit): number | null {
    if (typeof limit.used_percentage === 'number') {
      return Math.round(limit.used_percentage);
    }
    if (typeof limit.percentage === 'number') {
      return Math.round(limit.percentage);
    }
    if (typeof limit.remaining === 'number' && typeof limit.limit === 'number' && limit.limit > 0) {
      return Math.round(((limit.limit - limit.remaining) / limit.limit) * 100);
    }
    if (typeof limit.used === 'number' && typeof limit.limit === 'number' && limit.limit > 0) {
      return Math.round((limit.used / limit.limit) * 100);
    }
    return null;
  }
}
