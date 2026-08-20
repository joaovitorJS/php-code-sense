import type { CodeLens, CodeLensParams } from "vscode-languageserver/node";
import { CLASSLIKE_KINDS, classNameOf, fqnOf, resolveReferenceFqn, type CrossFileIndex } from "../indexer/crossFileIndex";
import { resolveBareNameFqn } from "../indexer/nameResolution";
import type { FileIndex, SymbolIndex } from "../indexer/symbolIndex";
import type { IndexedSymbol, SymbolKind } from "../indexer/walk";
import { getAllMembers } from "../types/hierarchy";

const TOP_LEVEL_LENS_KINDS: SymbolKind[] = ["class", "interface", "trait", "enum", "function"];

function classlikeFqn(fileIndex: FileIndex, symbol: IndexedSymbol): string {
  return fqnOf(symbol.namespace ?? fileIndex.namespace, symbol.name).replace(/^\\/, "");
}

/**
 * One pass over the whole workspace tallying how many times each resolved FQN
 * is referenced — the same "compare every reference's resolved FQN" approach
 * `references.ts` already uses (no filtering by `ReferenceKind`, same as
 * there), just counting instead of collecting locations. Counting once for
 * every symbol in a single map avoids the O(symbols × references) cost of
 * re-scanning per lens.
 */
function buildReferenceCounts(symbolIndex: SymbolIndex): Map<string, number> {
  const counts = new Map<string, number>();
  for (const fileIndex of symbolIndex.allFileIndexes()) {
    for (const reference of fileIndex.references) {
      const fqn = resolveReferenceFqn(fileIndex, reference.name, reference.containerClassName).replace(/^\\/, "");
      counts.set(fqn, (counts.get(fqn) ?? 0) + 1);
    }
  }
  return counts;
}

function referenceCountLabel(count: number): string {
  return count === 1 ? "1 referência" : `${count} referências`;
}

/** A no-op command id — these lenses are informational only (no click-to-list-references/click-to-jump-to-override wired up yet, documented as a future refinement in the README). */
const NOOP_COMMAND = "";

/**
 * Fase 12: two lenses, both derived from data the indexer already produces —
 * no new indexing.
 *
 * - Reference count on every top-level declaration (class/interface/trait/
 *   enum/function) — applies uniformly to a trait's own declaration too
 *   (Fase 9.6 already makes a `use Trait;` a normal navigable reference), so
 *   "trait usage" isn't a separate mechanism, just this same lens.
 * - "Overrides X::method()" on a method whose class `extends` an indexed
 *   ancestor that declares a method of the same name (via `getAllMembers`,
 *   Fase 3.9 — already resolves the nearest declaration for a name+kind
 *   collision).
 *
 * Scope: reference counting stops at top-level symbols — counting method
 * references would need resolving every `method-call`'s receiver type across
 * the whole workspace (the same per-call cost `rename.ts` already pays for
 * ONE method at a time), too expensive to do for every method in a file at
 * once. Documented gap, not attempted here.
 */
export function createCodeLensHandler(symbolIndex: SymbolIndex, crossFileIndex?: CrossFileIndex) {
  return (params: CodeLensParams): CodeLens[] => {
    const fileIndex = symbolIndex.getFileIndex(params.textDocument.uri);
    if (!fileIndex) return [];

    const lenses: CodeLens[] = [];
    const referenceCounts = buildReferenceCounts(symbolIndex);

    for (const symbol of fileIndex.symbols) {
      if (symbol.containerName || !TOP_LEVEL_LENS_KINDS.includes(symbol.kind)) continue;
      const count = referenceCounts.get(classlikeFqn(fileIndex, symbol)) ?? 0;
      lenses.push({ range: symbol.nameRange, command: { title: referenceCountLabel(count), command: NOOP_COMMAND } });
    }

    if (crossFileIndex) {
      for (const symbol of fileIndex.symbols) {
        if (symbol.kind !== "method" || !symbol.containerName) continue;
        const containerSymbol = fileIndex.symbols.find(
          (candidate) => CLASSLIKE_KINDS.includes(candidate.kind) && candidate.name === symbol.containerName,
        );
        if (!containerSymbol?.extends) continue;

        const parentFqn = resolveBareNameFqn(
          { namespace: containerSymbol.namespace ?? fileIndex.namespace, imports: fileIndex.imports },
          containerSymbol.extends,
        );
        const overridden = getAllMembers(symbolIndex, crossFileIndex, parentFqn).find(
          (member) => member.symbol.kind === "method" && member.symbol.name === symbol.name,
        );
        if (overridden) {
          lenses.push({
            range: symbol.nameRange,
            command: { title: `◆ sobrescreve ${classNameOf(overridden.declaringFqn)}::${symbol.name}()`, command: NOOP_COMMAND },
          });
        }
      }
    }

    return lenses;
  };
}
