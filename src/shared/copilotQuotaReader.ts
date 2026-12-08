import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { CopilotDailyBudget, CopilotQuotaEntry, CopilotQuotaState } from '../types.ts';
import { isRecord } from './isRecord.ts';

export class CopilotQuotaReader {
  private static readonly DEFAULT_FILE_PATH = path.join(
    process.env['COPILOT_HOME'] ?? path.join(os.homedir(), '.copilot'),
    'harness-status-line-quota.json',
  );

  private readonly filePath: string;
  private readonly maxAgeMs: number | undefined;

  constructor(filePath?: string, maxAgeMs?: number) {
    this.filePath = filePath ?? CopilotQuotaReader.DEFAULT_FILE_PATH;
    this.maxAgeMs = maxAgeMs;
  }

  read(nowMs: number = Date.now()): CopilotQuotaState | null {
    const raw = this.readRaw();
    if (raw === null) {
      return null;
    }

    const state = this.parseState(raw);
    if (!state || state.updatedAt > nowMs) {
      return null;
    }

    const quotas = state.quotas.filter((quota) =>
      quota.resetDate === undefined || Date.parse(quota.resetDate) > nowMs,
    );
    if (this.maxAgeMs !== undefined && nowMs - state.updatedAt > this.maxAgeMs) {
      return null;
    }
    return quotas.length > 0 ? { ...state, quotas } : null;
  }

  private readRaw(): string | null {
    try {
      return fs.readFileSync(this.filePath, 'utf8');
    } catch (error) {
      if (error instanceof Error) {
        return null;
      }
      throw error;
    }
  }

  parseState(raw: string): CopilotQuotaState | null {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed) || !this.isFiniteNumber(parsed['updatedAt']) || !Array.isArray(parsed['quotas'])) {
        return null;
      }

      const quotas = parsed['quotas']
        .map((quota): CopilotQuotaEntry | null => this.parseQuota(quota))
        .filter((quota): quota is CopilotQuotaEntry => quota !== null);
      const polledAt = this.isFiniteNumber(parsed['polledAt']) ? parsed['polledAt'] : undefined;
      const source = typeof parsed['source'] === 'string' ? parsed['source'] : undefined;
      const ghUpdatedAt = this.isFiniteNumber(parsed['ghUpdatedAt']) ? parsed['ghUpdatedAt'] : undefined;
      const assistantUsageUpdatedAt = this.isFiniteNumber(parsed['assistantUsageUpdatedAt'])
        ? parsed['assistantUsageUpdatedAt']
        : undefined;
      const dailyBudget = this.parseDailyBudget(parsed['dailyBudget']);
      return quotas.length > 0
        ? {
            updatedAt: parsed['updatedAt'],
            ...(polledAt !== undefined ? { polledAt } : {}),
            ...(source !== undefined ? { source } : {}),
            ...(ghUpdatedAt !== undefined ? { ghUpdatedAt } : {}),
            ...(assistantUsageUpdatedAt !== undefined ? { assistantUsageUpdatedAt } : {}),
            quotas,
            ...(dailyBudget !== null ? { dailyBudget } : {}),
          }
        : null;
    } catch (error) {
      if (error instanceof Error) {
        return null;
      }
      throw error;
    }
  }

  private parseQuota(value: unknown): CopilotQuotaEntry | null {
    if (!isRecord(value)) {
      return null;
    }

    const id = value['id'];
    const remainingPercentage = value['remainingPercentage'];
    const resetDate = value['resetDate'];
    if (
      typeof id !== 'string' ||
      id.length === 0 ||
      !this.isFiniteNumber(remainingPercentage) ||
      remainingPercentage < 0 ||
      remainingPercentage > 100 ||
      (resetDate !== undefined && (typeof resetDate !== 'string' || Number.isNaN(Date.parse(resetDate))))
    ) {
      return null;
    }

    const unit = value['unit'] === 'aic' || value['unit'] === 'requests' || value['unit'] === 'usd' ? value['unit'] : undefined;
    const used = this.isFiniteNumber(value['used']) ? value['used'] : undefined;
    const entitlement = this.isFiniteNumber(value['entitlement']) ? value['entitlement'] : undefined;
    const remaining = this.isFiniteNumber(value['remaining']) ? value['remaining'] : undefined;
    const overagePermitted = typeof value['overagePermitted'] === 'boolean' ? value['overagePermitted'] : undefined;
    return {
      id,
      ...(unit !== undefined ? { unit } : {}),
      remainingPercentage,
      ...(used !== undefined ? { used } : {}),
      ...(entitlement !== undefined ? { entitlement } : {}),
      ...(remaining !== undefined ? { remaining } : {}),
      ...(overagePermitted !== undefined ? { overagePermitted } : {}),
      ...(typeof resetDate === 'string' ? { resetDate } : {}),
    };
  }

  // Optional: an older hub omits it, and a malformed one is dropped rather than failing the whole quota.
  private parseDailyBudget(value: unknown): CopilotDailyBudget | null {
    if (!isRecord(value)) {
      return null;
    }
    const { quota, day, remainingAtDayStartUsd, daysLeft, allowedPerDayUsd, overBudget } = value;
    const todayUsedUsd = this.isFiniteNumber(value['todayUsedUsd']) ? value['todayUsedUsd'] : null;
    if (
      typeof quota !== 'string' ||
      typeof day !== 'string' ||
      !this.isFiniteNumber(remainingAtDayStartUsd) ||
      !this.isFiniteNumber(daysLeft) ||
      !this.isFiniteNumber(allowedPerDayUsd) ||
      typeof overBudget !== 'boolean'
    ) {
      return null;
    }
    return { quota, day, todayUsedUsd, remainingAtDayStartUsd, daysLeft, allowedPerDayUsd, overBudget };
  }

  private isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
  }
}
