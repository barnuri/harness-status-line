import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { StatusParser } from '../src/statusParser.ts';
import { StatusRenderer } from '../src/statusRenderer.ts';
import { CursorAutoModelReader } from '../src/shared/cursorAutoModelReader.ts';
import { CopilotEffortReader } from '../src/shared/copilotEffortReader.ts';
import { ConfigManager } from '../src/configManager.ts';
import { OrchStateReader } from '../src/opencode/orchStateReader.ts';
import { OpencodeJobReader } from '../src/opencode/jobStateReader.ts';
import { OpencodeScheduleReader } from '../src/opencode/scheduleStateReader.ts';
import { writeWorkflowActiveState } from '../src/shared/workflowActiveState.ts';
import type { Config, Segment, StatusJSON } from '../src/types.ts';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const cfg = ConfigManager.DEFAULT_CONFIG;

function makeConfig(overrides?: Partial<Config>): Config {
  return { ...cfg, ...overrides };
}

const parser = new StatusParser();

// A reset this far ahead; the 30 s pad keeps the floored unit at the stated value.
const resetAfter = (secs: number): string => new Date(Date.now() + secs * 1000 + 30_000).toISOString();
const inDays = (days: number): string => resetAfter(days * 24 * 3600);
const inHours = (hours: number): string => resetAfter(hours * 3600);
const inMinutes = (minutes: number): string => resetAfter(minutes * 60);

// The auth segment reads these env vars, which a developer's shell may set. Clear them per test
// and restore the real values afterwards, so results do not depend on the machine.
const AUTH_ENV_KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_SERVER_NAME'] as const;
const savedAuthEnv: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const key of AUTH_ENV_KEYS) {
    savedAuthEnv[key] = process.env[key];
    delete process.env[key];
  }
});
afterEach(() => {
  for (const key of AUTH_ENV_KEYS) {
    if (savedAuthEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = savedAuthEnv[key];
    }
  }
});

// ────────────────────────────────────────────────────────
// parse()
// ────────────────────────────────────────────────────────

describe('harness version segment', () => {
  const harnesses: ReadonlyArray<readonly [string, StatusJSON]> = [
    ['Claude Code', { version: 'Claude Code v2.1.0' }],
    ['Cursor CLI', { render_width_chars: 120, version: 'Cursor v1.2.3' }],
    ['Copilot CLI', { username: 'octocat', version: 'copilot v0.0.420' }],
    ['opencode', { harness: 'opencode', version: 'opencode v2.4.1' }],
  ];

  for (const [harness, status] of harnesses) {
    it(`renders the ${harness} payload version once without a model`, () => {
      const segments = parser.buildSegments(status, cfg);
      const versions = segments.filter((segment) => /^v\d+\.\d+\.\d+$/.test(segment.value));
      expect(versions).toHaveLength(1);
      expect(versions[0]?.value).toMatch(/^v\d+\.\d+\.\d+$/);
      expect(versions[0]?.value).not.toContain('vv');
      const rendered = new StatusRenderer().render(segments, 0, cfg);
      expect(rendered.match(/v\d+\.\d+\.\d+/g)).toHaveLength(1);
    });

    it(`places the ${harness} version chip directly after the model`, () => {
      const modelStatus = { ...status, model: harness === 'Claude Code' ? 'claude-sonnet-4-6' : { display_name: 'Auto' } };
      const segments = parser.buildSegments(modelStatus, cfg);
      const modelIndex = segments.findIndex((segment) => segment.icon === '🤖 ');
      expect(segments[modelIndex]?.value).not.toContain(' v');
      expect(segments[modelIndex + 1]?.value).toMatch(/^v\d+\.\d+\.\d+$/);
      expect(segments[modelIndex + 1]?.bg).toEqual(cfg.colors.version.bg);
      expect(segments[modelIndex + 1]?.bg).not.toEqual(segments[modelIndex]?.bg);
    });
  }

  it('shows no version chip for an unparseable payload value', () => {
    const segments = parser.buildSegments({ model: 'claude-sonnet-4-6', version: 'unknown' }, cfg);
    expect(segments.map((segment) => segment.value)).toEqual(['claude-sonnet-4-6', 'Sub']);
  });

  it('hides the version chip when segments.version is false', () => {
    const config = makeConfig({ segments: { ...cfg.segments, version: false } });
    const segments = parser.buildSegments({ model: 'claude-sonnet-4-6', version: 'Claude Code v2.1.0' }, config);
    expect(segments.map((segment) => segment.value)).toEqual(['claude-sonnet-4-6', 'Sub']);
  });
});

describe('StatusParser.parse()', () => {
  it('returns empty object for empty string', () => {
    expect(parser.parse('')).toEqual({});
  });

  it('returns empty object for whitespace-only string', () => {
    expect(parser.parse('   \n  ')).toEqual({});
  });

  it('returns empty object for invalid JSON', () => {
    expect(parser.parse('{not json}')).toEqual({});
  });

  it('parses valid JSON', () => {
    expect(parser.parse('{"model": "claude-3"}')).toEqual({ model: 'claude-3' });
  });
});

// ────────────────────────────────────────────────────────
// buildSegments() — folder
// ────────────────────────────────────────────────────────

describe('buildSegments() — folder segment', () => {
  it('extracts folder from cwd', () => {
    const segs = parser.buildSegments({ cwd: '/home/user/my-project' }, cfg);
    const seg = segs.find(s => s.icon === '📁 ');
    expect(seg?.value).toBe('my-project');
  });

  it('extracts folder from workspace.current_dir when cwd is absent', () => {
    const segs = parser.buildSegments({ workspace: { current_dir: '/repos/my-repo' } }, cfg);
    const seg = segs.find(s => s.icon === '📁 ');
    expect(seg?.value).toBe('my-repo');
  });

  it('uses OLED folder colors (bg slate, fg light)', () => {
    const segs = parser.buildSegments({ cwd: '/home/user/proj' }, cfg);
    const seg = segs.find(s => s.icon === '📁 ')!;
    expect(seg.bg).toEqual([30, 41, 59]);
    expect(seg.fg).toEqual([248, 250, 252]);
  });

  it('omits folder segment when visibility.folder is false', () => {
    const config = makeConfig({ segments: { ...cfg.segments, folder: false } });
    const segs = parser.buildSegments({ cwd: '/home/user/proj' }, config);
    expect(segs.find(s => s.icon === '📁 ')).toBeUndefined();
  });

  it('omits folder when cwd and workspace are absent', () => {
    const segs = parser.buildSegments({}, cfg);
    expect(segs.find(s => s.icon === '📁 ')).toBeUndefined();
  });
});

// ────────────────────────────────────────────────────────
// buildSegments() — slug segment
// ────────────────────────────────────────────────────────

