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
import { createDefinitionHandler } from "./providers/definition";
import { createHoverHandler } from "./providers/hover";

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);
const symbolIndex = new SymbolIndex();

connection.onInitialize((_params: InitializeParams): InitializeResult => {
  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
      hoverProvider: true,
      definitionProvider: true,
    },
  };
});

function reindex(document: TextDocument): void {
  symbolIndex.indexDocument(parseDocument(document.uri, document.getText()));
}

documents.onDidOpen((event) => reindex(event.document));
documents.onDidChangeContent((event) => reindex(event.document));
documents.onDidClose((event) => symbolIndex.removeDocument(event.document.uri));

connection.onDefinition(createDefinitionHandler(symbolIndex));
connection.onHover(createHoverHandler(symbolIndex));

documents.listen(connection);
connection.listen();
