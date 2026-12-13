import type { CopilotQuotaState, LlmHubAuto, LlmHubToday, StatusJSON } from '../types.ts';
import { CopilotQuotaEnricher } from './copilotQuotaEnricher.ts';
import { LlmHubClient } from './llmHubClient.ts';
import { LlmHubStore } from './llmHubStore.ts';
import { PayloadClassifier } from './payloadClassifier.ts';

// Claude Code on llm-hub: show Auto's pick (copilot/*) or the Smart Auto selection (hub/*), and the Copilot quota.
export class LlmHubEnricher {
  private static readonly COPILOT_PROFILE = 'copilot';
  private static readonly HUB_PROFILE = 'hub';
  // llm-hub names Auto "<profile>/auto" (balance) or "<profile>/auto-<tier>".
  private static readonly AUTO_MODEL = /^auto(?:-[a-z]+)?$/;
  // Smart Auto is "hub/smart-auto" or "hub/smart-auto-<tier>".
  private static readonly SMART_AUTO_MODEL = /^smart-auto(?:-[a-z]+)?$/;

  private readonly env: Readonly<Record<string, string | undefined>>;
  private readonly storeDir: string | undefined;
  private readonly timeoutMs: number | undefined;
  private readonly copilotQuota: CopilotQuotaEnricher;

  constructor(
    env?: Readonly<Record<string, string | undefined>>,
    storeDir?: string,
    timeoutMs?: number,
    copilotQuota?: CopilotQuotaEnricher,
  ) {
    this.env = env ?? process.env;
    this.storeDir = storeDir;
    this.timeoutMs = timeoutMs;
    this.copilotQuota = copilotQuota ?? new CopilotQuotaEnricher();
  }

  // A bare Auto name (e.g. gpt-6.1-sol) is a Copilot model; a Smart Auto selection already carries its profile.
  private static qualify(model: string): string {
    return model.includes('/') ? model : `${LlmHubEnricher.COPILOT_PROFILE}/${model}`;
  }