describe('buildSegments() — slug segment', () => {
  const slugDir = path.join(os.homedir(), '.claude', 'session-slugs');
  const SLUG_ENV_KEYS = [
    'CURSOR_CONVERSATION_ID',
    'CLAUDE_CODE_SESSION_ID',
    'CODEX_THREAD_ID',
    'GROK_SESSION_ID',
    'GEMINI_SESSION_ID',
    'DSH_SESSION_ID',
    'DEEPSEEK_SESSION_ID',
  ] as const;

  function withClearedSlugEnv(run: () => void): void {
    const saved: Record<string, string | undefined> = {};
    for (const key of SLUG_ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    try {
      run();
    } finally {
      for (const key of SLUG_ENV_KEYS) {
        const prev = saved[key];
        if (prev === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = prev;
        }
      }
    }
  }

  function writeSlugFile(sessionId: string, slug: string): void {
    fs.mkdirSync(slugDir, { recursive: true });
    fs.writeFileSync(path.join(slugDir, sessionId), slug + '\n', 'utf-8');
  }

  function removeSlugFile(sessionId: string): void {
    try {
      fs.unlinkSync(path.join(slugDir, sessionId));
    } catch {
      // already absent
    }
  }

  it('reads the slug from ~/.claude/session-slugs/<session_id> when session_id is present', () => {
    const sessionId = 'test-slug-segment-session';
    writeSlugFile(sessionId, '2026-07-29-skills-evolvement');
    try {
      const segs = parser.buildSegments({ session_id: sessionId }, cfg);
      const seg = segs.find(s => s.icon === '🏷 ');
      expect(seg?.value).toBe('2026-07-29-skills-evolvement');
    } finally {
      removeSlugFile(sessionId);
    }
  });

  it('omits the slug segment when no slug file exists for the session', () => {
    const segs = parser.buildSegments({ session_id: 'session-with-no-slug-file' }, cfg);
    expect(segs.find(s => s.icon === '🏷 ' && s.value.startsWith('session-with'))).toBeUndefined();
  });

  it('omits the slug segment when session_id is absent', () => {
    withClearedSlugEnv(() => {
      const segs = parser.buildSegments({}, cfg);
      expect(segs.find(s => s.icon === '🏷 ' && s.value !== 'v2.1.322')).toBeUndefined();
    });
  });

  it('falls back to CURSOR_CONVERSATION_ID when status.session_id is absent', () => {
    const conversationId = 'test-cursor-conversation-id';
    writeSlugFile(conversationId, '2026-08-16-cursor-slug');
    withClearedSlugEnv(() => {
      process.env['CURSOR_CONVERSATION_ID'] = conversationId;
      try {
        const segs = parser.buildSegments({}, cfg);
        const seg = segs.find(s => s.icon === '🏷 ');
        expect(seg?.value).toBe('2026-08-16-cursor-slug');
      } finally {
        removeSlugFile(conversationId);
      }
    });
  });

  it('falls back to GROK_SESSION_ID when status.session_id is absent', () => {
    const grokId = 'test-grok-session-id';
    writeSlugFile(grokId, '2026-08-16-grok-slug');
    withClearedSlugEnv(() => {
      process.env['GROK_SESSION_ID'] = grokId;
      try {
        const segs = parser.buildSegments({}, cfg);
        const seg = segs.find(s => s.icon === '🏷 ');
        expect(seg?.value).toBe('2026-08-16-grok-slug');
      } finally {
        removeSlugFile(grokId);
      }
    });
  });

  it('omits slug segment when visibility.slug is false', () => {
    const sessionId = 'test-slug-visibility-off';
    writeSlugFile(sessionId, 'some-slug');
    try {
      const config = makeConfig({ segments: { ...cfg.segments, slug: false } });
      const segs = parser.buildSegments({ session_id: sessionId }, config);
      expect(segs.find(s => s.icon === '🏷 ' && s.value !== 'v2.1.322')).toBeUndefined();
    } finally {
      removeSlugFile(sessionId);
    }
  });
});

// ────────────────────────────────────────────────────────
// buildSegments() — git branch
// ────────────────────────────────────────────────────────

class FakeParser extends StatusParser {
  private fakeBranch: string | null;

  constructor(branch: string | null) {
    super();
    this.fakeBranch = branch;
  }

  protected override detectGitBranch(_cwd: string): string | null {
    return this.fakeBranch;
  }
}

class FakeGhxParser extends StatusParser {
  constructor(private readonly fakeProfile: string | null) {
    super();
  }

  protected override detectGitBranch(_cwd: string): string | null {
    return 'main';
  }

  protected override detectGhxProfile(_cwd: string): string | null {
    return this.fakeProfile;
  }
}

describe('buildSegments() — ghx profile segment', () => {
  it('shows the ghx profile for the cwd', () => {
    const segs = new FakeGhxParser('work').buildSegments({ cwd: '/repo' }, cfg);
    expect(segs.find(s => s.label === 'ghx')?.value).toBe('work');
  });

  it('places the ghx segment right after git', () => {
    const segs = new FakeGhxParser('work').buildSegments({ cwd: '/repo' }, cfg);
    const gitIndex = segs.findIndex(s => s.label === 'git');
    expect(segs[gitIndex + 1]?.label).toBe('ghx');
  });

  it('omits the ghx segment when no profile matches', () => {
    const segs = new FakeGhxParser(null).buildSegments({ cwd: '/repo' }, cfg);
    expect(segs.find(s => s.label === 'ghx')).toBeUndefined();
  });

  it('omits the ghx segment when there is no cwd', () => {
    const segs = new FakeGhxParser('work').buildSegments({}, cfg);
    expect(segs.find(s => s.label === 'ghx')).toBeUndefined();
  });

  it('omits the ghx segment when disabled', () => {
    const disabled = { ...cfg, segments: { ...cfg.segments, ghx: false } };
    const segs = new FakeGhxParser('work').buildSegments({ cwd: '/repo' }, disabled);
    expect(segs.find(s => s.label === 'ghx')).toBeUndefined();
  });
});

describe('detectGhxProfile()', () => {
  class ExposedParser extends StatusParser {
    detect(cwd: string): string | null {
      return this.detectGhxProfile(cwd);
    }
  }

  it('returns null for a missing directory', () => {
    expect(new ExposedParser().detect('/definitely/not/here')).toBeNull();
  });
});

describe('buildSegments() — git branch segment', () => {
  it('includes git segment when branch is "main"', () => {
    const p = new FakeParser('main');
    const segs = p.buildSegments({ cwd: '/repo' }, cfg);
    expect(segs.find(s => s.label === 'git')?.value).toBe('main');
  });

  it('includes git segment when branch is "feature/foo"', () => {
    const p = new FakeParser('feature/foo');
    const segs = p.buildSegments({ cwd: '/repo' }, cfg);
    expect(segs.find(s => s.label === 'git')?.value).toBe('feature/foo');
  });

  it('uses git colors from config', () => {
    const p = new FakeParser('main');
    const segs = p.buildSegments({ cwd: '/repo' }, cfg);
    const seg = segs.find(s => s.label === 'git')!;
    expect(seg.bg).toEqual(cfg.colors.git.bg);
    expect(seg.fg).toEqual(cfg.colors.git.fg);
  });

  it('git icon is ⎇  (BMP branch symbol)', () => {
    const p = new FakeParser('main');
    const segs = p.buildSegments({ cwd: '/repo' }, cfg);
    expect(segs.find(s => s.label === 'git')?.icon).toBe('⎇ ');
  });

  it('omits git segment when visibility.git is false', () => {
    const p = new FakeParser('main');
    const config = makeConfig({ segments: { ...cfg.segments, git: false } });
    const segs = p.buildSegments({ cwd: '/repo' }, config);
    expect(segs.find(s => s.label === 'git')).toBeUndefined();
  });

  it('omits git segment when detectGitBranch returns null', () => {
    const p = new FakeParser(null);
    const segs = p.buildSegments({ cwd: '/repo' }, cfg);
    expect(segs.find(s => s.label === 'git')).toBeUndefined();
  });

  it('omits git segment when detectGitBranch returns "HEAD" (detached)', () => {
    const p = new FakeParser('HEAD');
    const segs = p.buildSegments({ cwd: '/repo' }, cfg);
    expect(segs.find(s => s.label === 'git')).toBeUndefined();
  });

  it('omits git segment when no cwd in status', () => {
    const p = new FakeParser('main');
    const segs = p.buildSegments({}, cfg);
    expect(segs.find(s => s.label === 'git')).toBeUndefined();
  });

  it('git segment appears after folder and before model', () => {
    const p = new FakeParser('main');
    const segs = p.buildSegments({ cwd: '/repo/proj', model: 'claude' }, cfg);
    const labels = segs.map(s => s.label || s.icon);
    const folderIdx = labels.indexOf('📁 ');
    const gitIdx = segs.findIndex(s => s.label === 'git');
    const modelIdx = labels.indexOf('🤖 ');
    expect(folderIdx).toBeLessThan(gitIdx);
    expect(gitIdx).toBeLessThan(modelIdx);
  });
});

// ────────────────────────────────────────────────────────
// buildSegments() — model
// ────────────────────────────────────────────────────────

describe('buildSegments() — model segment', () => {
  it('includes model segment when model is present', () => {
    const segs = parser.buildSegments({ model: 'claude-sonnet' }, cfg);
    const seg = segs.find(s => s.icon === '🤖 ');
    expect(seg?.value).toBe('claude-sonnet');
  });

  it('uses OLED model colors (bg slate-700, fg light)', () => {
    const segs = parser.buildSegments({ model: 'claude-opus' }, cfg);
    const seg = segs.find(s => s.icon === '🤖 ')!;
    expect(seg.bg).toEqual([51, 65, 85]);
    expect(seg.fg).toEqual([248, 250, 252]);
  });

  it('omits model segment when visibility.model is false', () => {
    const config = makeConfig({ segments: { ...cfg.segments, model: false } });
    const segs = parser.buildSegments({ model: 'claude' }, config);
    expect(segs.find(s => s.icon === '🤖 ')).toBeUndefined();
  });

  it('omits model segment when model is absent', () => {
    const segs = parser.buildSegments({}, cfg);
    expect(segs.find(s => s.icon === '🤖 ')).toBeUndefined();
  });

  it('handles model sent as object with id field', () => {
    const segs = parser.buildSegments({ model: { id: 'claude-sonnet-4-6' } }, cfg);
    expect(segs.find(s => s.icon === '🤖 ')?.value).toBe('claude-sonnet-4-6');
  });

  it('prefers display_name over id in model object (actual Claude Code format)', () => {
    const segs = parser.buildSegments({ model: { id: 'claude-sonnet-4-6', display_name: 'Sonnet 4.6' } }, cfg);
    expect(segs.find(s => s.icon === '🤖 ')?.value).toBe('Sonnet 4.6');
  });

  it('handles model sent as object with name field', () => {
    const segs = parser.buildSegments({ model: { name: 'Claude Sonnet' } }, cfg);
    expect(segs.find(s => s.icon === '🤖 ')?.value).toBe('Claude Sonnet');
  });

  it('omits model segment when model object has no recognized key', () => {
    const segs = parser.buildSegments({ model: {} }, cfg);
    expect(segs.find(s => s.icon === '🤖 ')).toBeUndefined();
  });
});

// ────────────────────────────────────────────────────────
// buildSegments() — Cursor Auto model resolution
// ────────────────────────────────────────────────────────

describe('buildSegments() — Cursor Auto model', () => {
  class StubAutoModelReader extends CursorAutoModelReader {
    constructor(private readonly label: string | null) {
      super('/nonexistent');
    }

    override readResolvedLabel(): string | null {
      return this.label;
    }
  }

  const parserWithLabel = (label: string | null): StatusParser =>
    new StatusParser(new StubAutoModelReader(label));

  it('appends the resolved model to an Auto display name', () => {
    const segs = parserWithLabel('Grok').buildSegments({ model: { display_name: 'Auto' } }, cfg);
    expect(segs.find(s => s.icon === '🤖 ')?.value).toBe('Auto (Grok)');
  });

  it('appends the resolved model when model is a bare string', () => {
    const segs = parserWithLabel('Composer').buildSegments({ model: 'auto' }, cfg);
    expect(segs.find(s => s.icon === '🤖 ')?.value).toBe('auto (Composer)');
  });

  it('treats a default model id as Auto', () => {
    const segs = parserWithLabel('Grok').buildSegments({ model: { id: 'default' } }, cfg);
    expect(segs.find(s => s.icon === '🤖 ')?.value).toBe('default (Grok)');
  });

  it('leaves Auto bare when no model has been resolved yet', () => {
    const segs = parserWithLabel(null).buildSegments({ model: { display_name: 'Auto' } }, cfg);
    expect(segs.find(s => s.icon === '🤖 ')?.value).toBe('Auto');
  });

  it('leaves an explicitly selected model untouched', () => {
    const segs = parserWithLabel('Grok').buildSegments({ model: { display_name: 'Sonnet 4.6' } }, cfg);
    expect(segs.find(s => s.icon === '🤖 ')?.value).toBe('Sonnet 4.6');
  });

  it('keeps the max-mode suffix after the resolved model', () => {
    const segs = parserWithLabel('Grok').buildSegments({ model: { display_name: 'Auto', max_mode: true } }, cfg);
    expect(segs.find(s => s.icon === '🤖 ')?.value).toBe('Auto (Grok) · max');
  });
});

describe('buildSegments() — llm-hub Auto model', () => {
  // Every effort value on the line: the 🧠 chip itself, or a "🧠 x" inside another segment's text.
  const brainValues = (segs: Segment[]): string[] =>
    segs.flatMap((s) => (s.icon.includes('🧠') ? [s.value] : [...s.value.matchAll(/🧠 ([^)·]+)/g)].map((m) => m[1] ?? '')));
  const modelValue = (segs: Segment[]): string | undefined => segs.find((s) => s.icon === '🤖 ')?.value;

  it('shows the list price per 1M tokens right after the picked model name', () => {
    const segs = parser.buildSegments({
      model: { id: 'copilot/auto-intelligence', display_name: 'copilot/auto-intelligence' },
      llm_hub_auto: {
        model: 'copilot/claude-opus-5-5',
        complexity: null,
        tier: 'intelligence',
        mode: 'auto',
        effort: 'max',
        price: { inputPer1M: 4, outputPer1M: 20 },
      },
    }, cfg);
    expect(modelValue(segs)).toBe('Auto (Intelligence) → claude-opus-5-5 · $4/$20 per 1M (🧠 max)');
  });

  it('shows fractional list prices with up to two decimals', () => {
    const segs = parser.buildSegments({
      model: { id: 'copilot/auto-balance', display_name: 'copilot/auto-balance' },
      llm_hub_auto: {
        model: 'copilot/claude-haiku-5-5',
        complexity: null,
        tier: 'balance',
        mode: 'auto',
        price: { inputPer1M: 0.1, outputPer1M: 0.5 },
      },
    }, cfg);
    expect(modelValue(segs)).toBe('Auto (Balance) → claude-haiku-5-5 · $0.1/$0.5 per 1M');
  });

  it('shows free after the picked model name when its list price is zero', () => {
    const segs = parser.buildSegments({
      model: { id: 'copilot/auto-balance', display_name: 'copilot/auto-balance' },
      llm_hub_auto: {
        model: 'llama_swap/qwen',
        complexity: null,
        tier: 'balance',
        mode: 'auto',
        price: { inputPer1M: 0, outputPer1M: 0 },
      },
    }, cfg);
    expect(modelValue(segs)).toBe('Auto (Balance) → qwen · free');
  });

  it('shows the tier, the model it picked, and the hub-applied effort once inside the label', () => {
    const segs = parser.buildSegments({
      model: { id: 'copilot/auto-intelligence', display_name: 'copilot/auto-intelligence' },
      llm_hub_auto: { model: 'copilot/gpt-6.1-sol', complexity: 'medium', tier: 'intelligence', mode: 'auto', effort: 'medium' },
    }, cfg);
    expect(modelValue(segs)).toBe('Auto (Intelligence) → gpt-6.1-sol (🧠 medium)');
    expect(segs.some((s) => s.icon === '🧠 ')).toBe(false);
  });

  it('shows the hub effort, not the harness effort, when they differ', () => {
    const segs = parser.buildSegments({
      model: { id: 'copilot/auto' },
      effort: { level: 'high' },
      llm_hub_auto: { model: 'copilot/gpt-6.1-sol', complexity: null, tier: 'intelligence', mode: 'auto', effort: 'medium' },
    }, cfg);
    expect(modelValue(segs)).toBe('Auto (Intelligence) → gpt-6.1-sol (🧠 medium)');
    expect(brainValues(segs)).toEqual(['medium']);
  });

  it('shows an explicit effort override the hub applied', () => {
    const segs = parser.buildSegments({
      model: { id: 'copilot/auto' },
      effort: { level: 'low' },
      llm_hub_auto: { model: 'copilot/claude-opus-5-5', complexity: null, tier: 'intelligence', mode: 'auto', effort: 'max' },
    }, cfg);
    expect(modelValue(segs)).toBe('Auto (Intelligence) → claude-opus-5-5 (🧠 max)');
    expect(brainValues(segs)).toEqual(['max']);
  });

  it('falls back to "Auto →" when the hub reports no tier', () => {
    const segs = parser.buildSegments({
      model: { id: 'copilot/auto', display_name: 'copilot/auto' },
      llm_hub_auto: { model: 'copilot/claude-sonnet-5-5', complexity: 'medium', tier: null, mode: 'auto', effort: 'low' },
    }, cfg);
    expect(modelValue(segs)).toBe('Auto → claude-sonnet-5-5 (🧠 low)');
  });

  it('omits the effort parentheses when the hub sent no effort, and does not fall back to the harness effort', () => {
    const segs = parser.buildSegments({
      model: { id: 'copilot/auto' },
      effort: { level: 'high' },
      llm_hub_auto: { model: 'copilot/claude-haiku-5-5', complexity: null, tier: 'balance', mode: 'auto' },
    }, cfg);
    expect(modelValue(segs)).toBe('Auto (Balance) → claude-haiku-5-5');
    expect(brainValues(segs)).toEqual([]);
  });

  it('shows no effort at all when the effort segment is hidden', () => {
    const config = makeConfig({ segments: { ...cfg.segments, effort: false } });
    const segs = parser.buildSegments({
      model: { id: 'copilot/auto' },
      llm_hub_auto: { model: 'copilot/claude-haiku-5-5', complexity: null, tier: 'balance', mode: 'auto', effort: 'medium' },
    }, config);
    expect(modelValue(segs)).toBe('Auto (Balance) → claude-haiku-5-5');
    expect(brainValues(segs)).toEqual([]);
  });

  it('shows Smart Auto with its main model and effort', () => {
    const segs = parser.buildSegments({
      model: { id: 'hub/smart-auto-balance' },
      llm_hub_auto: { model: 'copilot/model-a', complexity: null, tier: 'balance', mode: 'smart-auto', effort: 'low', state: 'started', reviewers: [] },
    }, cfg);
    expect(modelValue(segs)).toBe('Smart Auto (Balance) → copilot/model-a (🧠 low)');
  });

  it('names one active reviewer after the main model', () => {
    const segs = parser.buildSegments({
      model: { id: 'hub/smart-auto-balance' },
      llm_hub_auto: {
        model: 'copilot/model-a', complexity: null, tier: 'balance', mode: 'smart-auto', effort: 'low', state: 'started',
        reviewers: [{ model: 'copilot/model-b', effort: 'high' }],
      },
    }, cfg);
    expect(modelValue(segs)).toBe('Smart Auto (Balance) → copilot/model-a (🧠 low) · reviewing: model-b');
    expect(brainValues(segs)).toEqual(['low']);
  });

  it('counts several active reviewers instead of naming them', () => {
    const segs = parser.buildSegments({
      model: { id: 'hub/smart-auto-intelligence' },
      llm_hub_auto: {
        model: 'copilot/model-a', complexity: null, tier: 'intelligence', mode: 'smart-auto', effort: 'medium', state: 'started',
        reviewers: [{ model: 'copilot/model-b' }, { model: 'copilot/model-c' }],
      },
    }, cfg);
    expect(modelValue(segs)).toBe('Smart Auto (Intelligence) → copilot/model-a (🧠 medium) · 2 reviewers');
    expect(brainValues(segs)).toEqual(['medium']);
  });

  it('shows selecting before the first dispatch, with no main model', () => {
    const segs = parser.buildSegments({
      model: { id: 'hub/smart-auto-balance' },
      llm_hub_auto: { model: '', complexity: null, tier: 'balance', mode: 'smart-auto', state: 'selected', reviewers: [] },
    }, cfg);
    expect(modelValue(segs)).toBe('Smart Auto (Balance) · selecting');
  });

  it('shows the retry state next to the attempted model', () => {
    const segs = parser.buildSegments({
      model: { id: 'hub/smart-auto-balance' },
      llm_hub_auto: { model: 'copilot/model-a', complexity: null, tier: 'balance', mode: 'smart-auto', effort: 'low', state: 'rejected', reviewers: [] },
    }, cfg);
    expect(modelValue(segs)).toBe('Smart Auto (Balance) → copilot/model-a (🧠 low) · retrying');
  });

  it('marks a last-known selection stale with its age', () => {
    const segs = parser.buildSegments({
      model: { id: 'hub/smart-auto-balance' },
      llm_hub_auto: { model: 'copilot/model-a', complexity: null, tier: 'balance', mode: 'smart-auto', effort: 'low', stale: true, ageMs: 185_000 },
    }, cfg);
    expect(modelValue(segs)).toBe('Smart Auto (Balance) → copilot/model-a (🧠 low) · stale 3m');
  });

  it('shows no effort for an unobserved Smart Auto instead of the harness setting', () => {
    const segs = parser.buildSegments({ model: { id: 'hub/smart-auto-balance' }, effort: { level: 'high' } }, cfg);
    expect(segs.some((s) => s.icon === '🧠 ')).toBe(false);
    expect(brainValues(segs)).toEqual([]);
  });

  it('keeps exactly one effort value in a Smart Auto label with a reviewer', () => {
    const segs = parser.buildSegments({
      model: { id: 'hub/smart-auto-balance' },
      effort: { level: 'high' },
      llm_hub_auto: {
        model: 'copilot/model-a', complexity: null, tier: 'balance', mode: 'smart-auto', effort: 'low',
        reviewers: [{ model: 'copilot/model-b', effort: 'high' }],
      },
    }, cfg);
    expect(brainValues(segs)).toEqual(['low']);
  });
});

