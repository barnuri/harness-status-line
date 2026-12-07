import { FileOpener } from './fileOpener'
import type { ViewerRoute } from './viewerRoute'
import { OverviewFacts } from './overviewFacts'
import { OverviewBoard } from './overviewBoard'
import { OverviewReader } from './overviewReader'
import { SummarizeErrorLog } from './summarizeErrorLog'

import type { SummarizeHost } from './summarizeHost'
import type { SummarizeRepos } from './summarizeRepos'
import type { IterationSummarizeEntry, IterationSummarizeLink, SessionAnswers, SessionOverview } from '../types'

/** The session's `agent-spec/<slug>/` folder: its `overview.md` answers, `overview-facts.json` and overview page. */
export class SummarizeSessionFiles {
  private static readonly SLUG_DIRECTORY = '.claude/session-slugs'
  /** Holds the absolute `agent-spec/<slug>` folder the session-slug skill resolved, one file per session id. */
  private static readonly SLUG_FOLDER_DIRECTORY = '.claude/session-slug-folders'
  private static readonly OVERVIEW_FACTS_FILE = 'overview-facts.json'
  private static readonly OVERVIEW_HTML_FILE = 'session-overview.html'
  private static readonly SESSION_OVERVIEW_SCRIPT = '.agents/skills/session-overview/scripts/render_overview.ts'
  private static readonly BUN_BINARY = '.bun/bin/bun'
  private static readonly RENDER_TIMEOUT_MS = 10000
  private static readonly SLUG_FOLDER = /^(.*\/agent-spec\/[^/]+)\/[^/]+$/

  private readonly opener: FileOpener

  public constructor(
    private readonly host: SummarizeHost,
    private readonly repos: SummarizeRepos,
    private readonly errors: SummarizeErrorLog,
    route: Pick<ViewerRoute, 'isMobilePanelFocused'> | null = null,
  ) {
    this.opener = new FileOpener(host, errors, route)
  }

  /**
   * The session's slug folder: the one session-slug published, else the `agent-spec/<slug>/` folder of
   * the newest file the session wrote there. Null when neither exists.
   */
  public async overview(list: readonly IterationSummarizeEntry[]): Promise<SessionOverview | null> {
    const folder = (await this.publishedSlugFolder(list)) ?? (await this.writtenSlugFolder(list))
    if (folder === null) {
      return null
    }

    return { slug: folder.slice(folder.lastIndexOf('/') + 1), folder, html: `${folder}/${SummarizeSessionFiles.OVERVIEW_HTML_FILE}` }
  }

  /**
   * At a turn end: appends the user's question and the session's answer to `<folder>/overview.md` as one
   * card. Skips the write when a card for the same question exists. Logs and returns on failure.
   */
  public async recordExchange(folder: string, prompt: string, answer: string): Promise<void> {
    try {
      if (!(await this.host.exists(folder))) {
        return
      }
      const path = `${folder}/${OverviewReader.FILE_NAME}`
      const question = OverviewBoard.questionLine(prompt)
      const text = (await this.host.exists(path)) ? await this.host.read(path) : ''
      const isExisting = text.trim() !== ''
      if (OverviewBoard.hasQuestion(text, question)) {
        return
      }
      const card = OverviewBoard.card(OverviewBoard.nextNumber(text), question, OverviewBoard.answerSummary(answer))
      const next = isExisting
        ? `${text.trimEnd()}\n\n---\n\n${text.includes(OverviewBoard.HEADER) ? '' : `${OverviewBoard.HEADER}\n\n`}${card}`
        : `> Session: ${folder.slice(folder.lastIndexOf('/') + 1)}\n\n${OverviewBoard.HEADER}\n\n${card}`
      await this.host.write(path, next)
    } catch (error) {
      void this.errors.log(`exchange write failed for ${folder}: ${SummarizeErrorLog.describe(error)}`)
    }
  }

