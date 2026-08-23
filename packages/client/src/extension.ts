import * as path from "node:path";
import * as vscode from "vscode";
import {
  LanguageClient,
  TransportKind,
  type LanguageClientOptions,
  type ServerOptions,
} from "vscode-languageclient/node";

let client: LanguageClient | undefined;

// Fase 8: sent once, as `initializationOptions`, over the LSP wire — this
// shape must be kept in sync by hand with `packages/server/src/config.ts`'s
// `InitializationOptions`. Not a shared TS import: client and server are
// separate processes that only ever talk over the LSP protocol (CLAUDE.md
// §1), never via a cross-package TypeScript dependency.
interface InitializationOptions {
  cacheEnabled?: boolean;
  cacheDir?: string;
  telemetryEnabled?: boolean;
  formattingEnabled?: boolean;
  formatterPath?: string;
  vendorIndexEnabled?: boolean;
}

/**
 * Bug fix: must match `packages/server/src/index.ts`'s own `REINDEX_COMMAND`
 * constant exactly — same "no shared TS import across the process boundary"
 * reasoning as `InitializationOptions` above.
 */
const REINDEX_COMMAND = "phpCodeSense.reindexWorkspace";

export function activate(context: vscode.ExtensionContext): void {
  const serverModule = context.asAbsolutePath(path.join("dist", "server", "index.js"));

  const serverOptions: ServerOptions = {
    run: { module: serverModule, transport: TransportKind.stdio },
    debug: { module: serverModule, transport: TransportKind.stdio },
  };

  // Fase 8: a snapshot at startup, not live-reloaded — the server has no
  // `workspace/configuration`/`onDidChangeConfiguration` wiring, so a changed
  // setting only takes effect after `php-code-sense.restartServer` (which
  // already existed as the "apply config change" mechanism for this extension).
  const settings = vscode.workspace.getConfiguration("phpCodeSense");
  const initializationOptions: InitializationOptions = {
    cacheEnabled: settings.get<boolean>("cache.enabled", false),
    // Per-workspace storage VSCode itself manages — `undefined` in single-file
    // mode with no folder open, which silently disables the cache even if the
    // setting is on (nowhere sensible to put a per-workspace file otherwise).
    cacheDir: context.storageUri?.fsPath,
    telemetryEnabled: settings.get<boolean>("telemetry.enabled", false),
    formattingEnabled: settings.get<boolean>("formatting.enabled", false),
    formatterPath: settings.get<string>("formatting.binaryPath", "") || undefined,
    vendorIndexEnabled: settings.get<boolean>("vendor.indexEnabled", true),
  };

  const clientOptions: LanguageClientOptions = {
    // Fase 6: matched by glob, not language id — `.blade.php` may be claimed by
    // another extension's own "blade" language id, so relying on `language: "php"`
    // alone would silently miss it in that (common) environment.
    documentSelector: [
      { scheme: "file", language: "php" },
      { scheme: "file", pattern: "**/*.blade.php" },
    ],
    initializationOptions,
  };

  client = new LanguageClient("phpCodeSense", "PHP Code Sense", serverOptions, clientOptions);

  context.subscriptions.push(
    vscode.commands.registerCommand("php-code-sense.restartServer", async () => {
      await client?.restart();
    }),
    // Bug fix: forwards to the server via the standard LSP `workspace/executeCommand`
    // request (no bespoke protocol message, per CLAUDE.md §4) — lets a user
    // force a fresh full workspace scan (e.g. right after turning on
    // `phpCodeSense.vendor.indexEnabled`) without restarting the server.
    vscode.commands.registerCommand("php-code-sense.reindexWorkspace", async () => {
      await client?.sendRequest("workspace/executeCommand", { command: REINDEX_COMMAND });
    }),
  );

  void client.start();
}

export async function deactivate(): Promise<void> {
  await client?.stop();
}
