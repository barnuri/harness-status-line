import { describe, expect, it } from 'bun:test';
import { OpencodeStatusLinePlugin } from '../src/opencode/plugin.ts';
import type { RgbColor, Segment } from '../src/types.ts';

const color: RgbColor = { r: 255, g: 255, b: 255 };

function segment(value: string, icon = ''): Segment {
  return { icon, label: '', value, fg: color, bg: color };
}

function versioned(current: Segment[], appVersion = '2.4.1'): Segment[] {
  const plugin = Object.create(OpencodeStatusLinePlugin.prototype) as OpencodeStatusLinePlugin;
  Object.assign(plugin, {
    context: { app: { version: appVersion } },
    config: { colors: { model: { fg: color, bg: color } } },
    harnessVersionReader: { read: () => '' },
  });
  const method = plugin as unknown as { versionedSegments: (segments: Segment[]) => Segment[] };
  return method.versionedSegments(current);
}

describe('opencode plugin version chip', () => {
  it('shows the version at startup without a model', () => {
    const segments = versioned([segment('keystone', '📁 ')]);
    expect(segments.map((item) => item.value)).toContain('opencode v2.4.1');
  });

  it('appends the version to a selected model', () => {
    const segments = versioned([segment('claude-sonnet-5-5', '🤖 ')]);
    expect(segments.find((item) => item.icon === '🤖 ')).toMatchObject({
      value: 'claude-sonnet-5-5',
      trimSuffix: ' v2.4.1',
    });
    expect(segments.some((item) => item.value.startsWith('opencode '))).toBeFalse();
  });

  it('keeps one normalized version when the model already includes it', () => {
    const segments = versioned([segment('claude-sonnet-5-5 vv2.4.1', '🤖 ')]);
    expect(segments[0]).toMatchObject({ value: 'claude-sonnet-5-5', trimSuffix: ' v2.4.1' });
  });

  it('normalizes an existing standalone version chip', () => {
    const segments = versioned([segment('opencode vv2.4.1')]);
    expect(segments.map((item) => item.value)).toEqual(['opencode v2.4.1']);
  });
});
