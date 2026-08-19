import type { SymbolInformation, WorkspaceSymbolParams } from "vscode-languageserver/node";
import type { SymbolIndex } from "../indexer/symbolIndex";
import { toLspSymbolKind } from "./lspSymbolKind";

/** `workspace/symbol` has no pagination in the protocol — capping here avoids a pathologically large payload for a very broad query against a big workspace. */
const MAX_RESULTS = 500;

/**
 * Fase 9.1: `Ctrl+T`/`Cmd+T` — jump straight to any class/method/function/etc.
 * by name, not just by navigating from a usage. Every symbol (not just
 * top-level ones, unlike `completion.ts`'s `collectTopLevelSymbols`) is a
 * candidate, since a method/property is just as valid a jump target.
 */
export function createWorkspaceSymbolHandler(index: SymbolIndex) {
  return (params: WorkspaceSymbolParams): SymbolInformation[] => {
    const query = params.query.toLowerCase();
    const results: SymbolInformation[] = [];

    outer: for (const fileIndex of index.allFileIndexes()) {
      for (const symbol of fileIndex.symbols) {
        if (query && !symbol.name.toLowerCase().includes(query)) continue;

        results.push({
          name: symbol.name,
          kind: toLspSymbolKind(symbol.kind),
          location: { uri: fileIndex.uri, range: symbol.range },
          containerName: symbol.containerName,
        });
        if (results.length >= MAX_RESULTS) break outer;
      }
    }

    return results;
  };
}
