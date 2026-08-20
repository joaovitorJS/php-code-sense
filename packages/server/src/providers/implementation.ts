import type { ImplementationParams, Location } from "vscode-languageserver/node";
import { CLASSLIKE_KINDS, fqnOf, resolveReferenceFqn, type CrossFileIndex } from "../indexer/crossFileIndex";
import { isPositionInRange, type FileIndex, type SymbolIndex } from "../indexer/symbolIndex";
import type { IndexedSymbol } from "../indexer/walk";
import { isSameOrDescendantOf } from "../types/hierarchy";

interface ClasslikeCandidate {
  fileIndex: FileIndex;
  symbol: IndexedSymbol;
  fqn: string;
}

function classlikeFqn(fileIndex: FileIndex, symbol: IndexedSymbol): string {
  return fqnOf(symbol.namespace ?? fileIndex.namespace, symbol.name).replace(/^\\/, "");
}

/** Every class/interface/trait/enum indexed across the whole workspace, paired with its own resolved FQN. */
function allClasslikeSymbols(symbolIndex: SymbolIndex): ClasslikeCandidate[] {
  const result: ClasslikeCandidate[] = [];
  for (const fileIndex of symbolIndex.allFileIndexes()) {
    for (const symbol of fileIndex.symbols) {
      if (!symbol.containerName && CLASSLIKE_KINDS.includes(symbol.kind)) {
        result.push({ fileIndex, symbol, fqn: classlikeFqn(fileIndex, symbol) });
      }
    }
  }
  return result;
}

/**
 * Fase 12: `textDocument/implementation`, dedicated (previously only reachable
 * indirectly via generic find-references on an `implements`/`extends` name,
 * with no filtering and no distinction between "implements this" and "just
 * mentions the name"). Reuses `isSameOrDescendantOf` (Fase 3.11) — already
 * walks bottom-up (a descendant asking whether it reaches an ancestor) — for
 * every indexed classlike symbol, instead of writing a second traversal.
 *
 * Two cases: cursor on (or referencing) a class/interface itself → every
 * class/interface/trait/enum that (transitively) extends/implements it.
 * Cursor on a method declared inside that class/interface → every descendant
 * that redeclares (overrides) a method of the same name.
 */
export function createImplementationHandler(symbolIndex: SymbolIndex, crossFileIndex?: CrossFileIndex) {
  return (params: ImplementationParams): Location[] | undefined => {
    if (!crossFileIndex) return undefined;

    const uri = params.textDocument.uri;
    const fileIndex = symbolIndex.getFileIndex(uri);
    if (!fileIndex) return undefined;

    const hit = symbolIndex.findSymbolAtPosition(uri, params.position);
    if (!hit) return undefined;

    const methodDeclaration = fileIndex.symbols.find(
      (symbol) => symbol.kind === "method" && symbol.name === hit.name && isPositionInRange(params.position, symbol.nameRange),
    );

    if (methodDeclaration?.containerName) {
      const containerSymbol = fileIndex.symbols.find(
        (symbol) => CLASSLIKE_KINDS.includes(symbol.kind) && symbol.name === methodDeclaration.containerName,
      );
      if (!containerSymbol) return [];
      const containerFqn = classlikeFqn(fileIndex, containerSymbol);

      const locations: Location[] = [];
      for (const candidate of allClasslikeSymbols(symbolIndex)) {
        if (candidate.fqn === containerFqn) continue;
        if (!isSameOrDescendantOf(symbolIndex, crossFileIndex, candidate.fqn, containerFqn)) continue;
        const override = candidate.fileIndex.symbols.find(
          (symbol) => symbol.kind === "method" && symbol.name === methodDeclaration.name && symbol.containerName === candidate.symbol.name,
        );
        if (override) locations.push({ uri: candidate.fileIndex.uri, range: override.nameRange });
      }
      return locations;
    }

    const targetFqn = resolveReferenceFqn(fileIndex, hit.name, hit.containerClassName).replace(/^\\/, "");
    return allClasslikeSymbols(symbolIndex)
      .filter((candidate) => candidate.fqn !== targetFqn && isSameOrDescendantOf(symbolIndex, crossFileIndex, candidate.fqn, targetFqn))
      .map((candidate) => ({ uri: candidate.fileIndex.uri, range: candidate.symbol.nameRange }));
  };
}