// ────────────────────────────────────────────────────────
// buildSegments() — effort segment
// ────────────────────────────────────────────────────────

describe('buildSegments() — effort segment', () => {
  it('includes effort segment when effort.level is present', () => {
    const segs = parser.buildSegments({ effort: { level: 'high' } }, cfg);
    const seg = segs.find(s => s.icon === '🧠 ');
    expect(seg?.value).toBe('high');
  });

  it('uses configured effort colors', () => {
    const segs = parser.buildSegments({ effort: { level: 'max' } }, cfg);
    const seg = segs.find(s => s.icon === '🧠 ')!;
    expect(seg.bg).toEqual([55, 48, 163]);
    expect(seg.fg).toEqual([248, 250, 252]);
  });

  it('omits effort segment when visibility.effort is false', () => {
    const config = makeConfig({ segments: { ...cfg.segments, effort: false } });
    const segs = parser.buildSegments({ effort: { level: 'high' } }, config);
    expect(segs.find(s => s.icon === '🧠 ')).toBeUndefined();
  });

  it('omits effort segment when effort is absent (model does not support it)', () => {
    const segs = parser.buildSegments({}, cfg);
    expect(segs.find(s => s.icon === '🧠 ')).toBeUndefined();
  });

  it('omits effort segment when effort.level is absent', () => {
    const segs = parser.buildSegments({ effort: {} }, cfg);
    expect(segs.find(s => s.icon === '🧠 ')).toBeUndefined();
  });
});

// ────────────────────────────────────────────────────────
// buildSegments() — workflow-active segment
// ────────────────────────────────────────────────────────

describe('buildSegments() — workflow-active segment', () => {
  function removeWorkflowStateFile(sessionId: string): void {
    try {
      fs.unlinkSync(path.join(os.homedir(), '.claude', 'workflow-active', sessionId));
    } catch {
      // already absent
    }
  }

  it('includes workflow segment when active state is fresh', () => {
    const sessionId = 'test-workflow-segment-active';
    writeWorkflowActiveState(sessionId, true);
    try {
      const segs = parser.buildSegments({ session_id: sessionId }, cfg);
      const seg = segs.find(s => s.icon === '⚙ ');
      expect(seg?.value).toBe('active');
      expect(seg?.label).toBe('workflow');
    } finally {
      removeWorkflowStateFile(sessionId);
    }
  });

  it('uses configured workflow colors', () => {
    const sessionId = 'test-workflow-segment-colors';
    writeWorkflowActiveState(sessionId, true);
    try {
      const segs = parser.buildSegments({ session_id: sessionId }, cfg);
      const seg = segs.find(s => s.icon === '⚙ ')!;
      expect(seg.bg).toEqual([15, 118, 110]);
      expect(seg.fg).toEqual([248, 250, 252]);
    } finally {
      removeWorkflowStateFile(sessionId);
    }
  });

  it('omits workflow segment when state is stale', () => {
    const sessionId = 'test-workflow-segment-stale';
    writeWorkflowActiveState(sessionId, true, Date.now() / 1000 - 1000);
    try {
      const segs = parser.buildSegments({ session_id: sessionId }, cfg);
      expect(segs.find(s => s.icon === '⚙ ')).toBeUndefined();
    } finally {
      removeWorkflowStateFile(sessionId);
    }
  });

  it('omits workflow segment when no state file exists', () => {
    const segs = parser.buildSegments({ session_id: 'test-workflow-segment-no-file' }, cfg);
    expect(segs.find(s => s.icon === '⚙ ')).toBeUndefined();
  });

  it('omits workflow segment when visibility.workflow is false', () => {
    const sessionId = 'test-workflow-segment-visibility-off';
    writeWorkflowActiveState(sessionId, true);
    try {
      const config = makeConfig({ segments: { ...cfg.segments, workflow: false } });
      const segs = parser.buildSegments({ session_id: sessionId }, config);
      expect(segs.find(s => s.icon === '⚙ ')).toBeUndefined();
    } finally {
      removeWorkflowStateFile(sessionId);
    }
  });
});

