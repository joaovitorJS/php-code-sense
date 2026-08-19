import { readFileSync } from "node:fs";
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
import { indexWorkspace } from "./indexer/workspaceIndexer";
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
import { loadPhpCoreStubs } from "./stubs/phpCoreStubs";
import { resolveStubsRoot } from "./stubs/resolveStubsRoot";
import { getRegisteredPlugins } from "./pluginRegistry";
import { createPluginContext } from "./pluginContext";

const STUBS_ROOT = resolveStubsRoot(__dirname);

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

  connection.onInitialize((params: InitializeParams): InitializeResult => {
    workspaceRoots = (
      params.workspaceFolders ??
      (params.rootUri ? [{ uri: params.rootUri }] : [])
    ).map((folder) => fileURLToPath(folder.uri));

    return {
      capabilities: {
        textDocumentSync: TextDocumentSyncKind.Incremental,
        hoverProvider: true,
        definitionProvider: true,
        referencesProvider: true,
        completionProvider: { triggerCharacters: ["\\", ">"] },
        renameProvider: { prepareProvider: true },
        codeActionProvider: true,
      },
    };
  });

  // Fase 2.1: populate the index from disk at startup so navigation works even
  // for files the editor hasn't opened yet — not just reactively via `documents`.
  // Fase 2.5: build the cross-file index off the first workspace root — multi-root
  // PSR-4 resolution isn't supported yet, but the eager scan above already covers
  // every root's files for same-namespace lookups regardless.
  // Fase 3.10: load the PHP core stubs once too, so native symbols (DateTime,
  // PDO, array_map, ...) resolve the same way any workspace symbol does. Missing
  // (e.g. the `vendor/phpstorm-stubs` submodule not checked out) just means no
  // native symbols resolve — not worth failing server startup over.
  connection.onInitialized(() => {
    for (const root of workspaceRoots) indexWorkspace(root, symbolIndex);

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

    const [primaryRoot] = workspaceRoots;
    if (primaryRoot)
      crossFileIndex = new CrossFileIndex(
        primaryRoot,
        symbolIndex,
        loadComposerAutoload(primaryRoot),
      );
  });

  // Fase 7.1/7.2: pushed after every (re)index — not requested by the client,
  // so no capability flag is needed, just `connection.sendDiagnostics`.
  function publishDiagnostics(uri: string): void {
    const fileIndex = symbolIndex.getFileIndex(uri);
    if (!fileIndex) return;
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

  function reindex(document: TextDocument): void {
    symbolIndex.indexDocument(parseDocument(document.uri, document.getText()));
    publishDiagnostics(document.uri);
  }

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

  documents.onDidOpen((event) => reindex(event.document));
  documents.onDidChangeContent((event) => reindex(event.document));
  documents.onDidClose((event) => {
    symbolIndex.removeDocument(event.document.uri);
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
  connection.onHover(createHoverHandler(symbolIndex));
  connection.onReferences((params) =>
    createReferencesHandler(symbolIndex)(params),
  );
  connection.onPrepareRename((params) =>
    createPrepareRenameHandler(symbolIndex)(params),
  );
  connection.onRenameRequest((params) =>
    createRenameHandler(symbolIndex)(params),
  );
  connection.onCodeAction((params) =>
    createCodeActionHandler(symbolIndex)(params),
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

  documents.listen(connection);
  connection.listen();
}

// Only auto-start when this file is the process entry point (`node dist/index.js`)
// — not when merely imported as a library, e.g. by a plugin's own bootstrap
// composition root, which must call `registerPlugin` before `startServer()`.
if (require.main === module) {
  startServer();
}
