import { join } from "node:path";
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
import { loadPhpCoreStubs } from "./stubs/phpCoreStubs";

// `packages/server/src/index.ts` and the bundled `packages/server/dist/index.js`
// sit at the same depth under the repo root, so this resolves correctly either way.
const STUBS_ROOT = join(__dirname, "../../../vendor/phpstorm-stubs");

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);
const symbolIndex = new SymbolIndex();

let workspaceRoots: string[] = [];
let crossFileIndex: CrossFileIndex | undefined;

connection.onInitialize((params: InitializeParams): InitializeResult => {
  workspaceRoots = (params.workspaceFolders ?? (params.rootUri ? [{ uri: params.rootUri }] : [])).map((folder) =>
    fileURLToPath(folder.uri),
  );

  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
      hoverProvider: true,
      definitionProvider: true,
      referencesProvider: true,
      completionProvider: { triggerCharacters: ["\\"] },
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

  try {
    loadPhpCoreStubs(STUBS_ROOT, symbolIndex);
  } catch (error) {
    connection.console.warn(`Fase 3.10: could not load PHP core stubs from ${STUBS_ROOT}: ${error}`);
  }

  const [primaryRoot] = workspaceRoots;
  if (primaryRoot) crossFileIndex = new CrossFileIndex(primaryRoot, symbolIndex, loadComposerAutoload(primaryRoot));
});

function reindex(document: TextDocument): void {
  symbolIndex.indexDocument(parseDocument(document.uri, document.getText()));
}

function getLineText(uri: string, line: number): string | undefined {
  return documents.get(uri)?.getText().split("\n")[line];
}

documents.onDidOpen((event) => reindex(event.document));
documents.onDidChangeContent((event) => reindex(event.document));
documents.onDidClose((event) => symbolIndex.removeDocument(event.document.uri));

connection.onDefinition((params) => createDefinitionHandler(symbolIndex, crossFileIndex)(params));
connection.onHover(createHoverHandler(symbolIndex));
connection.onReferences((params) => createReferencesHandler(symbolIndex)(params));
connection.onCompletion((params) => createCompletionHandler(symbolIndex, getLineText, crossFileIndex)(params));

documents.listen(connection);
connection.listen();