// ────────────────────────────────────────────────────────
// buildSegments() — context window
// ────────────────────────────────────────────────────────

describe('buildSegments() — context segment colors', () => {
  function ctxSeg(percentage: number) {
    return parser.buildSegments({ context_window: { percentage } }, cfg).find(s => s.label === 'ctx')!;
  }

  it('uses green (ctxHealthy) when ctx < 60%', () => {
    const seg = ctxSeg(45);
    expect(seg.bg).toEqual(cfg.colors.ctxHealthy.bg);
    expect(seg.fg).toEqual(cfg.colors.ctxHealthy.fg);
  });

  it('uses amber (ctxWarning) when ctx is 61–80%', () => {
    const seg = ctxSeg(70);
    expect(seg.bg).toEqual(cfg.colors.ctxWarning.bg);
  });

  it('uses red (ctxCritical) when ctx > 80%', () => {
    const seg = ctxSeg(85);
    expect(seg.bg).toEqual(cfg.colors.ctxCritical.bg);
  });

  it('boundary 61% is warning', () => {
    expect(ctxSeg(61).bg).toEqual(cfg.colors.ctxWarning.bg);
  });

  it('boundary 81% is critical', () => {
    expect(ctxSeg(81).bg).toEqual(cfg.colors.ctxCritical.bg);
  });

  it('computes percentage from tokens + size', () => {
    const segs = parser.buildSegments({ context_window: { tokens: 50, size: 100 } }, cfg);
    expect(segs.find(s => s.label === 'ctx')?.value).toBe('50% · 50/100');
  });

  it('uses used_percentage from actual Claude Code context_window format', () => {
    const segs = parser.buildSegments({ context_window: { used_percentage: 60, total_input_tokens: 120000, context_window_size: 200000 } }, cfg);
    expect(segs.find(s => s.label === 'ctx')?.value).toBe('60% · 120k/200k');
  });

  it('used_percentage takes priority over percentage', () => {
    const segs = parser.buildSegments({ context_window: { used_percentage: 60, percentage: 30 } }, cfg);
    expect(segs.find(s => s.label === 'ctx')?.value).toBe('60%');
  });

  it('rounds percentage to integer', () => {
    const segs = parser.buildSegments({ context_window: { percentage: 74.7 } }, cfg);
    expect(segs.find(s => s.label === 'ctx')?.value).toBe('75%');
  });

  it('omits context segment when visibility.context is false', () => {
    const config = makeConfig({ segments: { ...cfg.segments, context: false } });
    const segs = parser.buildSegments({ context_window: { percentage: 50 } }, config);
    expect(segs.find(s => s.label === 'ctx')).toBeUndefined();
  });
});

describe('buildSegments() — context absolute size', () => {
  function ctxValue(context_window: Record<string, number>): string | undefined {
    return parser.buildSegments({ context_window }, cfg).find(s => s.label === 'ctx')?.value;
  }

  it('appends used/total tokens scaled to a shared unit', () => {
    expect(ctxValue({ total_input_tokens: 420_000, context_window_size: 1_000_000 })).toBe('42% · 0.42M/1M');
  });

  it('uses the k unit when the window is under 1M tokens', () => {
    expect(ctxValue({ used_percentage: 75, token_count: 150_000, size: 200_000 })).toBe('75% · 150k/200k');
  });

  it('shows the percentage alone when no token count is available', () => {
    expect(ctxValue({ percentage: 42 })).toBe('42%');
  });

  it('shows a bare compact token count when the window size is unknown', () => {
    expect(ctxValue({ percentage: 42, tokens: 420_000 })).toBe('42% · 420.0k');
  });

  it('ignores a non-positive window size and falls back to the bare count', () => {
    expect(ctxValue({ percentage: 42, tokens: 420_000, size: 0 })).toBe('42% · 420.0k');
  });

  it('prefers context_window_size over size', () => {
    expect(ctxValue({ percentage: 30, tokens: 300_000, context_window_size: 1_000_000, size: 200_000 })).toBe('30% · 0.3M/1M');
  });

  it('prefers total_input_tokens over tokens', () => {
    expect(ctxValue({ percentage: 40, total_input_tokens: 80_000, tokens: 50_000, size: 200_000 })).toBe('40% · 80k/200k');
  });

  it('resolves the token count through the total_input_tokens/tokens/token_count/input chain', () => {
    expect(ctxValue({ percentage: 10, input: 100_000, size: 1_000_000 })).toBe('10% · 0.1M/1M');
  });
});

// ────────────────────────────────────────────────────────
// buildMiniBar()
// ────────────────────────────────────────────────────────

describe('buildMiniBar()', () => {
  it('returns 5 chars wide', () => {
    expect(parser.buildMiniBar(0).length).toBe(5);
    expect(parser.buildMiniBar(50).length).toBe(5);
    expect(parser.buildMiniBar(100).length).toBe(5);
  });

  it('0% returns 5 spaces', () => {
    expect(parser.buildMiniBar(0)).toBe('     ');
  });

  it('100% returns 5 full blocks', () => {
    expect(parser.buildMiniBar(100)).toBe('█████');
  });

  it('50% returns roughly 2–3 filled chars', () => {
    const bar = parser.buildMiniBar(50);
    const filled = (bar.match(/[▏▎▍▌▋▊▉█]/g) ?? []).length;
    expect(filled).toBeGreaterThanOrEqual(2);
    expect(filled).toBeLessThanOrEqual(3);
  });

  it('clamps negative input to 0 (all spaces)', () => {
    expect(parser.buildMiniBar(-10)).toBe('     ');
  });

  it('clamps over-100 to 5 full blocks', () => {
    expect(parser.buildMiniBar(110)).toBe('█████');
  });

  it('uses fractional block chars for partial fill', () => {
    const bar = parser.buildMiniBar(10);
    const fractional = '▏▎▍▌▋▊▉';
    const hasFractional = [...bar].some(c => fractional.includes(c));
    expect(hasFractional).toBe(true);
  });

  it('20% fills exactly 1 full block', () => {
    const bar = parser.buildMiniBar(20);
    expect(bar[0]).toBe('█');
    expect(bar[1]).not.toBe('█');
  });

  it('40% fills exactly 2 full blocks', () => {
    const bar = parser.buildMiniBar(40);
    expect(bar[0]).toBe('█');
    expect(bar[1]).toBe('█');
    expect(bar[2]).not.toBe('█');
  });
});

// ────────────────────────────────────────────────────────
// buildSegments() — rate limits
// ────────────────────────────────────────────────────────