  /** At a turn end: writes `overview-facts.json` and renders `session-overview.html` in the slug folder. */
  public async refreshOverview(list: readonly IterationSummarizeEntry[], sessionHead: IterationSummarizeLink | null): Promise<SessionOverview | null> {
    const overview = await this.overview(list)
    if (overview !== null && (await this.writeOverviewFacts(overview.folder, list, sessionHead))) {
      await this.render(overview.folder)
    }

    return overview
  }

  /** The session's Q&A from the published `overview.md`, else the newest one the session wrote. Null when none exists. */
  public async answers(list: readonly IterationSummarizeEntry[]): Promise<SessionAnswers | null> {
    const path = (await this.publishedOverviewPath(list)) ?? (await this.sessionAnswersPath(list))
    if (path === null) {
      return null
    }
    try {
      return OverviewReader.parse(await this.host.read(path), path)
    } catch (error) {
      void this.errors.log(`answers read failed for ${path}: ${SummarizeErrorLog.describe(error)}`)

      return null
    }
  }

  /**
   * The folder `agent-spec/<slug>/` the session-slug skill published for this session, in the session
   * repo or a repo the session edited. Null when the session published none.
   */
  public async publishedSlugFolder(list: readonly IterationSummarizeEntry[]): Promise<string | null> {
    try {
      const home = await this.host.home()
      if (home === undefined) {
        return null
      }
      const folder = await this.recordedSlugFolder(home)
      if (folder !== null) {
        return folder
      }
      const slugFile = `${home}/${SummarizeSessionFiles.SLUG_DIRECTORY}/${await this.host.sessionId()}`
      if (!(await this.host.exists(slugFile))) {
        return null
      }
      const slug = (await this.host.read(slugFile)).trim()
      if (slug === '') {
        return null
      }
      const editedDirectories = list.flatMap(entry => entry.artifacts.files).map(file => file.slice(0, file.lastIndexOf('/')))
      const roots = await this.repos.roots([this.repos.sessionDirectory, ...new Set(editedDirectories)])
      for (const root of roots) {
        const folder = `${root}/agent-spec/${slug}`
        if (await this.host.exists(folder)) {
          return folder
        }
      }

      // A published slug whose folder was never created still names the session, as the status line
      // shows it: the folder goes in the session repo (else the session directory), and the turn-end
      // refresh creates it with the facts and the overview page.
      return `${roots[0] ?? this.repos.sessionDirectory}/agent-spec/${slug}`
    } catch (error) {
      void this.errors.log(`published slug lookup failed: ${SummarizeErrorLog.describe(error)}`)

      return null
    }
  }

  /** The folder the session-slug skill recorded for this session, when it still exists. */
  private async recordedSlugFolder(home: string): Promise<string | null> {
    const folderFile = `${home}/${SummarizeSessionFiles.SLUG_FOLDER_DIRECTORY}/${await this.host.sessionId()}`
    if (!(await this.host.exists(folderFile))) {
      return null
    }
    const folder = (await this.host.read(folderFile)).trim()
    return folder !== '' && (await this.host.exists(folder)) ? folder : null
  }

  /**
   * Writes `overview-facts.json` into `folder`, built from the iterations and the session HEAD. Returns
   * false after logging the error when the write fails.
   */
  public async writeOverviewFacts(folder: string, list: readonly IterationSummarizeEntry[], sessionHead: IterationSummarizeLink | null): Promise<boolean> {
    try {
      const document = OverviewFacts.build({
        slug: folder.slice(folder.lastIndexOf('/') + 1),
        sessionId: await this.host.sessionId(),
        cwd: await this.host.cwd(),
        iterations: list,
        sessionHead,
      })
      await this.host.write(`${folder}/${SummarizeSessionFiles.OVERVIEW_FACTS_FILE}`, OverviewFacts.serialize(document))

      return true
    } catch (error) {
      void this.errors.log(`overview facts write failed for ${folder}: ${SummarizeErrorLog.describe(error)}`)

      return false
    }
  }

