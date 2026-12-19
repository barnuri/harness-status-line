export interface OpencodeTokenUsage {
  readonly input?: number;
  readonly output?: number;
  readonly reasoning?: number;
  readonly cache?: {
    readonly read?: number;
    readonly write?: number;
  };
}

export interface OpencodeModelRef {
  readonly id?: string;
  readonly providerID?: string;
}

export interface OpencodeMessage {
  readonly type?: string;
  readonly status?: string;
  readonly model?: OpencodeModelRef;
  readonly tokens?: OpencodeTokenUsage;
  readonly cost?: number;
}

export interface OpencodeModel {
  readonly modelID?: string;
  readonly providerID?: string;
  readonly name?: string;
  readonly limit?: {
    readonly context?: number;
  };
}

/** The orch work of one session: nodes of its running runs, plus the loops and monitors those runs own. */
export interface OrchWork {
  readonly running: number;
  readonly handled: number;
  readonly total: number;
  readonly loops: number;
  readonly monitors: number;
  /** The id (folder name) of the session's run, shown with its status when the run is not running. */
  readonly runId: string | null;
  /** The run status as orch writes it (running, paused, error, ...). */
  readonly runStatus: string | null;
  /** The title of the session's run (or its id when untitled), shown as run info. */
  readonly runTitle: string | null;
}

/** One opencode 2 data-bus event, as `api.data.listen` delivers it. */
export interface OpencodeDataEvent {
  readonly details?: {
    readonly type?: string;
    readonly data?: { readonly sessionID?: string } | null;
  };
}

/** The narrow slice of opencode 2's TUI plugin `Context` this status line reads. */
export interface OpencodeTuiSlice {
  readonly app?: {
    readonly version?: string;
  };
  readonly data?: {
    readonly session?: {
      readonly cost?: (sessionID: string) => number;
      readonly message?: {
        readonly list?: (sessionID: string) => ReadonlyArray<OpencodeMessage>;
      };
      // "running" while a turn executes.
      readonly status?: (sessionID: string) => string | undefined;
      readonly family?: (sessionID: string) => ReadonlyArray<string> | undefined;
      readonly permission?: { readonly list?: (sessionID: string) => ReadonlyArray<unknown> | undefined };
      readonly form?: { readonly list?: (sessionID: string) => ReadonlyArray<unknown> | undefined };
    };
    readonly location?: {
      readonly default?: () => { readonly directory?: string } | undefined;
      readonly model?: {
        readonly list?: () => ReadonlyArray<OpencodeModel> | undefined;
      };
    };
    readonly listen?: (handler: (event: OpencodeDataEvent) => void) => () => void;
  };
  readonly ui?: {
    readonly router?: {
      readonly current?: () => { readonly type: string; readonly sessionID?: string } | undefined;
    };
    readonly model?: {
      readonly current?: () => { readonly providerID: string; readonly modelID: string } | undefined;
    };
  };
}
