# harness-status-line

A Bun/TypeScript status line for coding-agent harnesses — not Claude Code only. The same parser and segments render in each host: folder, model, context %, git, session slug, and whatever that harness actually sends.

| Harness | How it plugs in |
|---|---|
| **Claude Code** | stdin `statusLine` command (`~/.claude/settings.json`) |
| **Cursor CLI** | stdin `statusLine` command (`~/.cursor/cli-config.json`) |
| **Copilot CLI** | stdin `statusLine.command` (`~/.copilot/settings.json`) |
| **Codex** | same stdin JSON contract; slug via `CODEX_THREAD_ID` (`~/.codex/config.toml` has no command hook) |
| **Pi** | stdin `statusLine` command via [`pi-statusline`](https://pi.dev/packages/pi-statusline) (`~/.pi/agent/settings.json`) |
| **opencode** | TUI plugin (`~/.config/opencode/cli.json`, opencode 2) |

`--setup` installs the stdin command for Claude Code, Cursor, and Copilot CLI. Codex, Pi, and opencode are manual (see below). Session slugs also resolve Grok, Gemini, and DeepSeek session ids when those env vars are set.

## Demo

### Animated — all states cycling

![Animated demo](docs/demo.gif)

### All scenarios at a glance

![All scenarios](docs/screenshot-all-scenarios.png)

### Individual states

| Healthy | Warning |
|---|---|
| ![Healthy](docs/frame-0-healthy.png) | ![Warning](docs/frame-1-warning.png) |

| Critical | Narrow — wraps instead of truncating |
|---|---|
| ![Critical](docs/frame-2-critical.png) | ![Wrapped](docs/frame-3-wrapped.png) |

## What it shows

| Segment | Color | Description |
|---|---|---|
| **📁 folder** | Blue bg | Current working directory basename |
| **🤖 model** | Purple bg | Current model. |
| **vN.N.N** | Cyan bg | Harness version in its own chip after the model. |
| **ctx: N% · used/total** | Green/Yellow/Red bg | Context window usage % plus the absolute size in tokens (`0.42M/1M`, both scaled to one unit) — turns yellow >60%, red >80% |
| **session: N%** | Cyan/Yellow/Red bg | Remaining session quota % — turns yellow <50%, red <20% |
| **week: N%** | Cyan/Yellow/Red bg | Remaining weekly quota % |

If the content doesn't fit the terminal width it wraps to additional lines — **no info is ever truncated**.

## Setup (one command)

```bash
bunx barnuri/harness-status-line --setup
```

This writes the `statusLine` configuration into:

- `~/.claude/settings.json` (or `.claude/settings.json` if it exists in the current project)
- `~/.cursor/cli-config.json` (created if missing; other Cursor keys are preserved)
- `~/.copilot/settings.json` (created if missing; other Copilot CLI keys are preserved)

Restart the harness to activate.

Running `bunx barnuri/harness-status-line` interactively (without piped stdin) automatically launches the setup wizard.

## Claude Code

Add this to `~/.claude/settings.json` (or project `.claude/settings.json`):

```json
{
  "statusLine": {
    "type": "command",
    "command": "bunx barnuri/harness-status-line",
    "refreshInterval": 2000
  }
}
```

Claude Code pipes `StatusJSON` on each refresh. Rate-limit and auth segments come from that payload (and `ANTHROPIC_*` env).

## Claude features

### Summarize mod

[`claude-mods/summarize`](claude-mods/summarize) is a Claude Code mod (a function-hooks plugin). It summarizes every iteration (one prompt → one finished turn) and lets you jump between earlier summarizes.

The pane has two parts.

**This session** (top) collects, across every iteration, the repos that changed, the PRs, and the skills used. All three rows always show (`none` when empty). Every entry is a clickable link: a repo opens its `origin` remote (https, ssh and scp remotes are converted to web URLs), or its folder as a `file://` link when it has no remote. The desktop app shows `file://` links as plain text.

| Row | Source |
|---|---|
| repos | Repos written to during the session: repos of files a shell command changed (the engine's `bashEditDiff` on Bash results), the session repo when its git state (`HEAD`, `status --porcelain`, `diff HEAD --numstat`) differs between turn start and end, so edits made through shell commands count; git roots of edited files and of `git commit` / `push` / `merge` / `rebase` / `cherry-pick` targets; the repo of each created PR |
| skills | Every skill the engine expands (`skill.prompt`): typed as `/name`, called through the `Skill` tool, or preloaded into a subagent |
| PRs | The open PR of the current branch in the session repo and every changed repo (`gh pr view <branch> --json number,url`, the same PR Claude Code's footer shows; skipped on `main` / `master` / `develop`, cached per branch once found), plus PRs created during the session: the engine's own `gitOperation.pr` on Bash results, `gh pr create` output, or an MCP `create_pull_request` tool |

**Iteration** (below it) summarizes the selected iteration. Summary and tools always show. The rest show only when they have content. Tool calls made inside subagents count toward the iteration that started them. Every row has its own color.

| Row | Source |
|---|---|
| summary | Deterministic by default, with no model call: the first prose sentence of the final answer, or a line built from the iteration's facts (`Ran /cr, edited 2 files, committed a1b2c3d, opened acme/web#4, 9 tool calls.`) when the answer has none. Set `summarizer` to `haiku` for a one-line Haiku summary instead |
| tools | A count per tool |
| prompt | Collapsed by default. `✎` (hotkey `i`) expands it |
| files | `Edit` / `Write` / `NotebookEdit` targets and files a shell command changed (`bashEditDiff`) |
| reviews | `/cr`, `/code-review`, `/review`, `/security-review` skills, review agents, `ReportFindings`, `gh pr review` |
| plans | `ExitPlanMode`, `/code-gen` / `/arch-design` skills, Plan agents, `TaskCreate`, `plan.md` / `tasks.md` writes |
| commits | The engine's `gitOperation.commit` sha on Bash results, else `git commit` output (`<hash> <subject>`) |

Recording runs from the start of the session, but nothing shows until you run `/summarize`. After that, the band and the pane follow every new iteration until the session ends.

It shows up in two places:

- **Band above the prompt**: the latest summarize in one line (summary), with `summary` and `×` buttons.
- **`/summarize` pane**: the full summarize, with an icon footer pinned to the bottom: `p: ◀` previous, `n: ▶` next, `l: ⏭` latest, `h: ☰` history and `i: ✎` prompt. History and prompt are collapsed by default. Click an icon, or focus the pane (click it, or ctrl+x tab) and press its key. Mods can't bind keys that work from the prompt itself. After `/summarize`, it reopens after each new iteration. Close it (`✕` or ctrl+x x) and it stays closed until you run `/summarize` again. When it reopens by itself, Claude Code places the pane only on terminals at least 144 columns wide. Narrower terminals hold it until you run `/summarize`.

| Command | Effect |
|---|---|
| `/summarize` | Start showing summaries and open the pane on the selected iteration (latest by default) |
| `/summarize prev` · `next` · `last` | Step backward, step forward, or follow the latest |
| `/summarize <n>` | Jump to iteration `n` |
| `/summarize band` | Toggle the band |

Load it for one session:

```bash
claude --plugin-dir ./claude-mods/summarize
```

To load it in every session, add the absolute path to `CLAUDE_CODE_PLUGIN_DIRS` in the `env` block of `~/.claude/settings.json`. Options (`/config`, or `pluginConfigs.summarize`): `summarizer` is `heuristic` (default, no model call) or `haiku` (one Haiku call per iteration). `showBand` defaults to `true`.

#### Demo

Captured from a live Claude Code 2.1.287 session (tmux, scratch repo `demo-shop`) running two prompts. Full-width capture: [docs/summarize-demo.txt](docs/summarize-demo.txt).

Band after iteration 2 (Haiku summary, counts, open question):

```text
↻ #2/2 5s · Created plan.md with 3 unit test steps and asked about test runner preference. · 1 file · 1 plan · 1 open ?   [ summarize ][ × ]
```

The capture below predates three changes: the rename (it shows the old command name `/iterations`, which now runs as `/summarize`), the always-shown rows, and the collapsed prompt and history.

`/iterations` opens the pane on the latest iteration:

```text
╭──────────────────────────────────────────────────────────────────────────────────────────────╮
│ Iteration 2/2  17:42 · 5s · 524 out · haiku                                                ✕ │
│ Created plan.md with 3 unit test steps and asked about test runner preference.               │
│                                                                                              │
│ prompt   Write a short plan.md with 3 steps for adding unit tests to math.js. Do not         │
│          implement it. End your reply by asking me which test runner I prefer.               │
│ tools    Write×1  AskUserQuestion×1                                                          │
│ files    plan.md                                                                             │
│ repos    demo-shop                                                                           │
│ plans    plan.md                                                                             │
│ open ?   Which test runner do you prefer for the math.js unit tests?                         │
│                                                                                              │
│ [ ◀ prev ][ next ▶ ][ latest ]                                                               │
│                                                                                              │
│ History (2)                                                                                  │
│ › #2 17:42 Created plan.md with 3 unit test steps and asked about test runner preference.    │
│   #1 17:41 Added multiply function to math.js and committed with feat: multiply message.     │
╰──────────────────────────────────────────────────────────────────────────────────────────────╯
```

`/iterations prev` (or `◀ prev`, or clicking `#1` in the history) jumps back to iteration 1:

```text
❯ /iterations prev
  ⎿  summarize: Iteration 1/2 · 17:41 · 20s
     Added multiply function to math.js and committed with feat: multiply message.
     files    math.js
     repos    demo-shop
     commits  33b9bbf feat: multiply
╭──────────────────────────────────────────────────────────────────────────────────────────────╮
│ Iteration 1/2  17:41 · 20s · 766 out · haiku                                               ✕ │
│ Added multiply function to math.js and committed with feat: multiply message.                │
│                                                                                              │
│ prompt   Add a multiply(a, b) function to math.js, then commit it with git using the         │
│          message 'feat: multiply'. At the end, ask me whether you should also add divide.    │
│ tools    Bash×2  Read×1  Edit×1  AskUserQuestion×1                                           │
│ files    math.js                                                                             │
│ repos    demo-shop                                                                           │
│ commits  33b9bbf feat: multiply                                                              │
│ asked    ✓ Should I also add a divide(a, b) function to math.js?                             │
│                                                                                              │
│ [ ◀ prev ][ next ▶ ][ latest ]                                                               │
│                                                                                              │
│ History (2)                                                                                  │
│   #2 17:42 Created plan.md with 3 unit test steps and asked about test runner preference.    │
│ › #1 17:41 Added multiply function to math.js and committed with feat: multiply message.     │
╰──────────────────────────────────────────────────────────────────────────────────────────────╯
```

PR, review and plan-mode rows appear the same way when a turn produces them. The plugin tests cover the PR row (`acme/web#42`).

### Colors

Chip colors use RGB `fg` and `bg` values under `colors` in `~/.config/harness-status-line/config.json`.
The version chip has its own entry, `colors.version`, with the same shape as `colors.model`:

```json
{
  "colors": {
    "version": {
      "bg": [14, 116, 144],
      "fg": [248, 250, 252]
    }
  }
}
```

Change either RGB tuple with `config set colors.version.bg 14,116,144` or `config set colors.version.fg 248,250,252`.

#### How it works

| Event | What the mod does |
|---|---|
| `turn.start` | Starts a draft with the prompt and start time |
| `skill.prompt` | Records every skill the engine expands for the current iteration |
| `tool.call` | Records each tool call with its input and result text, subagent calls included |
| `turn.complete` | Builds the summarize, resolves local git roots and remotes, then stores it in `$.state` (kept across hot reloads, capped at 200). With `summarizer: haiku`, it asks Haiku for the summary in the background (8 s timeout, low effort) |
| `ui.render` | Draws the `Pane` and the `AbovePrompt` band |
| `command.run` | Serves `/summarize` and switches the band and auto-reopening on for the rest of the session |

```bash
claude plugin validate claude-mods/summarize   # manifest + hooks scan
claude plugin test claude-mods/summarize       # engine-backed UI tests
bun test tests/summarize                        # extractor, recorder, summarizer, cursor
```

## Cursor

Cursor CLI is the same stdin contract: it spawns `statusLine.command` on each refresh, pipes JSON, and displays ANSI stdout (multi-line wrapping is supported). `--setup` writes this file automatically.

### Manual configuration

Add this to `~/.cursor/cli-config.json`:

```json
{
  "statusLine": {
    "type": "command",
    "command": "bunx barnuri/harness-status-line",
    "updateIntervalMs": 2000,
    "timeoutMs": 2000
  }
}
```

`updateIntervalMs` is 2000 (not Cursor's 300 ms default) so the parser's git spawn does not run on every debounce tick. `padding` is omitted (Cursor default 0).

### Field mapping

| Segment | Cursor field | Notes |
|---|---|---|
| folder | `cwd` / `workspace.current_dir` | Basename only. `workspace.project_dir` is the transcript store and is not shown. |
| worktree | `worktree.name` | Omitted when absent, or when the name equals the folder basename. |
| slug | `session_id` → `~/.claude/session-slugs/<id>` | Falls back to `session_name` when no slug file exists. |
| model | `model.display_name` | Appends `param_summary` and ` · max` when `max_mode` is true. |
| harness version | `version` or cached `cursor-agent --version` | Shown as `vN.N.N`. Hide with `config set segments.version false`. |
| vim | `vim.mode` | `NORMAL` / `INSERT`. Omitted when vim mode is off. |
| ctx | `context_window.used_percentage` | Falls back to `remaining_percentage` when used is null. Turns yellow >60%, red >80%. |
| autorun | `autorun` | Shown as `autorun: on` only when `true`. |
| on-demand | `cursor.com/api/usage-summary` (cached) | Individual On-Demand Usage budget from the dashboard, e.g. `$182.70 left`. Uses `WorkosCursorSessionToken` (`authId::accessToken` from `~/.cursor/cli-config.json` `authInfo` + keychain token). Overrides the request-pool chip when present. |
| credits / included | Cached usage APIs | Dollar plan spend (`planUsage`), request pool (`/auth/usage`), or included API usage % when on-demand is disabled. |
| daily / weekly | Cursor usage windows when present | Same chips as Claude `rate_limits`. |
| wrap width | `render_width_chars` | Preferred over `COLUMNS` / `stdout.columns` so Cursor's own padding is not double-counted. |

The Claude “Sub” auth chip is omitted on a stock Cursor payload. Hide quota chips with `config set segments.rateLimits false`.

Hide the Cursor-only chips with `config set`:

```bash
bunx barnuri/harness-status-line config set segments.vim false
bunx barnuri/harness-status-line config set segments.worktree false
bunx barnuri/harness-status-line config set segments.autorun false
```

### opencode automations, goal and todos

The opencode line shows three chips, each hidden when empty. They read opencode's own database read-only (cached 5 s). Copilot stdin uses the same session-id-based reader, so a Copilot session that shares reachable opencode state shows the same automations, `/goal`, and todos.

- `⏰ 2 scheduled · next 28m` while the session has active automations, with a `1 failed` chip when a run failed.
- `🎯 goal 3/50 · <objective>` for the session's `/goal` (rounds/max rounds). A paused goal reads `🎯 goal 3/50 · paused · <objective>` in the warning color. A complete goal is hidden.
- `☑ 3/7 · Wire graph wrapper` for the todo list while items are open.

The todo chip keeps its old toggle name `segments.goals` for backward compatibility; `/goal` uses `segments.goal`. Turn chips off with:

```bash
bunx barnuri/harness-status-line config set segments.automations false
bunx barnuri/harness-status-line config set segments.goal false
bunx barnuri/harness-status-line config set segments.goals false
```

## Copilot CLI

Copilot CLI's `/statusline` (alias `/footer`) feature spawns `statusLine.command` on each refresh, writes JSON to its stdin, and prints the trimmed stdout as the footer. `--setup` configures this automatically.

### Manual configuration

Add this to `~/.copilot/settings.json`:

```json
{
  "statusLine": {
    "command": "bunx barnuri/harness-status-line",
    "refreshInterval": 2
  }
}
```

Note `refreshInterval` is in **seconds** here (Copilot CLI's own convention), unlike Claude Code's/Cursor's millisecond fields.

### Field mapping

| Segment | Copilot CLI field | Notes |
|---|---|---|
| folder | `cwd` / `workspace.current_dir` | Basename only. |
| model | `model.display_name` | Falls back to `model.id`. |
| harness version | `version` or cached `copilot --version` | Shown as `vN.N.N`. Hide with `config set segments.version false`. |
| ctx | `context_window.current_context_used_percentage` | Shows the current fill percentage only. Values above 100 are interpreted as tenths of a percent (`813` → `81%`). Copilot's `current_context_tokens` is cumulative session usage, so it is not shown against the context limit. |
| cost | `ai_used.total_nano_aiu` | AI credits converted to USD (1 credit = $0.01) and shown as `$X.XX session`, like Claude Code. Omitted when `ai_used` is absent. |
| quota | Copilot GitHub CLI `premium_interactions` entitlement or `assistant.usage` cache | Shows the most-used finite plan quota as `% used · reset in …`. Never sourced from llm-hub. |
| lines | `cost.total_lines_added` / `total_lines_removed` | Off by default; when enabled, shown as `+12/-3` unless both are 0. |
| yolo | `allow_all_enabled` | Shows `yolo: on` when Copilot CLI's allow-all mode is enabled. |
| orch / background / agents | Shared orch state and opencode job store by `session_id` | Shows the orch run of the session whose status is open (any status but `done`, `covered`, `cancelled`), with its status and node counts (`orch: N running, H/T` while running, `<run-id>: <status>, H/T` otherwise, waiting colors for non-running, error colors for `error`). Also shows loops/monitors, shell jobs, and subagents when reachable. |
| automations / goal / todos | Shared opencode schedule state by `session_id` | Controlled by the existing `segments.automations`, `segments.goal`, and `segments.goals` keys. |

Copilot CLI doesn't send `api`/`rate_limits` or plan quota in custom status-line stdin. Copilot quota is omitted when neither the GitHub entitlement nor `assistant.usage` produces a usable snapshot. Hub-routed Copilot models follow the same rule: llm-hub may supply selection, context, price, and today spend, but never Copilot quota or a quota fallback.

`bun run src/index.ts --setup` installs a user-scoped extension that only starts when Copilot's runtime markers are present. On startup and every 30 seconds it queries accounts already authenticated in GitHub CLI and selects the finite `premium_interactions` entitlement matching the existing Copilot quota. Tokens remain in memory and a child-process environment only; they are never written or logged. GitHub CLI data is authoritative: `assistant.usage` records its own timestamp but cannot replace a valid GitHub quota. If GitHub CLI or the internal endpoint is unavailable or account selection is ambiguous, the extension tries the Copilot session model list and otherwise preserves the previous quota. The cache at `~/.copilot/harness-status-line-quota.json` records `source`, `ghUpdatedAt`, `assistantUsageUpdatedAt`, and `polledAt`. The `copilot_internal/user` endpoint is undocumented and may change. Extension logs in `~/.copilot/logs/` include poll timestamps, selected account login, quota values, and write results. Copilot's native `/statusline quota` can show its own quota item independently.
Hide the YOLO chip with `bun run src/index.ts config set segments.yolo false`. Enable the lines chip with `bun run src/index.ts config set segments.lines true`.

## Codex

The parser accepts the same Claude-shaped stdin JSON Codex would send, and the slug segment reads `CODEX_THREAD_ID` (then `~/.claude/session-slugs/<id>`).

Native Codex TUI `/statusline` is a picker of **built-in item ids**, not an external command. `~/.codex/config.toml` `tui.status_line` is an ordered list such as `["model", "context-used", "git-branch"]` — you cannot point it at `bunx`. If you wrap Codex or otherwise pipe StatusJSON into this binary, it renders the same segments as Claude Code.

## Pi

Pi does not spawn a status-line command on its own. Install [`pi-statusline`](https://pi.dev/packages/pi-statusline), which pipes a Claude Code–compatible JSON payload to an external command:

```bash
pi install npm:pi-statusline
```

Then add this to `~/.pi/agent/settings.json` (or project `.pi/settings.json`):

```json
{
  "statusLine": {
    "type": "command",
    "command": "bunx barnuri/harness-status-line"
  }
}
```

The payload includes `cwd`, `session_id`, `model`, `workspace`, and `context_window`. Stubbed/null fields (`rate_limits`, `vim`, `worktree`, …) are omitted the same way as on a stock Cursor payload. Restart pi after installing the package.

## Regenerate preview screenshots

```bash
# Regenerate everything in one command (requires ffmpeg + Playwright Chromium)
bun run update-all

# Or step by step:
bun run scripts/preview.ts              # → docs/preview.html
bun run scripts/animated-preview.ts    # → docs/animated.html
bun run scripts/capture-screenshots.ts # → docs/frame-*.png + docs/screenshot-all-scenarios.png
bun run scripts/make-gif.ts            # → docs/demo.gif
```

First-time setup for Playwright:

```bash
bunx playwright install chromium
```

## How it works

Stdin harnesses (Claude Code, Cursor CLI, Copilot CLI, Pi via `pi-statusline`) pipe a `StatusJSON` blob on every refresh. The tool parses it, extracts the relevant fields, and writes a colored, bold status line to stdout. opencode reuses the same `buildSegments` pipeline inside a TUI slot instead of stdin. Codex uses the same parser when JSON is piped in; its native TUI status line is separate.

```
harness (Claude Code / Cursor / Pi / Codex / opencode)
    ↓  StatusJSON (stdin) or TUI state (opencode plugin)
harness-status-line
    ↓  parse + extract metrics (StatusParser)
    ↓  render ANSI segments (stdin) or TUI boxes (opencode)
    ↓  wrap to terminal width (or Cursor render_width_chars) — never truncate
status bar
```

## opencode

The same status line renders inside [opencode](https://opencode.ai) as a TUI plugin, reusing the
exact same `buildSegments` pipeline — so the segments, colours, and thresholds are identical.

### Enabling it

opencode 2 loads TUI plugins from `~/.config/opencode/cli.json`. List the **absolute path** of
this repo's `opencode-plugin/` folder (its `tui.ts` re-exports `src/opencode/plugin.ts`):

```json
{
  "plugins": ["/absolute/path/to/harness-status-line/opencode-plugin"]
}
```

Then restart opencode. A path to the `.ts` file itself is ignored: opencode 2 loads a folder and
looks for `tui.ts` in it. The line renders full width at the bottom of the app (`app` slot).

### Where the data comes from

| Segment | Source |
|---|---|
| folder | `context.data.location.default().directory` |
| slug | `~/.claude/session-slugs/<session id>` (the route's session) — the same file every stdin harness reads |
| git branch | derived from the folder by the shared parser |
| ghx profile | `ghx ghx current` run in the folder by the shared parser; hidden when [ghx](https://github.com/barnuri/ghx) is not installed or no profile matches |
| model | the newest assistant message's model, else the prompt's selected model, named from `context.data.location.model.list()` |
| harness version | `context.app.version` | Shown in its own `vN.N.N` chip after the model, including at startup. Omitted for invalid values or when `segments.version` is false. |
| context % / size | that message's `tokens` (input + output + reasoning + cache) against the model's `limit.context` |
| session cost | `context.data.session.cost(sessionID)` |
| auth, rate limits | `~/.claude/usage-snapshot.json` |
| llm-hub (provider `llm-hub`, from `llm-hub opencode`) | the same `LlmHubEnricher` as Claude Code on the hub: Smart Auto or Auto pick with its price, the served context window, quota and today's spend. `LLM_HUB_URL` and `LLM_HUB_API_KEY` locate the hub (default `http://localhost:8888`) |

Rate limits are Claude-specific, so they are read from the snapshot that the Claude status-line
wrapper already writes. **If that snapshot is missing or older than 15 minutes, the rate-limit and
auth segments are omitted** rather than shown stale. On llm-hub the Claude rate limits are always
dropped, and a $0 session cost is dropped too: opencode prices a Smart Auto turn at $0 because the
requested model has no fixed price.

### Known differences from the stdin status line

- **No powerline separators.** An opencode slot is a component tree, not a character stream, so
  segments render as padded coloured boxes instead of `` glyph joins. Wrapping is handled by
  the TUI's own flex layout rather than this repo's width calculation.
- Segments rebuild at most once a second. llm-hub data arrives in the background and shows on the
  next render.

### Summarize (opencode)

`opencode-summarize/mod.ts` is the summarize Claude mod as a [herdr-mods](https://github.com/barnuri/herdr-mods)
mod. Each opencode session's summarize runs in a herdr pane beside opencode. The pane reuses the mod's
own `SummarizeView` with its buttons and hotkeys. The pane opens after a new turn, and `/summarize`
reopens it. `/summarize overview` writes the session overview page. List the mod in herdr-mods'
`mods` option.

It shares the mod's logic: the extractor, the recorder, `SummarizeRepos` (git and `gh`), `SummarizeSessionFiles`
(slug folder, `overview.md`, `overview-facts.json`, the overview page) and `SummarizeText`.
`opencode-summarize/tui.ts` is an older plugin that draws the summarize inside opencode (sidebar, panel,
band). It is not enabled by default.

## Development

### Adding a chip

Build each chip once in `src/shared`. Compose it in each harness entry point. Extend the segment contract test so duplicate icon/value pairs and concept keys fail for opencode and stdin payloads.

```bash
# Run with test data
echo '{"model":"claude-sonnet-4-6","cwd":"/tmp","context_window":{"percentage":42,"tokens":85000},"rate_limits":{"session":{"used":50,"limit":100}}}' \
  | bun run src/index.ts

# Simulate narrow terminal (wrap behavior)
echo '{...}' | COLUMNS=40 bun run src/index.ts

# Run tests
bun test

# Run tests with coverage
bun test --coverage
```

## Verification

```bash
# All 52 tests pass with 100% line coverage
bun test --coverage

# Empty JSON → no output, exit 0
echo '{}' | bun run src/index.ts

# Setup wizard writes config
bun run src/index.ts --setup 2>&1 | grep "Status line configured"
```

## Requirements

- [Bun](https://bun.sh) ≥ 1.0
- A supported harness: Claude Code, Cursor CLI, Copilot CLI, Codex, Pi, and/or opencode

## Related projects

Other barnuri tools (ghx, llm-hub, harness-skills, herdr plugins and more), with install commands: [docs/related-projects.md](docs/related-projects.md).

## License

MIT
