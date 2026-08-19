/** What the client sends via LSP `initializationOptions` — a plain JSON payload, never a TypeScript import across the client/server process boundary (CLAUDE.md §1: client only ever talks to server over the wire). */
export interface InitializationOptions {
  cacheEnabled?: boolean;
  cacheDir?: string;
  telemetryEnabled?: boolean;
}

export interface ResolvedConfig {
  cacheEnabled: boolean;
  cacheDir?: string;
  telemetryEnabled: boolean;
}

/** Normalizes `params.initializationOptions` into safe defaults — a missing, malformed, or wrong-typed payload never breaks server boot, it just falls back to everything off. */
export function parseInitializationOptions(raw: unknown): ResolvedConfig {
  const options = typeof raw === "object" && raw !== null ? (raw as InitializationOptions) : {};

  return {
    cacheEnabled: options.cacheEnabled === true,
    cacheDir: typeof options.cacheDir === "string" ? options.cacheDir : undefined,
    telemetryEnabled: options.telemetryEnabled === true,
  };
}
