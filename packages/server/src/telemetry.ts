import type { Connection } from "vscode-languageserver/node";

/** Above this, a single reindex is worth logging on its own — below it, logging every keystroke's reindex would bury the signal a perf report actually needs. */
const SLOW_REINDEX_THRESHOLD_MS = 100;

export interface Telemetry {
  workspaceIndexed(durationMs: number, fileCount: number, cacheHits: number): void;
  reindexed(uri: string, durationMs: number): void;
}

/**
 * Opt-in, local-only performance logging — everything goes to `connection.console`
 * (the language server's own Output channel in VSCode), never to an external
 * service. Disabled (the default) returns no-ops, so there's zero cost on the
 * hot path when the user hasn't turned this on.
 */
export function createTelemetry(connection: Pick<Connection, "console">, enabled: boolean): Telemetry {
  if (!enabled) {
    return {
      workspaceIndexed: () => {},
      reindexed: () => {},
    };
  }

  return {
    workspaceIndexed(durationMs, fileCount, cacheHits) {
      connection.console.info(
        `[php-code-sense] workspace indexed: ${fileCount} files in ${Math.round(durationMs)}ms (${cacheHits} from cache)`,
      );
    },
    reindexed(uri, durationMs) {
      if (durationMs < SLOW_REINDEX_THRESHOLD_MS) return;
      connection.console.info(`[php-code-sense] slow reindex: ${uri} took ${Math.round(durationMs)}ms`);
    },
  };
}
