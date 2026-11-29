import { describe, expect, it } from 'bun:test';
import { OpencodeStatusLinePlugin } from '../src/opencode/plugin.ts';
import type { RgbColor, Segment } from '../src/types.ts';

const color: RgbColor = [255, 255, 255];
const versionColor: RgbColor = [14, 116, 144];

function segment(value: string, icon = ''): Segment {
  return { icon, label: '', value, fg: color, bg: color };
}

function versioned(current: Segment[], appVersion = '2.4.1', visible = true): Segment[] {
  const plugin = Object.create(OpencodeStatusLinePlugin.prototype) as OpencodeStatusLinePlugin;
  Object.assign(plugin, {
    context: { app: { version: appVersion } },
    config: { segments: { version: visible }, colors: { model: { fg: color, bg: color }, version: { fg: color, bg: versionColor } } },
    harnessVersionReader: { read: () => '' },
  });
  const method = plugin as unknown as { versionedSegments: (segments: Segment[]) => Segment[] };
  return method.versionedSegments(current);
}

describe('opencode plugin version chip', () => {
  it('claims one footer without appending a second copy', () => {
    const placements = (OpencodeStatusLinePlugin as unknown as { PLACEMENTS: ReadonlyArray<{ append?: string; replace?: string }> }).PLACEMENTS;
    expect(placements).toEqual([{ replace: 'prompt.footer' }]);
  });

  it('shows the version at startup without a model', () => {
    const segments = versioned([segment('keystone', '📁 ')]);
    expect(segments.map((item) => item.value)).toContain('v2.4.1');
  });

  it('places a separate version chip after a selected model', () => {
    const segments = versioned([segment('claude-sonnet-5-5', '🤖 ')]);
    expect(segments.map((item) => item.value)).toEqual(['claude-sonnet-5-5', 'v2.4.1']);
  });

  it('removes stale standalone chips before inserting one normalized chip', () => {
    const segments = versioned([
      segment('opencode vv2.4.1', '🏷 '),
      segment('v2.4.1'),
      segment('claude-sonnet-5-5', '🤖 '),
    ]);
    expect(segments.map((item) => item.value)).toEqual(['claude-sonnet-5-5', 'v2.4.1']);
  });

  it('hides the version chip when segments.version is false', () => {
    const segments = versioned([segment('claude-sonnet-5-5', '🤖 '), segment('v2.4.1')], '2.4.1', false);
    expect(segments.map((item) => item.value)).toEqual(['claude-sonnet-5-5']);
  });

  it('uses the version color instead of the model color', () => {
    const segments = versioned([segment('claude-sonnet-5-5', '🤖 ')]);
    expect(segments[1]?.bg).toEqual(versionColor);
    expect(segments[1]?.bg).not.toEqual(segments[0]?.bg);
  });
});