describe('buildSegments() — rate limit segments', () => {
  it('uses cyan (rateHealthy) when remaining ≥ 50%', () => {
    const segs = parser.buildSegments({ rate_limits: { session: { remaining: 70, limit: 100 } } }, cfg);
    expect(segs.find(s => s.label === 'session')?.bg).toEqual(cfg.colors.rateHealthy.bg);
  });

  it('uses amber (rateWarning) when remaining 20–49%', () => {
    const segs = parser.buildSegments({ rate_limits: { session: { remaining: 30, limit: 100 } } }, cfg);
    expect(segs.find(s => s.label === 'session')?.bg).toEqual(cfg.colors.rateWarning.bg);
  });

  it('uses red (rateCritical) when remaining < 20%', () => {
    const segs = parser.buildSegments({ rate_limits: { session: { remaining: 10, limit: 100 } } }, cfg);
    expect(segs.find(s => s.label === 'session')?.bg).toEqual(cfg.colors.rateCritical.bg);
  });

  it('session icon is ⏱', () => {
    const segs = parser.buildSegments({ rate_limits: { session: { remaining: 80, limit: 100 } } }, cfg);
    expect(segs.find(s => s.label === 'session')?.icon).toBe('⏱ ');
  });

  it('week icon is 📅', () => {
    const segs = parser.buildSegments({ rate_limits: { week: { remaining: 80, limit: 100 } } }, cfg);
    expect(segs.find(s => s.label === 'weekly')?.icon).toBe('📅 ');
  });

  it('unknown key icon defaults to ⚡', () => {
    const segs = parser.buildSegments({ rate_limits: { custom: { remaining: 80, limit: 100 } } }, cfg);
    expect(segs.find(s => s.label === 'custom')?.icon).toBe('⚡ ');
  });

  it('calculates remaining from used + limit', () => {
    const segs = parser.buildSegments({ rate_limits: { session: { used: 25, limit: 100 } } }, cfg);
    expect(segs.find(s => s.label === 'session')?.value).toBe('25% used');
  });

  it('calculates remaining from percentage field (inverted)', () => {
    const segs = parser.buildSegments({ rate_limits: { session: { percentage: 40 } } }, cfg);
    expect(segs.find(s => s.label === 'session')?.value).toBe('40% used');
  });

  it('skips segment when limit is zero', () => {
    const segs = parser.buildSegments({ rate_limits: { session: { used: 50, limit: 0 } } }, cfg);
    expect(segs.find(s => s.label === 'session')).toBeUndefined();
  });

  it('emits known keys before unknown keys', () => {
    const segs = parser.buildSegments({
      rate_limits: { custom: { remaining: 80, limit: 100 }, session: { remaining: 50, limit: 100 }, week: { remaining: 60, limit: 100 } },
    }, cfg);
    const labels = segs.filter(s => ['session', 'weekly', 'custom'].includes(s.label)).map(s => s.label);
    expect(labels.indexOf('session')).toBeLessThan(labels.indexOf('custom'));
    expect(labels.indexOf('weekly')).toBeLessThan(labels.indexOf('custom'));
  });

  it('omits rate limit segments when visibility.rateLimits is false', () => {
    const config = makeConfig({ segments: { ...cfg.segments, rateLimits: false } });
    const segs = parser.buildSegments({ rate_limits: { session: { remaining: 80, limit: 100 } } }, config);
    expect(segs.find(s => s.label === 'session')).toBeUndefined();
  });

  it('handles actual Claude Code used_percentage field in rate limits', () => {
    const segs = parser.buildSegments({ rate_limits: { five_hour: { used_percentage: 13 } } }, cfg);
    const seg = segs.find(s => s.label === 'daily');
    expect(seg?.value).toBe('13% used');
    expect(seg?.icon).toBe('⏱ ');
  });

  it('seven_day rate limit uses 📅 icon', () => {
    const segs = parser.buildSegments({ rate_limits: { seven_day: { used_percentage: 2 } } }, cfg);
    const seg = segs.find(s => s.label === 'weekly');
    expect(seg?.icon).toBe('📅 ');
    expect(seg?.value).toBe('2% used');
  });

  it('appends reset time when resets_at is set (hours+mins)', () => {
    const nowSecs = 1_000_000;
    const resets_at = nowSecs + 2 * 3600 + 15 * 60; // 2h15m from now
    // use resets_at field — formatResetTime uses Date.now() internally, so we
    // verify the pattern rather than exact value since test time varies
    const segs = parser.buildSegments({ rate_limits: { five_hour: { used_percentage: 13, resets_at } } }, cfg);
    const val = segs.find(s => s.label === 'daily')?.value ?? '';
    expect(val).toMatch(/^13% used ~/);
  });

  it('shows "soon" when resets_at is in the past or immediate', () => {
    const resets_at = Math.floor(Date.now() / 1000) - 10;
    const segs = parser.buildSegments({ rate_limits: { five_hour: { used_percentage: 13, resets_at } } }, cfg);
    expect(segs.find(s => s.label === 'daily')?.value).toBe('13% used ~soon');
  });

  it('omits reset time when resets_at is absent', () => {
    const segs = parser.buildSegments({ rate_limits: { five_hour: { used_percentage: 13 } } }, cfg);
    expect(segs.find(s => s.label === 'daily')?.value).toBe('13% used');
  });

  it('renders spend_limit as $used/$limit · pct · reset date', () => {
    const resets_at = Math.floor(Date.now() / 1000) + 21 * 86400 + 3600;
    const segs = parser.buildSegments({
      rate_limits: { spend_limit: { used_percentage: 0.44, resets_at, used_usd: 19.93, limit_usd: 4500, period: 'monthly' } },
    }, cfg);
    const seg = segs.find(s => s.label === 'monthly');
    expect(seg?.value).toMatch(/^\$19\.93\/\$4,500\.00 · 0% · resets in 21 days \(\d+ work days\)$/);
    expect(seg?.icon).toBe('💳 ');
    expect(seg?.bg).toEqual(cfg.colors.rateHealthy.bg);
  });

  it('spend_limit reports work days left from the configured work week', () => {
    const resets_at = Math.floor(Date.now() / 1000) + 21 * 86400 + 3600;
    const none = makeConfig({ workDays: [] });
    const everyDay = makeConfig({ workDays: [0, 1, 2, 3, 4, 5, 6] });
    const noneSeg = parser.buildSegments({ rate_limits: { spend_limit: { used_percentage: 1, resets_at } } }, none).find(s => s.label === 'spend');
    const everySeg = parser.buildSegments({ rate_limits: { spend_limit: { used_percentage: 1, resets_at } } }, everyDay).find(s => s.label === 'spend');

    expect(noneSeg?.value).toMatch(/ · resets in 21 days \(0 work days\)$/);
    expect(Number(everySeg?.value.match(/\((\d+) work days\)$/)?.[1])).toBeGreaterThanOrEqual(21);
  });

  it('spend_limit without usd or period shows percent under "spend" and relative reset', () => {
    const resets_at = Math.floor(Date.now() / 1000) + 2 * 3600 + 120;
    const segs = parser.buildSegments({ rate_limits: { spend_limit: { used_percentage: 85, resets_at } } }, cfg);
    const seg = segs.find(s => s.label === 'spend');
    expect(seg?.value).toMatch(/^85% · resets in 2h\d+m$/);
    expect(seg?.bg).toEqual(cfg.colors.rateCritical.bg);
  });

  it('spend_limit reset one day out says "in 1 day" with its work days', () => {
    const resets_at = Math.floor(Date.now() / 1000) + 86400 + 3600;
    const segs = parser.buildSegments({ rate_limits: { spend_limit: { used_percentage: 5, resets_at } } }, cfg);
    expect(segs.find(s => s.label === 'spend')?.value).toMatch(/^5% · resets in 1 day \(\d+ work days?\)$/);
  });

  it('keeps the session cost segment next to spend_limit', () => {
    const segs = parser.buildSegments({
      cost: { total_cost_usd: 1.234 },
      rate_limits: { spend_limit: { used_percentage: 10, used_usd: 450, limit_usd: 4500 } },
    }, cfg);
    expect(segs.find(s => s.label === 'cost')?.value).toBe('$1.23 session');
    expect(segs.find(s => s.label === 'spend')?.value).toBe('$450.00/$4,500.00 · 10%');
  });

  it('still hides session cost behind subscription windows', () => {
    const segs = parser.buildSegments({
      cost: { total_cost_usd: 1.234 },
      rate_limits: { five_hour: { used_percentage: 13 } },
    }, cfg);
    expect(segs.find(s => s.label === 'cost')).toBeUndefined();
  });
});

describe('buildSegments() — Copilot shared state parity', () => {
  it('builds opencode background work in the shared parser', () => {
    const jobs = { read: () => ({ bgCount: 1, bgOldest: { text: 'sleep 600', startedMs: Date.now() }, subCount: 1, subFirst: { text: 'worker', startedMs: Date.now() } }) } as OpencodeJobReader;
    const p = new StatusParser(undefined, undefined, undefined, undefined, jobs);

    const segments = p.buildSegments({ harness: 'opencode', session_id: 'ses-opencode' }, cfg);

    expect(segments.some((segment) => segment.value.includes('bg 1'))).toBe(true);
    expect(segments.some((segment) => segment.value.includes('agents: 1'))).toBe(true);
  });

  it('builds every optional concept once for opencode and stdin payloads', () => {
    const orch = { read: () => ({ running: 2, handled: 3, total: 4, loops: 1, monitors: 1, runTitle: 'parity run' }) } as OrchStateReader;
    const jobs = { read: () => ({ bgCount: 1, bgOldest: { text: 'bun test', startedMs: Date.now() - 5_000 }, subCount: 2, subFirst: { text: 'reviewer', startedMs: Date.now() - 2_000 } }) } as OpencodeJobReader;
    const schedules = { read: () => ({
      automations: { count: 2, nextDueMs: Date.now() + 60_000, failed: 1 },
      goals: { completed: 1, total: 3, current: 'render proof' },
      goal: { status: 'active', objective: 'ship parity', rounds: 2, maxRounds: 50 },
    }) } as OpencodeScheduleReader;
    const p = new StatusParser(undefined, undefined, undefined, orch, jobs, schedules);
    const common: StatusJSON = {
      session_id: 'ses-contract', version: '2.4.1', model: 'contract-model',
      copilot_quota: { updatedAt: Date.now(), quotas: [{ kind: 'included', used: 10, limit: 100, remaining: 90 }] },
    };
    const payloads: StatusJSON[] = [
      { ...common, harness: 'opencode' },
      { ...common, username: 'octocat' },
    ];

    for (const payload of payloads) {
      const segments = p.buildSegments(payload, cfg);
      const rendered = segments.map((segment) => `${segment.icon}${segment.value}`);
      const concepts = rendered.map((value) => value.match(/^(⟳ (?:bg|agents:)|🎯 |📅 |⏰ |⚙ |🤖 |💳 |.*loop.*|.*monitor.*|orch:|v\d+)/)?.[0] ?? value);
      expect(new Set(rendered).size).toBe(rendered.length);
      expect(new Set(concepts).size).toBe(concepts.length);
      expect(rendered.some((value) => value.includes('orch: 2 running'))).toBe(true);
      expect(rendered.some((value) => value.includes('bg 1'))).toBe(true);
      expect(rendered.some((value) => value.includes('agents: 2'))).toBe(true);
      expect(rendered.some((value) => value.includes('2 scheduled'))).toBe(true);
    }
  });
});

// ────────────────────────────────────────────────────────
// buildSegments() — auth
// ────────────────────────────────────────────────────────

describe('buildSegments() — auth segment', () => {
  const authCfg = makeConfig({ segments: { ...cfg.segments, auth: true } });
  const noAuthCfg = makeConfig({ segments: { ...cfg.segments, auth: false } });

  it('shows subscription icon and "Sub" when no env vars or api field', () => {
    delete process.env['ANTHROPIC_API_KEY'];
    delete process.env['ANTHROPIC_BASE_URL'];
    const segs = parser.buildSegments({}, authCfg);
    const seg = segs.find(s => s.label === 'auth');
    expect(seg?.icon).toBe('✨ ');
    expect(seg?.value).toBe('Sub');
  });

  it('shows plan name when status.api.plan is set', () => {
    delete process.env['ANTHROPIC_API_KEY'];
    delete process.env['ANTHROPIC_BASE_URL'];
    const segs = parser.buildSegments({ api: { plan: 'pro' } }, authCfg);
    const seg = segs.find(s => s.label === 'auth');
    expect(seg?.value).toBe('Pro');
  });

  it('shows API key prefix when ANTHROPIC_API_KEY env var is set', () => {
    process.env['ANTHROPIC_API_KEY'] = 'sk-ant-api-123456789';
    delete process.env['ANTHROPIC_BASE_URL'];
    const segs = parser.buildSegments({}, authCfg);
    const seg = segs.find(s => s.label === 'auth');
    expect(seg?.icon).toBe('🔑 ');
    expect(seg?.value).toContain('API Key:');
    delete process.env['ANTHROPIC_API_KEY'];
  });

  it('shows hostname when ANTHROPIC_BASE_URL env var is set', () => {
    delete process.env['ANTHROPIC_API_KEY'];
    process.env['ANTHROPIC_BASE_URL'] = 'https://my-proxy.example.com/v1';
    const segs = parser.buildSegments({}, authCfg);
    const seg = segs.find(s => s.label === 'auth');
    expect(seg?.icon).toBe('🌐 ');
    expect(seg?.value).toBe('my-proxy.example.com');
    delete process.env['ANTHROPIC_BASE_URL'];
  });

  it('shows bedrock/vertex type from status.api.type', () => {
    delete process.env['ANTHROPIC_API_KEY'];
    delete process.env['ANTHROPIC_BASE_URL'];
    const segs = parser.buildSegments({ api: { type: 'bedrock', base_url: 'https://bedrock.aws.com' } }, authCfg);
    const seg = segs.find(s => s.label === 'auth');
    expect(seg?.icon).toBe('🌐 ');
    expect(seg?.value).toBe('bedrock.aws.com');
  });

  it('uses ANTHROPIC_SERVER_NAME instead of hostname when ANTHROPIC_BASE_URL is set', () => {
    delete process.env['ANTHROPIC_API_KEY'];
    process.env['ANTHROPIC_BASE_URL'] = 'https://my-proxy.example.com/v1';
    process.env['ANTHROPIC_SERVER_NAME'] = 'My Proxy';
    const segs = parser.buildSegments({}, authCfg);
    const seg = segs.find(s => s.label === 'auth');
    expect(seg?.icon).toBe('🌐 ');
    expect(seg?.value).toBe('My Proxy');
    delete process.env['ANTHROPIC_BASE_URL'];
    delete process.env['ANTHROPIC_SERVER_NAME'];
  });

  it('uses ANTHROPIC_SERVER_NAME instead of hostname for bedrock/vertex', () => {
    delete process.env['ANTHROPIC_API_KEY'];
    delete process.env['ANTHROPIC_BASE_URL'];
    process.env['ANTHROPIC_SERVER_NAME'] = 'AWS Bedrock';
    const segs = parser.buildSegments({ api: { type: 'bedrock', base_url: 'https://bedrock.aws.com' } }, authCfg);
    const seg = segs.find(s => s.label === 'auth');
    expect(seg?.icon).toBe('🌐 ');
    expect(seg?.value).toBe('AWS Bedrock');
    delete process.env['ANTHROPIC_SERVER_NAME'];
  });

  it('omits auth segment when visibility.auth is false', () => {
    const segs = parser.buildSegments({}, noAuthCfg);
    expect(segs.find(s => s.label === 'auth')).toBeUndefined();
  });
});