  async apply(status: StatusJSON, nowMs: number = Date.now()): Promise<StatusJSON> {
    const classifier = new PayloadClassifier(this.env);
    const baseUrl = classifier.gatewayBaseUrl(status);
    if (!baseUrl) {
      return status;
    }
    // An alias such as `opus` can reach the status line as a bare id; the hub's default Copilot profile serves it.
    const modelId = classifier.hubModelId(status) ?? `${LlmHubEnricher.COPILOT_PROFILE}/`;
    const [profile = '', bareModel = ''] = modelId.split('/');
    const isCopilot = profile === LlmHubEnricher.COPILOT_PROFILE;
    const isHub = profile === LlmHubEnricher.HUB_PROFILE;
    if (!isCopilot && !isHub) {
      return this.applyOwnProfileQuota(status, baseUrl, profile, nowMs, modelId.slice(profile.length + 1));
    }

    const client = new LlmHubClient(baseUrl, this.env['ANTHROPIC_AUTH_TOKEN'], this.timeoutMs);
    const store = new LlmHubStore(client.baseUrl, this.storeDir);
    let result = status;
    if (isCopilot && LlmHubEnricher.AUTO_MODEL.test(bareModel) && status.session_id) {
      const auto = await this.resolveDecision(client, store, status.session_id, nowMs);
      result = auto ? { ...result, llm_hub_auto: auto } : result;
    }
    if (isHub && LlmHubEnricher.SMART_AUTO_MODEL.test(bareModel) && status.session_id) {
      const selection = await this.resolveSelection(client, store, status.session_id, nowMs);
      result = selection ? { ...result, llm_hub_auto: selection } : result;
    }
    if (isHub && status.session_id && result.llm_hub_auto?.model.startsWith(`${LlmHubEnricher.COPILOT_PROFILE}/`)) {
      store.markCopilotUsed(status.session_id, nowMs);
    }
    // The ctx denominator is the window the hub serves for the model it chose, not Claude's default size; the list price shows beside its name.
    // Before a pick, a payload without a window (opencode on an unlisted size) takes the requested model's window instead.
    const chosen = result.llm_hub_auto?.model;
    const ctxSize = status.context_window?.context_window_size ?? status.context_window?.size ?? status.context_window?.displayed_context_limit;
    const sizeless = status.context_window !== undefined && ctxSize === undefined;
    const lookup = chosen ? LlmHubEnricher.qualify(chosen) : sizeless ? modelId : null;
    const served = lookup ? await client.fetchModelInfo(lookup) : null;
    if (served !== null && result.llm_hub_auto) {
      result = { ...result, llm_hub_auto: { ...result.llm_hub_auto, price: served.price } };
    }
    if (served !== null && status.context_window) {
      const ctx = status.context_window;
      const tokens = ctx.current_context_tokens ?? ctx.total_input_tokens;
      const percent = typeof tokens === 'number' && tokens >= 0 ? (tokens / served.window) * 100 : ctx.current_context_used_percentage;
      result = {
        ...result,
        context_window: { ...ctx, context_window_size: served.window, displayed_context_limit: undefined, current_context_used_percentage: percent },
        llm_hub_auto: served.oneMillion && result.llm_hub_auto ? { ...result.llm_hub_auto, model: `${result.llm_hub_auto.model}[1m]` } : result.llm_hub_auto,
      };
    }
    // A model served by another profile (for example llmgw) shows that profile's own quota. Only a bare Auto name
    // carries no profile, so it falls through to the Copilot quota below.
    const servedModel = result.llm_hub_auto?.model;
    const servedProfile = servedModel?.includes('/') ? servedModel.split('/')[0] : undefined;
    const ownQuotaProfile =
      servedProfile !== undefined && servedProfile !== '' && servedProfile !== LlmHubEnricher.COPILOT_PROFILE && servedProfile !== LlmHubEnricher.HUB_PROFILE
        ? servedProfile
        : undefined;
    // Quota is Copilot-only. A Smart Auto session shows it once it has used a Copilot model; a Smart Auto session with none has no Copilot seat to report.
    const copilotSession = isHub && status.session_id !== undefined && store.wasCopilotUsed(status.session_id);
    if (status.harness === 'opencode') {
      const profile = ownQuotaProfile ?? (isCopilot || copilotSession ? LlmHubEnricher.COPILOT_PROFILE : undefined);
      if (profile && !status.copilot_quota) {
        const quota = await this.resolveProfileUsage(client, store, profile, nowMs);
        result = quota ? { ...result, copilot_quota: quota, rate_limits: undefined } : result;
      }
    } else if (ownQuotaProfile !== undefined && !status.copilot_quota) {
      const quota = await this.resolveProfileUsage(client, store, ownQuotaProfile, nowMs);
      result = quota ? { ...result, copilot_quota: quota, rate_limits: undefined } : result;
    } else if (isCopilot || copilotSession) {
      result = this.copilotQuota.applyForCopilotRoute({ ...result, copilot_quota: undefined, rate_limits: undefined }, nowMs);
    }
    const today = await this.resolveTodayCost(client, store, nowMs);
    result = today ? { ...result, llm_hub_today: today } : result;
    return result;
  }


  // A session started on another profile's model (for example llmgw/...) shows that profile's quota, and nothing else from the hub.
  private async applyOwnProfileQuota(status: StatusJSON, baseUrl: string, profile: string, nowMs: number, peerModel = ''): Promise<StatusJSON> {
    if (profile === LlmHubEnricher.COPILOT_PROFILE && status.harness !== 'opencode') {
      return this.copilotQuota.applyForCopilotRoute({ ...status, copilot_quota: undefined, rate_limits: undefined }, nowMs);
    }
    if (status.copilot_quota) {
      return status;
    }
    const client = new LlmHubClient(baseUrl, this.env['ANTHROPIC_AUTH_TOKEN'], this.timeoutMs);
    const store = new LlmHubStore(client.baseUrl, this.storeDir);
    const quota = (await this.resolveProfileUsage(client, store, profile, nowMs)) ?? (await this.resolvePeerUsage(client, profile, peerModel, nowMs));
    return quota ? { ...status, copilot_quota: quota, rate_limits: undefined } : status;
  }