  /** Writes the facts, renders `session-overview.html` in the slug folder, and opens it. Returns a one-line status. */
  public async renderOverview(list: readonly IterationSummarizeEntry[], sessionHead: IterationSummarizeLink | null): Promise<string> {
    const overview = await this.overview(list)
    if (overview === null) {
      return 'No slug folder for this session.'
    }
    if (!(await this.writeOverviewFacts(overview.folder, list, sessionHead))) {
      return 'Overview not written.'
    }
    const html = await this.render(overview.folder)
    if (html === null) {
      return 'Overview not written.'
    }
    await this.opener.openOverview(html)

    return `Overview: ${html}`
  }

  /** Opens a file with the OS default app. */
  public async openFile(path: string): Promise<void> {
    await this.opener.openFile(path)
  }

  /** Opens an http(s) link in the herdr pane when a phone viewer is attached, else with the OS opener. */
  public async openLink(url: string): Promise<void> {
    await this.opener.openLink(url)
  }

  /** Opens the overview page, in a terminal-browser split when inside herdr. */
  public async openOverview(html: string): Promise<void> {
    await this.opener.openOverview(html)
  }

  /** Runs the session-overview renderer on `folder`. Returns the html path, or null after logging why it failed. */
  private async render(folder: string): Promise<string | null> {
    const script = await this.overviewScript()
    if (script === null) {
      void this.errors.log('session-overview skill not installed.')

      return null
    }
    try {
      const { exitCode, stdout, stderr } = await this.host.run([await this.bunBinary(), script, folder], { timeoutMs: SummarizeSessionFiles.RENDER_TIMEOUT_MS })
      const html = stdout.trim()
      if (exitCode !== 0 || html === '') {
        void this.errors.log(`render_overview exited ${exitCode} for ${folder}: ${stderr.trim()}`)

        return null
      }

      return html
    } catch (error) {
      void this.errors.log(`render_overview failed for ${folder}: ${SummarizeErrorLog.describe(error)}`)

      return null
    }
  }

  /** The `agent-spec/<slug>/` folder of the newest file the session wrote or rendered there that still exists. */
  private async writtenSlugFolder(list: readonly IterationSummarizeEntry[]): Promise<string | null> {
    const folders = list
      .flatMap(entry => [...entry.artifacts.files, ...(entry.artifacts.overviewFiles ?? [])])
      .map(path => SummarizeSessionFiles.SLUG_FOLDER.exec(path)?.[1])
      .filter((folder): folder is string => folder !== undefined)
    for (const folder of [...new Set(folders)].reverse()) {
      if (await this.host.exists(folder).catch(() => false)) {
        return folder
      }
    }

    return null
  }

  /** The newest `overview.md` the session wrote or rendered that exists on disk. */
  private async sessionAnswersPath(list: readonly IterationSummarizeEntry[]): Promise<string | null> {
    const paths = list
      .flatMap(entry => [...entry.artifacts.files, ...(entry.artifacts.overviewFiles ?? [])])
      .filter(path => OverviewReader.slugOf(path) !== null)
    for (const path of [...new Set(paths)].reverse()) {
      if (await this.host.exists(path).catch(() => false)) {
        return path
      }
    }

    return null
  }

  /** The `overview.md` of the published slug folder, when that file exists. */
  private async publishedOverviewPath(list: readonly IterationSummarizeEntry[]): Promise<string | null> {
    const folder = await this.publishedSlugFolder(list)
    if (folder === null) {
      return null
    }
    const path = `${folder}/${OverviewReader.FILE_NAME}`

    return (await this.host.exists(path)) ? path : null
  }

  /** The session-overview renderer under `~/.agents/skills`, or null when the skill is not installed. */
  private async overviewScript(): Promise<string | null> {
    const home = await this.host.home()
    if (home === undefined) {
      return null
    }
    const script = `${home}/${SummarizeSessionFiles.SESSION_OVERVIEW_SCRIPT}`

    return (await this.host.exists(script)) ? script : null
  }

  /** `~/.bun/bin/bun` when it exists, else `bun`: the hook PATH often lacks `~/.bun/bin`. */
  private async bunBinary(): Promise<string> {
    const home = await this.host.home()
    if (home === undefined) {
      return 'bun'
    }
    const bun = `${home}/${SummarizeSessionFiles.BUN_BINARY}`

    return (await this.host.exists(bun)) ? bun : 'bun'
  }
}
