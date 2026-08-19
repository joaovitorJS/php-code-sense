import type { DocumentSymbol, DocumentSymbolParams } from "vscode-languageserver/node";
import type { SymbolIndex } from "../indexer/symbolIndex";
import type { IndexedSymbol } from "../indexer/walk";
import { toLspSymbolKind } from "./lspSymbolKind";

function toDocumentSymbol(symbol: IndexedSymbol, children: DocumentSymbol[]): DocumentSymbol {
  return {
    name: symbol.name,
    detail: symbol.signature,
    kind: toLspSymbolKind(symbol.kind),
    range: symbol.range,
    selectionRange: symbol.nameRange,
    children: children.length > 0 ? children : undefined,
  };
}

/**
 * Fase 9.2: outline/breadcrumbs — a hierarchical view of a file's own symbols,
 * purely a data transform over `IndexedSymbol[]` (no new indexing). A
 * top-level symbol (no `containerName`: a class/interface/trait/enum, or a
 * global function/constant) becomes a root; anything whose `containerName`
 * matches a root's name becomes that root's child.
 */
export function createDocumentSymbolHandler(index: SymbolIndex) {
  return (params: DocumentSymbolParams): DocumentSymbol[] => {
    const fileIndex = index.getFileIndex(params.textDocument.uri);
    if (!fileIndex) return [];

    const roots = fileIndex.symbols.filter((symbol) => !symbol.containerName);
    const members = fileIndex.symbols.filter((symbol) => symbol.containerName);

    return roots.map((root) =>
      toDocumentSymbol(
        root,
        members.filter((member) => member.containerName === root.name).map((member) => toDocumentSymbol(member, [])),
      ),
    );
  };
}
