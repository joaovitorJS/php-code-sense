import { readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createConnection,
  ProposedFeatures,
  TextDocuments,
  TextDocumentSyncKind,
  type InitializeParams,
  type InitializeResult,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { parseDocument } from "./parser/parseDocument";
import { SymbolIndex } from "./indexer/symbolIndex";
import { indexWorkspaceInBackground } from "./indexer/workspaceIndexer";
import { loadComposerAutoload } from "./indexer/composerAutoload";
import { CrossFileIndex } from "./indexer/crossFileIndex";
import { createDefinitionHandler } from "./providers/definition";
import { createHoverHandler } from "./providers/hover";
import { createReferencesHandler } from "./providers/references";
import { createCompletionHandler } from "./providers/completion";
import { computeDiagnostics } from "./providers/diagnostics";
import {
  createPrepareRenameHandler,
  createRenameHandler,
} from "./providers/rename";
import { createCodeActionHandler } from "./providers/codeActions";
import { createWorkspaceSymbolHandler } from "./providers/workspaceSymbol";
import { createDocumentSymbolHandler } from "./providers/documentSymbol";
import { createSignatureHelpHandler } from "./providers/signatureHelp";
import { createInlayHintHandler } from "./providers/inlayHint";
import { createSelectionRangeHandler } from "./providers/selectionRange";
import { createCodeLensHandler } from "./providers/codeLens";
import { createDocumentLinkHandler } from "./providers/documentLink";
import { createImplementationHandler } from "./providers/implementation";
import { createDocumentHighlightHandler } from "./providers/documentHighlight";
import { createFormattingHandler } from "./providers/formatting";
import { createFoldingRangeHandler } from "./providers/foldingRange";
import { createTypeDefinitionHandler } from "./providers/typeDefinition";
import { createDeclarationHandler } from "./providers/declaration";
import { createPrepareTypeHierarchyHandler, createSubtypesHandler, createSupertypesHandler } from "./providers/typeHierarchy";
import { loadPhpCoreStubs } from "./stubs/phpCoreStubs";
import { resolveStubsRoot } from "./stubs/resolveStubsRoot";
import { getRegisteredPlugins } from "./pluginRegistry";
import { createPluginContext } from "./pluginContext";
import { parseInitializationOptions } from "./config";
import { computeFileHash, loadCache, saveCache, type CacheEntry } from "./cache/diskCache";
import { createDebouncer } from "./debounce";
import { createTelemetry } from "./telemetry";

const STUBS_ROOT = resolveStubsRoot(__dirname);

/** How long to wait after the last keystroke in a file before reparsing it (Fase 8) — coalesces a burst of rapid edits into a single reparse+diagnostics pass instead of one per keystroke. */
const REINDEX_DEBOUNCE_MS = 200;

/**
 * Bug fix: a manually-triggered full workspace rescan (`workspace/executeCommand`,
 * LSP's own standard mechanism for a custom action — no bespoke protocol
 * message needed, per CLAUDE.md §4). This exact string must match
 * `packages/client/package.json`'s command contribution and `extension.ts`'s
 * forwarding call — there's no shared package between them to import a
 * constant from without giving the client a real dependency on server-side
 * code, so it's kept as a plain literal on both sides, same as
 * `php-code-sense.restartServer` already is.
 */
const REINDEX_COMMAND = "phpCodeSense.reindexWorkspace";

/**
 * Starts the language server. Framework plugins (e.g. Laravel) must already be
 * registered via `registerPlugin` by the time this runs — from a *separate*
 * composition root (this module must never import a plugin itself, CLAUDE.md
 * §1) — after which `definition.ts`/`completion.ts` consult them alongside
 * core resolution on every request.
 */
export function startServer(): void {
  const connection = createConnection(ProposedFeatures.all);
  const documents = new TextDocuments(TextDocument);
  const symbolIndex = new SymbolIndex();

  let workspaceRoots: string[] = [];
  let crossFileIndex: CrossFileIndex | undefined;
  let config = parseInitializationOptions(undefined);
  let telemetry = createTelemetry(connection, false);
  let cache = new Map<string, CacheEntry>();
  let cacheFilePath: string | undefined;
  // Fase 13: whether the client can accept a `RenameFile` resource operation
  // inside a `WorkspaceEdit` (LSP 3.13+, opt-in — `documentChanges` and
  // `resourceOperations` are both client-declared, never assumed). Without
  // this, a class rename stays text-only, same as before Fase 13.
  let supportsRenameFile = false;

  // Fase 8: drops any cache entry for a URI `symbolIndex` no longer knows
  // about (deleted from the workspace since it was last cached) before
  // writing — otherwise the persisted cache only ever grows.
  function pruneAndSaveCache(): void {
    if (!cacheFilePath) return;
    const knownUris = new Set(symbolIndex.allFileIndexes().map((f) => f.uri));
    for (const uri of cache.keys()) if (!knownUris.has(uri)) cache.delete(uri);
    saveCache(cacheFilePath, cache);
  }

  connection.onInitialize((params: InitializeParams): InitializeResult => {
    workspaceRoots = (
      params.workspaceFolders ??
      (params.rootUri ? [{ uri: params.rootUri }] : [])
    ).map((folder) => fileURLToPath(folder.uri));

    config = parseInitializationOptions(params.initializationOptions);
    telemetry = createTelemetry(connection, config.telemetryEnabled);

    const workspaceEdit = params.capabilities.workspace?.workspaceEdit;
    supportsRenameFile = Boolean(workspaceEdit?.documentChanges && workspaceEdit.resourceOperations?.includes("rename"));

    return {
      capabilities: {
        textDocumentSync: TextDocumentSyncKind.Incremental,
        hoverProvider: true,
        definitionProvider: true,
        referencesProvider: true,
        documentHighlightProvider: true,
        completionProvider: { triggerCharacters: ["\\", ">"] },
        renameProvider: { prepareProvider: true },
        codeActionProvider: true,
        workspaceSymbolProvider: true,
        documentSymbolProvider: true,
        signatureHelpProvider: { triggerCharacters: ["(", ","] },
        inlayHintProvider: true,
        selectionRangeProvider: true,
        codeLensProvider: {},
        documentLinkProvider: {},
        implementationProvider: true,
        documentFormattingProvider: config.formattingEnabled,
        foldingRangeProvider: true,
        typeDefinitionProvider: true,
        declarationProvider: true,
        typeHierarchyProvider: true,
        executeCommandProvider: { commands: [REINDEX_COMMAND] },
      },
    };
  });

  // Fase 2.5: build the cross-file index off the first workspace root *before*
  // the background scan below starts — it resolves PSR-4 lookups against
  // `symbolIndex` live/on-demand, so it doesn't need the scan to have
  // finished, and leaving it until after (as Fase 2.5 originally did) would
  // leave it `undefined` for the whole (now much longer, Fase 8) scan window
  // instead of just a brief instant.
  // Fase 3.10: load the PHP core stubs once too, so native symbols (DateTime,
  // PDO, array_map, ...) resolve the same way any workspace symbol does. Missing
  // (e.g. the `vendor/phpstorm-stubs` submodule not checked out) just means no
  // native symbols resolve — not worth failing server startup over. Kept
  // synchronous: a small, fixed set of files that doesn't scale with the
  // workspace, unlike the scan below.
  connection.onInitialized(() => {
    const [primaryRoot] = workspaceRoots;
    if (primaryRoot)
      crossFileIndex = new CrossFileIndex(
        primaryRoot,
        symbolIndex,
        loadComposerAutoload(primaryRoot),
      );

    if (!STUBS_ROOT) {
      connection.console.warn(
        "Fase 3.10: could not locate a vendor/phpstorm-stubs directory — native PHP symbols won't resolve",
      );
    } else {
      try {
        loadPhpCoreStubs(STUBS_ROOT, symbolIndex);
      } catch (error) {
        connection.console.warn(
          `Fase 3.10: could not load PHP core stubs from ${STUBS_ROOT}: ${error}`,
        );
      }
    }

    // Fase 8: opt-in disk cache — off unless the client passed a cache
    // directory (it won't, e.g. in single-file mode with no workspace folder
    // open) *and* the user turned the setting on.
    cacheFilePath = config.cacheEnabled && config.cacheDir ? join(config.cacheDir, "index-cache.json") : undefined;
    if (cacheFilePath) cache = loadCache(cacheFilePath);

    // Fase 8: populate the index from disk in the background — see
    // `runFullWorkspaceScan` below.
    void runFullWorkspaceScan().catch((error) => {
      connection.console.warn(`Fase 8: background workspace indexing failed: ${error}`);
    });
  });

  /**
   * Fase 8: scans every workspace root in the background, batched so the
   * single-threaded server keeps answering LSP requests throughout instead
   * of blocking entirely until a large workspace finishes scanning. A
   * `$/progress` report (the LSP's own primitive for this — VSCode renders
   * it on the status bar with no client-side change needed) signals the
   * window where providers may still answer "not found" for not-yet-indexed
   * symbols.
   *
   * Bug fix: also the implementation behind the `phpCodeSense.reindexWorkspace`
   * command (`onExecuteCommand` below) — re-running the *exact* same scan on
   * demand, rather than a separate one-off routine, is what lets a user
   * turn `vendorIndexEnabled` on mid-session and actually get `vendor/`
   * indexed without restarting the server.
   */
  async function runFullWorkspaceScan(): Promise<void> {
    const startedAt = Date.now();
    let totalFiles = 0;
    let totalCacheHits = 0;

    for (const root of workspaceRoots) {
      const progress = await connection.window.createWorkDoneProgress();
      progress.begin("PHP Code Sense: indexing workspace", 0);
      const result = await indexWorkspaceInBackground(root, symbolIndex, {
        cache,
        includeVendor: config.vendorIndexEnabled,
        onCacheEntry: (uri, entry) => cache.set(uri, entry),
        onProgress: (done, total) => progress.report(Math.round((done / total) * 100), `${done}/${total}`),
      });
      progress.done();
      totalFiles += result.fileCount;
      totalCacheHits += result.cacheHits;
    }

    telemetry.workspaceIndexed(Date.now() - startedAt, totalFiles, totalCacheHits);
    pruneAndSaveCache();

    // Bug fix: a document opened *while* the background scan was still
    // running (the common case — a real editor session opens files right
    // after startup, long before a big workspace finishes indexing) could
    // get diagnostics computed against a still-incomplete index, wrongly
    // flagging a genuinely-real class/function as missing simply because
    // its file hadn't been scanned yet. Nothing previously re-checked that
    // once the scan actually finished — re-publishing for every currently
    // open document now guarantees a final, correct pass, rather than
    // relying on an open document happening to be re-edited afterwards.
    for (const document of documents.all()) publishDiagnostics(document.uri);
  }

  // Fase 8: best-effort — persists whatever `reindex()` touched after the
  // initial scan. A forced kill of the process can skip this, same accepted
  // limitation as any local cache keyed off a graceful shutdown.
  connection.onShutdown(() => pruneAndSaveCache());

  // Bug fix: lets a user force a fresh full workspace scan on demand (e.g.
  // right after turning `vendorIndexEnabled` on, or if they suspect the
  // index has gone stale) without restarting the whole server process.
  connection.onExecuteCommand(async (params) => {
    if (params.command === REINDEX_COMMAND) await runFullWorkspaceScan();
  });

  // Bug fix: a file under the workspace's own `vendor/` (only ever indexed
  // at all when `vendorIndexEnabled` is on) is never something the user can
  // or would want to fix — "diagnostics" on framework source are meaningless
  // noise, not a feature gap. More importantly, computing them for a large
  // real vendor file (Eloquent's `Model.php` is 2600+ lines, full of its own
  // internal method/property references) was measured taking 20+ seconds,
  // and since the server is single-threaded, that blocked every other
  // request behind it — exactly what made opening a Go to Definition target
  // (or even just closing its preview tab, which reindexes it) feel like the
  // whole extension had frozen.
  function isVendorFile(uri: string): boolean {
    let filePath: string;
    try {
      filePath = fileURLToPath(uri);
    } catch {
      return false;
    }
    return relative(crossFileIndex?.getRootPath() ?? "", filePath).split(sep)[0] === "vendor";
  }

  // Fase 7.1/7.2: pushed after every (re)index — not requested by the client,
  // so no capability flag is needed, just `connection.sendDiagnostics`.
  function publishDiagnostics(uri: string): void {
    const fileIndex = symbolIndex.getFileIndex(uri);
    if (!fileIndex) return;
    if (isVendorFile(uri)) return;
    const { plugins, pluginContext } = activePlugins();
    connection.sendDiagnostics({
      uri,
      diagnostics: computeDiagnostics(
        symbolIndex,
        crossFileIndex,
        fileIndex,
        plugins,
        pluginContext,
      ),
    });
  }

  // Fase 8: keeps the in-memory cache entry for a live-edited file in sync,
  // so a save right before shutdown (or the periodic prune above) persists
  // its latest content — not just what the initial background scan saw.
  // Silently a no-op for anything not backed by a real file on disk (e.g. an
  // untitled buffer) and for cache-disabled sessions.
  function updateCacheEntry(document: TextDocument): void {
    if (!cacheFilePath) return;
    try {
      const stat = statSync(fileURLToPath(document.uri));
      const text = document.getText();
      const fileIndex = symbolIndex.getFileIndex(document.uri);
      if (!fileIndex) return;
      cache.set(document.uri, { size: stat.size, mtimeMs: stat.mtimeMs, hash: computeFileHash(text), fileIndex });
    } catch {
      // not backed by a real file on disk — nothing to persist
    }
  }

  function reindex(document: TextDocument): void {
    const startedAt = Date.now();
    symbolIndex.indexDocument(parseDocument(document.uri, document.getText()));
    publishDiagnostics(document.uri);
    updateCacheEntry(document);
    telemetry.reindexed(document.uri, Date.now() - startedAt);
  }

  const reindexDebouncer = createDebouncer<TextDocument>(REINDEX_DEBOUNCE_MS, reindex);

  function getLineText(uri: string, line: number): string | undefined {
    return documents.get(uri)?.getText().split("\n")[line];
  }

  // Fase 6: an open editor buffer's live (possibly unsaved) text takes priority —
  // `createPluginContext`'s own default only reads from disk.
  function getDocumentText(uri: string): string | undefined {
    const open = documents.get(uri)?.getText();
    if (open !== undefined) return open;
    try {
      return readFileSync(fileURLToPath(uri), "utf8");
    } catch {
      return undefined;
    }
  }

  // Fase 4: plugins (and the query context they need) are resolved fresh per
  // request — `crossFileIndex` only exists once a workspace root initializes,
  // and this stays cheap (no snapshotting, just closures over already-built state).
  function activePlugins() {
    const plugins = getRegisteredPlugins();
    const pluginContext =
      plugins.length > 0 && crossFileIndex
        ? createPluginContext(symbolIndex, crossFileIndex, getDocumentText)
        : undefined;
    return { plugins, pluginContext };
  }

  // Fase 8: opening a file is a one-shot, rare event (not a per-keystroke hot
  // path) — reindex it immediately, same as always, so there's no visible
  // "flash" of missing diagnostics/navigation right after it opens. Only
  // `onDidChangeContent` (fired on every keystroke) is debounced.
  documents.onDidOpen((event) => reindex(event.document));
  documents.onDidChangeContent((event) => reindexDebouncer.schedule(event.document.uri, event.document));
  documents.onDidClose((event) => {
    reindexDebouncer.cancel(event.document.uri);
    // Bug fix: closing a buffer isn't the file leaving the workspace —
    // Go to Definition (into a project file *or* a vendor/ one, once vendor
    // indexing is on) typically opens a single "preview" tab that VS Code
    // closes/replaces on the next navigation. `removeDocument` here used to
    // delete that file's symbols from the *whole workspace index*, not just
    // stop live-buffer tracking — everything that depended on it (any
    // cross-file resolution into that exact file) broke the moment its tab
    // closed, even though the initial workspace scan had already indexed it
    // independently of any editor being open. Re-indexing from the closing
    // document's own last-known text instead keeps that data intact, exactly
    // as if the file had never been opened at all.
    symbolIndex.indexDocument(parseDocument(event.document.uri, event.document.getText()));
    connection.sendDiagnostics({ uri: event.document.uri, diagnostics: [] });
  });

  connection.onDefinition((params) => {
    const { plugins, pluginContext } = activePlugins();
    return createDefinitionHandler(
      symbolIndex,
      crossFileIndex,
      plugins,
      pluginContext,
    )(params);
  });
  connection.onHover((params) => {
    const { plugins, pluginContext } = activePlugins();
    return createHoverHandler(symbolIndex, plugins, pluginContext, crossFileIndex)(params);
  });
  connection.onReferences((params) =>
    createReferencesHandler(symbolIndex)(params),
  );
  connection.onDocumentHighlight((params) => {
    const { plugins, pluginContext } = activePlugins();
    return createDocumentHighlightHandler(symbolIndex, crossFileIndex, plugins, pluginContext)(params);
  });
  connection.onDocumentFormatting((params) =>
    createFormattingHandler(getDocumentText, crossFileIndex?.getRootPath(), config)(params),
  );
  connection.onFoldingRanges((params) => createFoldingRangeHandler(getDocumentText)(params));
  connection.onTypeDefinition((params) => {
    const { plugins, pluginContext } = activePlugins();
    return createTypeDefinitionHandler(symbolIndex, crossFileIndex, plugins, pluginContext)(params);
  });
  connection.onDeclaration((params) => {
    const { plugins, pluginContext } = activePlugins();
    return createDeclarationHandler(symbolIndex, crossFileIndex, plugins, pluginContext)(params);
  });
  connection.onPrepareRename((params) => {
    const { plugins, pluginContext } = activePlugins();
    return createPrepareRenameHandler(symbolIndex, crossFileIndex, plugins, pluginContext)(params);
  });
  connection.onRenameRequest((params) => {
    const { plugins, pluginContext } = activePlugins();
    return createRenameHandler(symbolIndex, crossFileIndex, plugins, pluginContext, supportsRenameFile)(params);
  });
  connection.onCodeAction((params) =>
    createCodeActionHandler(symbolIndex, crossFileIndex, getDocumentText)(params),
  );
  connection.onCompletion((params) => {
    const { plugins, pluginContext } = activePlugins();
    return createCompletionHandler(
      symbolIndex,
      getLineText,
      crossFileIndex,
      plugins,
      pluginContext,
    )(params);
  });
  connection.onWorkspaceSymbol((params) =>
    createWorkspaceSymbolHandler(symbolIndex)(params),
  );
  connection.onDocumentSymbol((params) =>
    createDocumentSymbolHandler(symbolIndex)(params),
  );
  connection.onSignatureHelp((params) => {
    const { plugins, pluginContext } = activePlugins();
    return createSignatureHelpHandler(symbolIndex, crossFileIndex, plugins, pluginContext)(params);
  });
  connection.languages.inlayHint.on((params) => {
    const { plugins, pluginContext } = activePlugins();
    return createInlayHintHandler(symbolIndex, crossFileIndex, plugins, pluginContext)(params);
  });
  connection.languages.typeHierarchy.onPrepare((params) =>
    createPrepareTypeHierarchyHandler(symbolIndex, crossFileIndex)(params),
  );
  connection.languages.typeHierarchy.onSupertypes((params) =>
    createSupertypesHandler(symbolIndex, crossFileIndex)(params),
  );
  connection.languages.typeHierarchy.onSubtypes((params) => createSubtypesHandler(symbolIndex)(params));
  connection.onSelectionRanges((params) =>
    createSelectionRangeHandler(getDocumentText)(params),
  );
  connection.onCodeLens((params) =>
    createCodeLensHandler(symbolIndex, crossFileIndex)(params),
  );
  connection.onDocumentLinks((params) =>
    createDocumentLinkHandler(symbolIndex, crossFileIndex)(params),
  );
  connection.onImplementation((params) =>
    createImplementationHandler(symbolIndex, crossFileIndex)(params),
  );

  documents.listen(connection);
  connection.listen();
}
