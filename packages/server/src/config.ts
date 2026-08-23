/** What the client sends via LSP `initializationOptions` — a plain JSON payload, never a TypeScript import across the client/server process boundary (CLAUDE.md §1: client only ever talks to server over the wire). */
export interface InitializationOptions {
  cacheEnabled?: boolean;
  cacheDir?: string;
  telemetryEnabled?: boolean;
  /** Fase 17.2 — opt-in: the first feature that runs an external binary (Pint/PHP-CS-Fixer), so it defaults off same as the cache does. */
  formattingEnabled?: boolean;
  /** Fase 17.2 — explicit override for a non-standard `vendor/bin/` layout; auto-detection (Pint, then PHP-CS-Fixer) is tried first when unset. */
  formatterPath?: string;
  /**
   * Bug fix: opt-in — also scan `vendor/` at the workspace root during
   * indexing (normally excluded, same `.gitignore`-respecting rule as
   * everything else). Off by default: a real Composer project's `vendor/`
   * can hold thousands of files, and most workspaces never need to look
   * inside it (hover/definition/diagnostics all degrade gracefully without
   * it — this only trades startup/memory cost for real data on third-party
   * classes, e.g. actually seeing Eloquent's `Model` or a package's own
   * Facade target).
   */
  vendorIndexEnabled?: boolean;
}

export interface ResolvedConfig {
  cacheEnabled: boolean;
  cacheDir?: string;
  telemetryEnabled: boolean;
  formattingEnabled: boolean;
  formatterPath?: string;
  vendorIndexEnabled: boolean;
}

/** Normalizes `params.initializationOptions` into safe defaults — a missing, malformed, or wrong-typed payload never breaks server boot, it just falls back to everything off. */
export function parseInitializationOptions(raw: unknown): ResolvedConfig {
  const options = typeof raw === "object" && raw !== null ? (raw as InitializationOptions) : {};

  return {
    cacheEnabled: options.cacheEnabled === true,
    cacheDir: typeof options.cacheDir === "string" ? options.cacheDir : undefined,
    telemetryEnabled: options.telemetryEnabled === true,
    formattingEnabled: options.formattingEnabled === true,
    formatterPath: typeof options.formatterPath === "string" ? options.formatterPath : undefined,
    vendorIndexEnabled: options.vendorIndexEnabled === true,
  };
}