  private async resolveDecision(
    client: LlmHubClient,
    store: LlmHubStore,
    session: string,
    nowMs: number,
  ): Promise<LlmHubAuto | null> {
    if (store.isBackingOff(nowMs)) {
      return store.readDecision(session);
    }
    const lookup = await client.fetchDecision(session);
    if (lookup === null) {
      store.recordFailure(nowMs);
      return store.readDecision(session);
    }
    if (lookup.decision === null) {
      return store.readDecision(session);
    }
    store.writeDecision(session, lookup.decision, nowMs);
    return lookup.decision;
  }

  // A live hub answer is shown as is; when the hub is unreachable, the stored last-known copy is shown with its age.
  private async resolveSelection(
    client: LlmHubClient,
    store: LlmHubStore,
    session: string,
    nowMs: number,
  ): Promise<LlmHubAuto | null> {
    if (store.isBackingOff(nowMs)) {
      return store.readSelection(session, nowMs);
    }
    const lookup = await client.fetchSmartAutoCurrent(session);
    if (lookup === null) {
      store.recordFailure(nowMs);
      return store.readSelection(session, nowMs);
    }
    if (lookup.selection === null) {
      return store.readSelection(session, nowMs);
    }
    store.writeSelection(session, lookup.selection, nowMs);
    return lookup.selection;
  }

  // <peer>/<profile>/<model>: the peer's hub owns the usage of its profile (for example mac/copilot/...), so ask it.
  private async resolvePeerUsage(client: LlmHubClient, peer: string, peerModel: string, nowMs: number): Promise<CopilotQuotaState | null> {
    const inner = peerModel.split('/')[0];
    if (!inner || !peerModel.includes('/')) {
      return null;
    }
    const peerBase = await client.fetchPeerBaseUrl(peer);
    if (peerBase === null) {
      return null;
    }
    const peerClient = new LlmHubClient(peerBase, undefined, this.timeoutMs);
    const store = new LlmHubStore(peerClient.baseUrl, this.storeDir);
    return this.resolveProfileUsage(peerClient, store, inner, nowMs);
  }

  private async resolveProfileUsage(
    client: LlmHubClient,
    store: LlmHubStore,
    profile: string,
    nowMs: number,
  ): Promise<CopilotQuotaState | null> {
    const stored = store.readUsage(profile);
    if (stored && store.isUsageFresh(stored, nowMs)) {
      return this.withoutExpiredQuotas(stored.state, nowMs);
    }
    if (store.isBackingOff(nowMs)) {
      return stored ? this.withoutExpiredQuotas(stored.state, nowMs) : null;
    }
    const state = await client.fetchProfileUsage(profile);
    if (state === 'no-source') {
      return null;
    }
    if (state === null) {
      store.recordFailure(nowMs);
      return stored ? this.withoutExpiredQuotas(stored.state, nowMs) : null;
    }
    store.writeUsage(profile, state, nowMs);
    return this.withoutExpiredQuotas(state, nowMs);
  }

  // Fresh hub answer when cached within a minute; otherwise the hub is asked, and an unreachable hub shows nothing rather than a stale total.
  private async resolveTodayCost(client: LlmHubClient, store: LlmHubStore, nowMs: number): Promise<LlmHubToday | null> {
    const cached = store.readTodayCost(nowMs);
    if (cached) {
      return cached;
    }
    if (store.isTodayBackingOff(nowMs)) {
      return null;
    }
    const today = await client.fetchTodayCost();
    if (today === null) {
      store.recordTodayFailure(nowMs);
      return null;
    }
    store.writeTodayCost(today, nowMs);
    return today;
  }

  // A stored snapshot can outlive its quota period while the hub is unreachable.
  private withoutExpiredQuotas(state: CopilotQuotaState, nowMs: number): CopilotQuotaState | null {
    const quotas = state.quotas.filter((quota) => quota.resetDate === undefined || Date.parse(quota.resetDate) > nowMs);
    return quotas.length > 0 ? { ...state, quotas } : null;
  }
}
