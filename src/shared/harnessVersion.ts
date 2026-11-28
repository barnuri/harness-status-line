import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { PayloadKind } from '../types.ts';

type HarnessCommandKind = Exclude<PayloadKind, 'claude-hub'>;

export function formatHarnessVersion(raw: string | undefined): string {
  const normalized = raw?.trim().replace(/^[vV]+/, '') ?? '';
  const semver = normalized.match(/\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?/);
  return semver ? `v${semver[0]}` : '';
}

export class HarnessVersionReader {
  private static readonly CACHE_FILE = path.join(os.homedir(), '.claude', 'harness-status-line-versions.json');
  private static readonly COMMANDS: Readonly<Record<HarnessCommandKind, readonly string[]>> = {
    opencode: ['opencode', '--version'],
    cursor: ['cursor-agent', '--version'],
    'copilot-cli': ['copilot', '--version'],
    claude: ['claude', '--version'],
  };

  private readonly cached = this.readCache();

  read(kind: PayloadKind): string {
    return this.readCached(kind === 'claude-hub' ? 'claude' : kind);
  }

  private readCached(kind: HarnessCommandKind): string {
    if (Object.hasOwn(this.cached, kind)) {
      return this.cached[kind] ?? '';
    }
    const command = [...HarnessVersionReader.COMMANDS[kind]];
    const result = Bun.spawnSync(command, { stdout: 'pipe', stderr: 'ignore' });
    const version = result.exitCode === 0 ? formatHarnessVersion(result.stdout.toString('utf-8')) : '';
    this.cached[kind] = version;
    this.writeCache();
    return version;
  }

  private readCache(): Partial<Record<HarnessCommandKind, string>> {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(HarnessVersionReader.CACHE_FILE, 'utf-8'));
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return {};
      }
      return parsed as Partial<Record<HarnessCommandKind, string>>;
    } catch {
      return {};
    }
  }

  private writeCache(): void {
    try {
      fs.mkdirSync(path.dirname(HarnessVersionReader.CACHE_FILE), { recursive: true });
      fs.writeFileSync(HarnessVersionReader.CACHE_FILE, JSON.stringify(this.cached));
    } catch {
      return;
    }
  }
}
