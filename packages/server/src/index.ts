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
    },
  };
});

// Fase 2.1: populate the index from disk at startup so navigation works even
// for files the editor hasn't opened yet — not just reactively via `documents`.
// Fase 2.5: build the cross-file index off the first workspace root — multi-root
// PSR-4 resolution isn't supported yet, but the eager scan above already covers
// every root's files for same-namespace lookups regardless.
connection.onInitialized(() => {
  for (const root of workspaceRoots) indexWorkspace(root, symbolIndex);

  const [primaryRoot] = workspaceRoots;
  if (primaryRoot) crossFileIndex = new CrossFileIndex(primaryRoot, symbolIndex, loadComposerAutoload(primaryRoot));
});

function reindex(document: TextDocument): void {
  symbolIndex.indexDocument(parseDocument(document.uri, document.getText()));
}

documents.onDidOpen((event) => reindex(event.document));
documents.onDidChangeContent((event) => reindex(event.document));
documents.onDidClose((event) => symbolIndex.removeDocument(event.document.uri));

connection.onDefinition((params) => createDefinitionHandler(symbolIndex, crossFileIndex)(params));
connection.onHover(createHoverHandler(symbolIndex));
connection.onReferences((params) => createReferencesHandler(symbolIndex)(params));

documents.listen(connection);
connection.listen();
