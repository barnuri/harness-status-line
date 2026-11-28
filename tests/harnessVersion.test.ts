import { describe, expect, it } from 'bun:test';
import { formatHarnessVersion } from '../src/shared/harnessVersion.ts';

describe('formatHarnessVersion', () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ['1.4.2', 'v1.4.2'],
    ['v1.4.2', 'v1.4.2'],
    ['vv1.4.2', 'v1.4.2'],
    ['V1.4.2', 'v1.4.2'],
    ['  v1.4.2\n', 'v1.4.2'],
    ['opencode v1.4.2', 'v1.4.2'],
    ['', ''],
    ['unknown', ''],
  ];

  for (const [raw, expected] of cases) {
    it(`formats ${JSON.stringify(raw)}`, () => {
      expect(formatHarnessVersion(raw)).toBe(expected);
    });
  }

  it('extracts prerelease and build metadata from CLI output', () => {
    expect(formatHarnessVersion('Claude Code v2.1.0-beta.1+abc123 (build)')).toBe('v2.1.0-beta.1+abc123');
  });
});