// ────────────────────────────────────────────────────────
// Segment ordering
// ────────────────────────────────────────────────────────

describe('buildSegments() — ordering', () => {
  it('emits segments in order: folder, git, model, version, ctx, auth, rate limits', () => {
    const slugEnvKeys = [
      'CURSOR_CONVERSATION_ID',
      'CLAUDE_CODE_SESSION_ID',
      'CODEX_THREAD_ID',
      'GROK_SESSION_ID',
      'GEMINI_SESSION_ID',
      'DSH_SESSION_ID',
      'DEEPSEEK_SESSION_ID',
    ] as const;
    const saved: Record<string, string | undefined> = {};
    for (const key of slugEnvKeys) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    try {
      const p = new FakeParser('main');
      const segs = p.buildSegments({
        cwd: '/home/user/proj',
        model: 'claude',
        context_window: { percentage: 40, tokens: 40000 },
        rate_limits: { session: { remaining: 50, limit: 100 } },
      }, cfg);
      const icons = segs.map(s => s.icon);
      expect(icons[0]).toBe('📁 ');
      expect(icons[1]).toBe('⎇ ');
      expect(icons[2]).toBe('🤖 ');
      expect(icons[3]).toBe('');
      expect(icons[4]).toBe('⏳ ');
      expect(icons[5]).toBe('✨ ');
      expect(icons[6]).toBe('⏱ ');
    } finally {
      for (const key of slugEnvKeys) {
        const prev = saved[key];
        if (prev === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = prev;
        }
      }
    }
  });
});

// ────────────────────────────────────────────────────────
// buildSegments() — Cursor payload
// ────────────────────────────────────────────────────────

describe('buildSegments() — Cursor payload', () => {
  const slugDir = path.join(os.homedir(), '.claude', 'session-slugs');
  const SLUG_ENV_KEYS = [
    'CURSOR_CONVERSATION_ID',
    'CLAUDE_CODE_SESSION_ID',
    'CODEX_THREAD_ID',
    'GROK_SESSION_ID',
    'GEMINI_SESSION_ID',
    'DSH_SESSION_ID',
    'DEEPSEEK_SESSION_ID',
  ] as const;
  const ANTHROPIC_ENV_KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_SERVER_NAME'] as const;

  function withClearedEnv(keys: readonly string[], run: () => void): void {
    const saved: Record<string, string | undefined> = {};
    for (const key of keys) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    try {
      run();
    } finally {
      for (const key of keys) {
        const prev = saved[key];
        if (prev === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = prev;
        }
      }
    }
  }

  function writeSlugFile(sessionId: string, slug: string): void {
    fs.mkdirSync(slugDir, { recursive: true });
    fs.writeFileSync(path.join(slugDir, sessionId), slug + '\n', 'utf-8');
  }

  function removeSlugFile(sessionId: string): void {
    try {
      fs.unlinkSync(path.join(slugDir, sessionId));
    } catch {
      // already absent
    }
  }

  it('parses a full Cursor skill-schema payload: folder, model, ctx; no auth or rate limits', () => {
    withClearedEnv([...ANTHROPIC_ENV_KEYS, ...SLUG_ENV_KEYS], () => {
      const status: StatusJSON = {
        session_id: 'test-cursor-full-payload-session',
        session_name: 'my session',
        transcript_path: '/path/to/transcript.jsonl',
        render_width_chars: 120,
        cwd: '/Users/me/project',
        autorun: false,
        model: { id: 'claude-4-opus', display_name: 'Claude 4 Opus' },
        workspace: {
          current_dir: '/Users/me/project',
          project_dir: '/Users/me/project/.cursor/transcripts',
          added_dirs: [],
        },
        version: '1.2.3',
        output_style: { name: 'default' },
        context_window: { used_percentage: 34.5 },
      };
      const segs = parser.buildSegments(status, cfg);
      expect(segs.find(s => s.icon === '📁 ')?.value).toBe('project');
      expect(segs.find(s => s.icon === '🤖 ')?.value).toBe('Claude 4 Opus');
      expect(segs.find(s => s.label === 'ctx')?.value).toBe('35%');
      expect(segs.find(s => s.label === 'auth')).toBeUndefined();
      expect(segs.find(s => s.label === 'session')).toBeUndefined();
      expect(segs.find(s => s.icon === '⏱ ')).toBeUndefined();
      expect(segs.find(s => s.label === 'autorun')).toBeUndefined();
    });
  });

  it('appends param_summary and max_mode to the model value', () => {
    const segs = parser.buildSegments({
      model: { display_name: 'Sonnet 4.6', param_summary: '(Thinking)', max_mode: true },
    }, cfg);
    expect(segs.find(s => s.icon === '🤖 ')?.value).toBe('Sonnet 4.6 (Thinking) · max');
  });

  it('uses remaining_percentage when used_percentage is null', () => {
    const status: StatusJSON = {
      context_window: { used_percentage: null, remaining_percentage: 25 },
    };
    const segs = parser.buildSegments(status, cfg);
    expect(segs.find(s => s.label === 'ctx')?.value).toBe('75%');
  });

  it('clamps remaining_percentage-derived used percent to 0–100', () => {
    const over: StatusJSON = {
      context_window: { used_percentage: null, remaining_percentage: 150 },
    };
    const under: StatusJSON = {
      context_window: { used_percentage: null, remaining_percentage: -10 },
    };
    expect(parser.buildSegments(over, cfg).find(s => s.label === 'ctx')?.value).toBe('0%');
    expect(parser.buildSegments(under, cfg).find(s => s.label === 'ctx')?.value).toBe('100%');
  });

  it('omits ctx when both percentages are null and there is no token/size fallback', () => {
    const status: StatusJSON = {
      context_window: {
        used_percentage: null,
        remaining_percentage: null,
        total_output_tokens: 5000,
      },
    };
    const segs = parser.buildSegments(status, cfg);
    expect(segs.find(s => s.label === 'ctx')).toBeUndefined();
  });

  it('includes vim.mode as sent', () => {
    const segs = parser.buildSegments({ vim: { mode: 'NORMAL' } }, cfg);
    const seg = segs.find(s => s.icon === '⌨ ');
    expect(seg?.value).toBe('NORMAL');
    expect(seg?.label).toBe('');
    expect(seg?.bg).toEqual([29, 78, 216]);
    expect(seg?.fg).toEqual([248, 250, 252]);
  });

  it('includes worktree.name when it differs from the folder basename', () => {
    const segs = parser.buildSegments({
      cwd: '/Users/me/project',
      worktree: { name: 'my-feature', path: '/Users/me/.cursor/worktrees/repo/my-feature' },
    }, cfg);
    const seg = segs.find(s => s.icon === '🌿 ');
    expect(seg?.value).toBe('my-feature');
    expect(seg?.label).toBe('');
    expect(seg?.bg).toEqual([194, 65, 12]);
  });

  it('skips worktree when name equals the folder basename', () => {
    const segs = parser.buildSegments({
      cwd: '/Users/me/project',
      worktree: { name: 'project' },
    }, cfg);
    expect(segs.find(s => s.icon === '🌿 ')).toBeUndefined();
  });

  it('includes autorun when true and omits it when false', () => {
    const on = parser.buildSegments({ autorun: true }, cfg).find(s => s.label === 'autorun');
    expect(on?.icon).toBe('▶ ');
    expect(on?.value).toBe('on');
    expect(on?.bg).toEqual([190, 24, 93]);
    expect(parser.buildSegments({ autorun: false }, cfg).find(s => s.label === 'autorun')).toBeUndefined();
    expect(parser.buildSegments({}, cfg).find(s => s.label === 'autorun')).toBeUndefined();
  });

  it('emits Cursor-only segments in order: folder, worktree, slug, model, vim, autorun', () => {
    withClearedEnv(SLUG_ENV_KEYS, () => {
      const segs = parser.buildSegments({
        cwd: '/repo/proj',
        session_name: 'cursor-slug',
        worktree: { name: 'feature-x' },
        model: 'claude',
        vim: { mode: 'INSERT' },
        autorun: true,
      }, cfg);
      const icons = segs.map(s => s.icon);
      expect(icons.indexOf('📁 ')).toBeLessThan(icons.indexOf('🌿 '));
      expect(icons.indexOf('🌿 ')).toBeLessThan(icons.indexOf('🏷 '));
      expect(icons.indexOf('🏷 ')).toBeLessThan(icons.indexOf('🤖 '));
      expect(icons.indexOf('🤖 ')).toBeLessThan(icons.indexOf('⌨ '));
      expect(icons.indexOf('⌨ ')).toBeLessThan(icons.indexOf('▶ '));
      expect(segs.find(s => s.icon === '🏷 ')?.value).toBe('cursor-slug');
      expect(segs.find(s => s.icon === '⌨ ')?.value).toBe('INSERT');
    });
  });

  it('prefers a published session slug file over session_name', () => {
    const sessionId = 'test-cursor-slug-file-wins';
    writeSlugFile(sessionId, 'published-slug');
    withClearedEnv(SLUG_ENV_KEYS, () => {
      try {
        const segs = parser.buildSegments({
          session_id: sessionId,
          session_name: 'fallback-name',
        }, cfg);
        expect(segs.find(s => s.icon === '🏷 ')?.value).toBe('published-slug');
      } finally {
        removeSlugFile(sessionId);
      }
    });
  });

  it('falls back to session_name when no slug file exists', () => {
    const sessionId = 'test-cursor-session-name-fallback';
    removeSlugFile(sessionId);
    withClearedEnv(SLUG_ENV_KEYS, () => {
      const segs = parser.buildSegments({
        session_id: sessionId,
        session_name: 'my session',
      }, cfg);
      expect(segs.find(s => s.icon === '🏷 ')?.value).toBe('my session');
    });
  });

  it('omits default Sub auth on Cursor-shaped payloads', () => {
    withClearedEnv(ANTHROPIC_ENV_KEYS, () => {
      const authCfg = makeConfig({ segments: { ...cfg.segments, auth: true } });
      expect(parser.buildSegments({ autorun: false }, authCfg).find(s => s.label === 'auth')).toBeUndefined();
      expect(parser.buildSegments({ render_width_chars: 80 }, authCfg).find(s => s.label === 'auth')).toBeUndefined();
    });
  });

  it('still shows Sub for Claude {} and object-model payloads without Cursor fields', () => {
    withClearedEnv(ANTHROPIC_ENV_KEYS, () => {
      const authCfg = makeConfig({ segments: { ...cfg.segments, auth: true } });
      expect(parser.buildSegments({}, authCfg).find(s => s.label === 'auth')?.value).toBe('Sub');
      expect(parser.buildSegments(
        { model: { display_name: 'Sonnet' } },
        authCfg,
      ).find(s => s.label === 'auth')?.value).toBe('Sub');
    });
  });

  it('still shows env-based API key auth on a Cursor-shaped payload', () => {
    withClearedEnv(ANTHROPIC_ENV_KEYS, () => {
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-api-123456789';
      const authCfg = makeConfig({ segments: { ...cfg.segments, auth: true } });
      const seg = parser.buildSegments({ autorun: false }, authCfg).find(s => s.label === 'auth');
      expect(seg?.icon).toBe('🔑 ');
      expect(seg?.value).toContain('API Key:');
    });
  });

  it('hides vim, worktree, and autorun when their visibility flags are false', () => {
    const config = makeConfig({
      segments: { ...cfg.segments, vim: false, worktree: false, autorun: false },
    });
    const segs = parser.buildSegments({
      cwd: '/repo/proj',
      worktree: { name: 'feature-x' },
      vim: { mode: 'INSERT' },
      autorun: true,
    }, config);
    expect(segs.find(s => s.icon === '⌨ ')).toBeUndefined();
    expect(segs.find(s => s.icon === '🌿 ')).toBeUndefined();
    expect(segs.find(s => s.label === 'autorun')).toBeUndefined();
  });

  it('shows on-demand label as used/limit dollars from usage-summary', () => {
    const segs = parser.buildSegments({
      autorun: false,
      credits: {
        remaining: 182.7,
        limit: 200,
        used: 17.3,
        unit: 'usd',
        pool: 'on_demand',
      },
    }, cfg);
    expect(segs.find(s => s.label === 'on-demand')?.value).toBe('$17.30/$200.00');
  });

  it('shows remaining Cursor credits and daily/weekly windows', () => {
    const segs = parser.buildSegments({
      autorun: false,
      credits: { remaining: 12.3, used_percentage: 20, unit: 'usd' },
      rate_limits: { day: { used_percentage: 15 }, week: { used_percentage: 40 } },
    }, cfg);
    expect(segs.find(s => s.label === 'credits')?.value).toBe('$12.30 left');
    expect(segs.find(s => s.label === 'daily')?.value).toBe('15% used');
    expect(segs.find(s => s.label === 'weekly')?.value).toBe('40% used');
  });

  it('shows Cursor request quota used/limit when over the pool', () => {
    const segs = parser.buildSegments({
      autorun: false,
      credits: { used: 1016, limit: 1000, remaining: 0, used_percentage: 102, unit: 'requests' },
    }, cfg);
    expect(segs.find(s => s.label === 'credits')?.value).toBe('1016/1000');
  });

  it('shows Cursor request quota as used/limit when under the pool', () => {
    const segs = parser.buildSegments({
      autorun: false,
      credits: { used: 200, limit: 1000, remaining: 800, unit: 'requests' },
    }, cfg);
    expect(segs.find(s => s.label === 'credits')?.value).toBe('200/1000');
  });

  it('omits credits when rateLimits visibility is false', () => {
    const config = makeConfig({ segments: { ...cfg.segments, rateLimits: false } });
    const segs = parser.buildSegments({
      autorun: false,
      credits: { remaining: 12.3, unit: 'usd' },
    }, config);
    expect(segs.find(s => s.label === 'credits')).toBeUndefined();
  });

  it('still renders a string model and context_window.percentage', () => {
    const segs = parser.buildSegments({
      model: 'claude-sonnet',
      context_window: { percentage: 42 },
    }, cfg);
    expect(segs.find(s => s.icon === '🤖 ')?.value).toBe('claude-sonnet');
    expect(segs.find(s => s.label === 'ctx')?.value).toBe('42%');
  });
});

