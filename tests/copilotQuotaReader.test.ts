import { describe, expect, it, beforeEach, afterEach } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CopilotQuotaReader } from '../src/shared/copilotQuotaReader.ts';

describe('CopilotQuotaReader', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-quota-reader-'));
    file = path.join(dir, 'quota.json');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const write = (state: unknown): void => {
    fs.writeFileSync(file, JSON.stringify(state), 'utf8');
  };

  it('reads a fresh quota snapshot', () => {
    write({
      updatedAt: 10_000,
      quotas: [{ id: 'ai_credits', remainingPercentage: 25, resetDate: '2026-10-02T00:00:00Z' }],
    });

    expect(new CopilotQuotaReader(file, 5_000).read(12_000)).toEqual({
      updatedAt: 10_000,
      quotas: [{ id: 'ai_credits', remainingPercentage: 25, resetDate: '2026-10-02T00:00:00Z' }],
    });
  });

  it('reads the last successful poll timestamp', () => {
    write({
      updatedAt: 10_000,
      polledAt: 9_000,
      source: 'gh',
      ghUpdatedAt: 8_000,
      assistantUsageUpdatedAt: 9_500,
      quotas: [{ id: 'ai_credits', remainingPercentage: 25 }],
    });

    expect(new CopilotQuotaReader(file).read(12_000)).toMatchObject({
      polledAt: 9_000,
      source: 'gh',
      ghUpdatedAt: 8_000,
      assistantUsageUpdatedAt: 9_500,
    });
  });

  it('returns null for missing, malformed, or explicitly stale data', () => {
    expect(new CopilotQuotaReader(file).read(10_000)).toBeNull();

    fs.writeFileSync(file, '{invalid', 'utf8');
    expect(new CopilotQuotaReader(file).read(10_000)).toBeNull();

    write({ updatedAt: 1_000, quotas: [{ id: 'quota', remainingPercentage: 50 }] });
    expect(new CopilotQuotaReader(file, 100).read(1_101)).toBeNull();
  });

  it('keeps an old snapshot until its reset period ends by default', () => {
    write({
      updatedAt: 1_000,
      quotas: [{ id: 'quota', remainingPercentage: 50, resetDate: '2026-12-01T00:00:00Z' }],
    });

    expect(new CopilotQuotaReader(file).read(Date.parse('2026-11-29T00:00:00Z'))?.quotas).toHaveLength(1);
  });

  it('rejects future timestamps', () => {
    write({ updatedAt: 10_001, quotas: [{ id: 'quota', remainingPercentage: 50 }] });
    expect(new CopilotQuotaReader(file).read(10_000)).toBeNull();
  });

  it('drops reset quotas and malformed entries', () => {
    write({
      updatedAt: 10_000,
      quotas: [
        { id: 'expired', remainingPercentage: 80, resetDate: '1970-01-01T00:00:00Z' },
        { id: 'invalid', remainingPercentage: 120 },
        { id: 'current', remainingPercentage: 15 },
      ],
    });

    expect(new CopilotQuotaReader(file).read(10_000)?.quotas).toEqual([
      { id: 'current', remainingPercentage: 15 },
    ]);
  });

  it('parseState keeps the unit, remaining, and overage fields', () => {
    const quota = {
      id: 'premium_interactions',
      unit: 'aic',
      used: 12_626,
      entitlement: 33_000,
      remaining: 20_489,
      remainingPercentage: 62,
      overagePermitted: false,
      resetDate: '2026-11-01T00:00:00Z',
    };

    expect(new CopilotQuotaReader(file).parseState(JSON.stringify({ updatedAt: 10_000, quotas: [quota] }))).toEqual({
      updatedAt: 10_000,
      quotas: [quota],
    });
  });

  it('parseState drops an unknown unit and mistyped optional fields', () => {
    const raw = JSON.stringify({
      updatedAt: 10_000,
      quotas: [{ id: 'premium_interactions', unit: 'tokens', remaining: '5', overagePermitted: 'yes', remainingPercentage: 40 }],
    });

    expect(new CopilotQuotaReader(file).parseState(raw)?.quotas).toEqual([
      { id: 'premium_interactions', remainingPercentage: 40 },
    ]);
  });

  it('parseState still parses the 2026-10-01 shape without a unit', () => {
    const quota = {
      id: 'premium_interactions',
      used: 12_225,
      entitlement: 10_000,
      remainingPercentage: 0,
      resetDate: '2026-11-01T00:00:00Z',
    };

    expect(new CopilotQuotaReader(file).parseState(JSON.stringify({ updatedAt: 10_000, quotas: [quota] }))).toEqual({
      updatedAt: 10_000,
      quotas: [quota],
    });
  });

  const dailyBudget = {
    quota: 'premium_interactions',
    day: '2026-12-08',
    todayUsedUsd: 68.61,
    remainingAtDayStartUsd: 1077.32,
    daysLeft: 23,
    allowedPerDayUsd: 46.84,
    overBudget: true,
  };
  const quotas = [{ id: 'premium_interactions', remainingPercentage: 40 }];

  it('parseState keeps the llm-hub dailyBudget', () => {
    const state = new CopilotQuotaReader(file).parseState(JSON.stringify({ updatedAt: 10_000, quotas, dailyBudget }));

    expect(state?.dailyBudget).toEqual(dailyBudget);
  });

  it('parseState reads a null todayUsedUsd and omits a missing dailyBudget', () => {
    const reader = new CopilotQuotaReader(file);
    const noReading = reader.parseState(JSON.stringify({ updatedAt: 10_000, quotas, dailyBudget: { ...dailyBudget, todayUsedUsd: null } }));
    const oldHub = reader.parseState(JSON.stringify({ updatedAt: 10_000, quotas }));

    expect(noReading?.dailyBudget?.todayUsedUsd).toBeNull();
    expect(oldHub).toEqual({ updatedAt: 10_000, quotas });
  });

  it('parseState drops a malformed dailyBudget but keeps the quota', () => {
    const state = new CopilotQuotaReader(file).parseState(
      JSON.stringify({ updatedAt: 10_000, quotas, dailyBudget: { ...dailyBudget, overBudget: 'yes' } }),
    );

    expect(state).toEqual({ updatedAt: 10_000, quotas });
  });
});