describe('buildSegments() — Copilot CLI payload', () => {
  function makeCopilotStatus(overrides?: Partial<StatusJSON>): StatusJSON {
    return {
      cwd: '/Users/me/project',
      session_id: 'copilot-session-1',
      model: { id: 'claude-sonnet-5', display_name: 'Claude Sonnet 5' },
      workspace: { current_dir: '/Users/me/project' },
      username: 'octocat',
      allow_all_enabled: false,
      version: '1.0.89',
      cost: { total_api_duration_ms: 1000, total_lines_added: 1, total_lines_removed: 0, total_duration_ms: 1500, total_premium_requests: 3 },
      context_window: {
        total_input_tokens: 50000,
        total_output_tokens: 2000,
        context_window_size: 200000,
        used_percentage: 25,
        current_context_tokens: 42000,
        displayed_context_limit: 128000,
        current_context_used_percentage: 32.8,
      },
      ...overrides,
    };
  }

  it('parses folder, model, and current-context percentage with live tokens derived from the limit', () => {
    const segs = parser.buildSegments(makeCopilotStatus(), cfg);
    expect(segs.find(s => s.icon === '📁 ')?.value).toBe('project');
    expect(segs.find(s => s.icon === '🤖 ')?.value).toBe('Claude Sonnet 5 (128k)');
    expect(segs.find(s => s.label === 'ctx')?.value).toBe('33% · 41.98k/128k');
  });

  it('appends the selected 1M context size to the Copilot model name', () => {
    const segs = parser.buildSegments(makeCopilotStatus({
      model: { id: 'claude-opus-5.5', display_name: 'Claude Opus 5.5' },
      context_window: { current_context_used_percentage: 9, displayed_context_limit: 1_000_000 },
    }), cfg);
    expect(segs.find(s => s.icon === '🤖 ')?.value).toBe('Claude Opus 5.5 (1M)');
  });

  it('does not duplicate a context size already present in the Copilot model name', () => {
    const segs = parser.buildSegments(makeCopilotStatus({
      model: { id: 'claude-opus-5.5', display_name: 'Claude Opus 5.5 (1M context)' },
      context_window: { current_context_used_percentage: 9, displayed_context_limit: 1_000_000 },
    }), cfg);
    expect(segs.find(s => s.icon === '🤖 ')?.value).toBe('Claude Opus 5.5 (1M context)');
  });

  it('shows the Copilot model-picker effort with the brain icon', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hsl-copilot-effort-'));
    try {
      fs.mkdirSync(path.join(root, 'copilot-session-1'));
      fs.writeFileSync(path.join(root, 'copilot-session-1', 'events.jsonl'),
        JSON.stringify({ type: 'session.model_change', data: { reasoningEffort: 'high' } }) + '\n');
      const effortParser = new StatusParser(undefined, new CopilotEffortReader(root));
      const segs = effortParser.buildSegments(makeCopilotStatus(), cfg);
      expect(segs.find(s => s.icon === '🧠 ')?.value).toBe('high');
      const versionIndex = segs.findIndex(s => /^v\d+\.\d+\.\d+$/.test(s.value));
      const icons = segs.map(s => s.icon);
      expect(icons.indexOf('🧠 ')).toBe(versionIndex + 1);

      const named = makeCopilotStatus({
        model: { id: 'claude-opus-5.5', display_name: 'claude-opus-5.5 · high' },
        context_window: { current_context_used_percentage: 19, displayed_context_limit: 328_000 },
      });
      expect(effortParser.buildSegments(named, cfg).find(s => s.icon === '🤖 ')?.value).toBe('claude-opus-5.5 (328k)');
      const noEffortCfg = makeConfig({ segments: { ...cfg.segments, effort: false } });
      expect(effortParser.buildSegments(named, noEffortCfg).find(s => s.icon === '🤖 ')?.value).toBe('claude-opus-5.5 · high (328k)');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps the plain Copilot model name when no context limit is reported', () => {
    const segs = parser.buildSegments(makeCopilotStatus({ context_window: { current_context_used_percentage: 9 } }), cfg);
    expect(segs.find(s => s.icon === '🤖 ')?.value).toBe('Claude Sonnet 5');
  });

  it('shows used/total for a 1M Copilot context window', () => {
    const segs = parser.buildSegments(makeCopilotStatus({
      context_window: { current_context_used_percentage: 9, current_context_tokens: 5_000_000, displayed_context_limit: 1_000_000 },
    }), cfg);
    expect(segs.find(s => s.label === 'ctx')?.value).toBe('9% · 0.09M/1M');
  });

  it('omits context when Copilot provides only cumulative tokens and a limit', () => {
    const segs = parser.buildSegments(makeCopilotStatus({
      context_window: {
        current_context_tokens: 42000,
        displayed_context_limit: 128000,
      },
    }), cfg);

    expect(segs.find(s => s.label === 'ctx')).toBeUndefined();
  });

  it('uses the fallback percentage without pairing it with cumulative tokens', () => {
    const segs = parser.buildSegments(makeCopilotStatus({
      context_window: {
        used_percentage: 25,
        current_context_tokens: 42000,
        displayed_context_limit: 128000,
      },
    }), cfg);

    expect(segs.find(s => s.label === 'ctx')?.value).toBe('25%');
  });

  it('prefers current_context_used_percentage over cumulative used_percentage', () => {
    const segs = parser.buildSegments(makeCopilotStatus({
      context_window: { used_percentage: 90, current_context_used_percentage: 10 },
    }), cfg);
    expect(segs.find(s => s.label === 'ctx')?.value).toBe('10%');
  });

  it.each([
    [67, 158_210, '67% · 134k/200k'],
    [680, 159_690, '68% · 136k/200k'],
    [813, 1_625_120, '81% · 162.6k/200k'],
  ])('normalizes Copilot percentage %s and derives live tokens instead of cumulative ones', (reportedPercent, tokens, expected) => {
    const segs = parser.buildSegments(makeCopilotStatus({
      context_window: {
        current_context_used_percentage: reportedPercent,
        current_context_tokens: tokens,
        displayed_context_limit: 200_000,
        total_input_tokens: 400_000,
      },
    }), cfg);
    expect(segs.find(s => s.label === 'ctx')?.value).toBe(expected);
  });

  it('derives live tokens from context_window_size when displayed_context_limit is absent', () => {
    const segs = parser.buildSegments(makeCopilotStatus({
      context_window: {
        current_context_used_percentage: 67,
        total_input_tokens: 158_210,
        context_window_size: 200_000,
      },
    }), cfg);
    expect(segs.find(s => s.label === 'ctx')?.value).toBe('67% · 134k/200k');
  });

  it('omits a malformed live percentage greater than 1000', () => {
    const segs = parser.buildSegments(makeCopilotStatus({
      context_window: { current_context_used_percentage: 1_200 },
    }), cfg);
    expect(segs.find(s => s.label === 'ctx')).toBeUndefined();
  });

  it('omits the auth segment for Copilot CLI payloads without an api field', () => {
    const segs = parser.buildSegments(makeCopilotStatus(), cfg);
    expect(segs.find(s => s.label === 'auth')).toBeUndefined();
  });

  it('shows the YOLO indicator only when Copilot allow-all mode is enabled', () => {
    const enabled = parser.buildSegments(makeCopilotStatus({ allow_all_enabled: true }), cfg);
    const disabled = parser.buildSegments(makeCopilotStatus({ allow_all_enabled: false }), cfg);
    const missing = parser.buildSegments(makeCopilotStatus({ allow_all_enabled: undefined }), cfg);

    expect(enabled.find(s => s.label === 'yolo')?.value).toBe('on');
    expect(disabled.find(s => s.label === 'yolo')).toBeUndefined();
    expect(missing.find(s => s.label === 'yolo')).toBeUndefined();
  });

  it('can hide the YOLO indicator through segment visibility config', () => {
    const config = { ...cfg, segments: { ...cfg.segments, yolo: false } };
    const segs = parser.buildSegments(makeCopilotStatus({ allow_all_enabled: true }), config);

    expect(segs.find(s => s.label === 'yolo')).toBeUndefined();
  });

  it('does not show premium requests when ai_used is absent', () => {
    const segs = parser.buildSegments(makeCopilotStatus(), cfg);
    expect(segs.find(s => s.label === 'cost')).toBeUndefined();
  });

  it('shows used Copilot quota and days until its reset when the entry has no unit', () => {
    const segs = parser.buildSegments(makeCopilotStatus({
      copilot_quota: {
        updatedAt: Date.now(),
        quotas: [
          { id: 'chat', remainingPercentage: 75 },
          { id: 'premium_interactions', remainingPercentage: 1.625, used: 9_837, entitlement: 10_000, resetDate: inDays(21.5) },
        ],
      },
    }), cfg);

    expect(segs.find(s => s.label === 'quota')?.value).toMatch(/^98\.4% used · reset in 21 days \(\d+ work days\)$/);
  });

  it('shows a USD budget quota of a non-Copilot profile in dollars', () => {
    const segs = parser.buildSegments(makeCopilotStatus({
      copilot_quota: {
        updatedAt: Date.now(),
        source: 'bifrost/virtual-keys/quota',
        quotas: [{ id: 'budget:1M', unit: 'usd', used: 10.07, entitlement: 200, remainingPercentage: 95 }],
      },
    }), cfg);

    expect(segs.find(s => s.label === 'quota')?.value).toBe('$10.07/$200.00 · 5% used');
  });

  const liveAicQuota = (resetDate: string): StatusJSON['copilot_quota'] => ({
    updatedAt: Date.now(),
    quotas: [{
      id: 'premium_interactions',
      unit: 'aic',
      used: 12_626,
      entitlement: 33_000,
      remaining: 20_489,
      remainingPercentage: 62,
      overagePermitted: false,
      resetDate,
    }],
  });

  it('shows approximate Copilot AIC used/limit with USD and days until the reset', () => {
    const segs = parser.buildSegments(makeCopilotStatus({ copilot_quota: liveAicQuota(inDays(3.5)) }), cfg);

    expect(segs.find(s => s.label === 'quota')?.value)
      .toMatch(/^~\$126\.26\/\$330\.00 · 38% used · reset in 3 days \(\d+ work days?\)$/);
  });

  it('shows what is left of the Copilot quota and the average per work day until the reset', () => {
    const segs = parser.buildSegments(makeCopilotStatus({ copilot_quota: liveAicQuota(inDays(3.5)) }), cfg);

    expect(segs.find(s => s.label === 'left')?.value)
      .toMatch(/^\$203\.74 \(62%\) · per work day \$\d+\.\d{2} \(\d+(\.\d)?%\)$/);
  });

  it('shows the AIC count before the dollars when showAic is on', () => {
    const segs = parser.buildSegments(makeCopilotStatus({ copilot_quota: liveAicQuota(inDays(3.5)) }), makeConfig({ showAic: true }));

    expect(segs.find(s => s.label === 'quota')?.value)
      .toMatch(/^~12,626\/33,000 AIC \(\$126\.26\/\$330\.00\) · 38% used · reset in 3 days \(\d+ work days?\)$/);
  });

  it('shows hours until a Copilot reset less than one day away', () => {
    const segs = parser.buildSegments(makeCopilotStatus({ copilot_quota: liveAicQuota(inHours(5)) }), cfg);

    expect(segs.find(s => s.label === 'quota')?.value)
      .toBe('~$126.26/$330.00 · 38% used · reset in 5h');
  });

  it('shows minutes until a Copilot reset less than one hour away', () => {
    const segs = parser.buildSegments(makeCopilotStatus({ copilot_quota: liveAicQuota(inMinutes(30)) }), cfg);

    expect(segs.find(s => s.label === 'quota')?.value)
      .toBe('~$126.26/$330.00 · 38% used · reset in 30m');
  });

  const hubDailyBudget = (todayUsedUsd: number | null, overBudget: boolean) => ({
    quota: 'premium_interactions',
    day: '2026-12-08',
    todayUsedUsd,
    remainingAtDayStartUsd: 1077.32,
    daysLeft: 23,
    allowedPerDayUsd: 46.84,
    overBudget,
  });
  const perWorkDayText = (segs: Segment[]): string =>
    /per work day (\$\d+\.\d{2})/.exec(segs.find(s => s.label === 'left')?.value ?? '')?.[1] ?? 'missing';

  it('shows no day warning when the hub sends no dailyBudget', () => {
    const segs = parser.buildSegments(makeCopilotStatus({ copilot_quota: liveAicQuota(inDays(3.5)) }), cfg);
    const quota = segs.find(s => s.label === 'quota');

    expect(quota?.value).not.toContain('⚠');
    expect(quota?.bg).toEqual(cfg.colors.rateHealthy.bg);
  });

  it('shows no day warning under the per-work-day figure, even when the hub calendar share says over', () => {
    const state = { ...liveAicQuota(inDays(3.5))!, dailyBudget: hubDailyBudget(1, true) };
    const segs = parser.buildSegments(makeCopilotStatus({ copilot_quota: state }), cfg);
    const quota = segs.find(s => s.label === 'quota');

    expect(quota?.value).not.toContain('⚠');
    expect(quota?.bg).toEqual(cfg.colors.rateHealthy.bg);
  });

  it('shows no day warning when the hub has no reading for today', () => {
    const state = { ...liveAicQuota(inDays(3.5))!, dailyBudget: hubDailyBudget(null, true) };
    const segs = parser.buildSegments(makeCopilotStatus({ copilot_quota: state }), cfg);

    expect(segs.find(s => s.label === 'quota')?.value).not.toContain('⚠');
  });

  it('warns over the per-work-day figure and shows that one figure as the allowance', () => {
    const state = { ...liveAicQuota(inDays(3.5))!, dailyBudget: hubDailyBudget(999, false) };
    const segs = parser.buildSegments(makeCopilotStatus({ copilot_quota: state }), cfg);
    const quota = segs.find(s => s.label === 'quota');

    expect(quota?.value).toEndWith(` · ⚠ day $999.00/${perWorkDayText(segs)}`);
    expect(quota?.value).not.toContain('$46.84');
    expect(quota?.bg).toEqual(cfg.colors.rateWarning.bg);
  });

  it('falls back to the hub allowance and verdict for a dollar quota without a per-work-day figure', () => {
    const quotas = [{ id: 'budget:1M', unit: 'usd' as const, used: 10.07, entitlement: 200, remainingPercentage: 95 }];
    const over = parser.buildSegments(makeCopilotStatus({
      copilot_quota: { updatedAt: Date.now(), quotas, dailyBudget: hubDailyBudget(68.61, true) },
    }), cfg);
    const under = parser.buildSegments(makeCopilotStatus({
      copilot_quota: { updatedAt: Date.now(), quotas, dailyBudget: hubDailyBudget(20, false) },
    }), cfg);

    expect(over.find(s => s.label === 'quota')?.value).toBe('$10.07/$200.00 · 5% used · ⚠ day $68.61/$46.84');
    expect(over.find(s => s.label === 'quota')?.bg).toEqual(cfg.colors.rateWarning.bg);
    expect(under.find(s => s.label === 'quota')?.value).toBe('$10.07/$200.00 · 5% used');
  });

  it('shows Copilot request quota used/limit without the approximate marker', () => {
    const segs = parser.buildSegments(makeCopilotStatus({
      copilot_quota: {
        updatedAt: Date.now(),
        quotas: [{
          id: 'premium_interactions',
          unit: 'requests',
          used: 120,
          entitlement: 300,
          remainingPercentage: 60,
          resetDate: inDays(10.5),
        }],
      },
    }), cfg);

    expect(segs.find(s => s.label === 'quota')?.value).toMatch(/^120\/300 req · 40% used · reset in 10 days \(\d+ work days\)$/);
  });

  it('hides the Copilot quota when rate-limit segments are disabled', () => {
    const config = makeConfig({ segments: { ...cfg.segments, rateLimits: false } });
    const segs = parser.buildSegments(makeCopilotStatus({
      copilot_quota: {
        updatedAt: Date.now(),
        quotas: [{ id: 'ai_credits', remainingPercentage: 10 }],
      },
    }), config);

    expect(segs.find(s => s.label === 'quota')).toBeUndefined();
  });

  it('shows AI credits as session dollars instead of premium requests (1 credit = $0.01)', () => {
    const segs = parser.buildSegments(makeCopilotStatus({
      cost: { total_premium_requests: 1 },
      ai_used: { total_nano_aiu: 250_000_000_000, formatted: '250.00' },
    }), cfg);
    expect(segs.find(s => s.label === 'cost')?.value).toBe('$2.50 session');
  });

  it('falls back to ai_used.formatted when total_nano_aiu is absent', () => {
    const segs = parser.buildSegments(makeCopilotStatus({
      cost: {},
      ai_used: { formatted: '1234.5' },
    }), cfg);
    expect(segs.find(s => s.label === 'cost')?.value).toBe('$12.35 session');
  });

  it('shows lines added/removed for Copilot payloads', () => {
    const segs = parser.buildSegments(makeCopilotStatus({
      cost: { total_lines_added: 12, total_lines_removed: 3, total_premium_requests: 3 },
    }), { ...cfg, segments: { ...cfg.segments, lines: true } });
    expect(segs.find(s => s.label === 'lines')?.value).toBe('+12/-3');
  });

  it('omits the lines chip by default and when nothing changed', () => {
    const unchanged = parser.buildSegments(makeCopilotStatus({
      cost: { total_lines_added: 0, total_lines_removed: 0 },
    }), { ...cfg, segments: { ...cfg.segments, lines: true } });
    const hidden = parser.buildSegments(makeCopilotStatus(), cfg);

    expect(unchanged.find(s => s.label === 'lines')).toBeUndefined();
    expect(hidden.find(s => s.label === 'lines')).toBeUndefined();
  });

  it('does not show the lines chip on Claude Code payloads', () => {
    const segs = parser.buildSegments({ cost: { total_lines_added: 12, total_lines_removed: 3 } }, cfg);
    expect(segs.find(s => s.label === 'lines')).toBeUndefined();
  });
});
