import type { TypeHierarchyItem, TypeHierarchyPrepareParams, TypeHierarchySubtypesParams, TypeHierarchySupertypesParams } from "vscode-languageserver/node";
import { CLASSLIKE_KINDS, classNameOf, resolveReferenceFqn, type CrossFileIndex } from "../indexer/crossFileIndex";
import { fqnOf, resolveBareNameFqn } from "../indexer/nameResolution";
import type { FileIndex, SymbolIndex } from "../indexer/symbolIndex";
import type { IndexedSymbol } from "../indexer/walk";
import { toLspSymbolKind } from "./lspSymbolKind";

interface ResolvedClasslike {
  uri: string;
  fileIndex: FileIndex;
  symbol: IndexedSymbol;
}

// Same resolution recipe as `hierarchy.ts`'s own `visit()` (used by
// `getAllMembers`/`isSameOrDescendantOf`): `crossFileIndex.findDeclarationUri`
// does PSR-4 on-demand indexing if the eager workspace scan missed the file —
// more robust than `findSymbolByFqn`, which only ever finds what's already
// indexed. `undefined` (not indexed, not classlike) is a normal, expected
// outcome — most commonly a vendor/ ancestor the workspace scan never reaches.
function resolveClasslike(symbolIndex: SymbolIndex, crossFileIndex: CrossFileIndex, fqn: string): ResolvedClasslike | undefined {
  const trimmed = fqn.replace(/^\\/, "");
  const uri = crossFileIndex.findDeclarationUri(trimmed);
  const fileIndex = uri ? symbolIndex.getFileIndex(uri) : undefined;
  if (!uri || !fileIndex) return undefined;

  const symbol = fileIndex.symbols.find((candidate) => !candidate.containerName && candidate.name === classNameOf(trimmed));
  return symbol && CLASSLIKE_KINDS.includes(symbol.kind) ? { uri, fileIndex, symbol } : undefined;
}

function resolveAncestorFqn(fileIndex: FileIndex, containerSymbol: IndexedSymbol, bareName: string): string {
  return resolveBareNameFqn({ namespace: containerSymbol.namespace ?? fileIndex.namespace, imports: fileIndex.imports }, bareName);
}

/**
 * `extends` + `implementsNames` only — traits are deliberately excluded,
 * same reasoning `isSameOrDescendantOf` (`hierarchy.ts`) already documents:
 * a used trait is composition ("has the same members as"), not inheritance
 * ("is-a"), so it doesn't belong in a type hierarchy.
 */
function directAncestorNames(symbol: IndexedSymbol): string[] {
  return [...(symbol.extends ? [symbol.extends] : []), ...(symbol.extendsNames ?? []), ...(symbol.implementsNames ?? [])];
}

/** The FQN is stashed in `data` — exactly what that free-form field exists for — so `supertypes`/`subtypes` never need to re-resolve a position back to a symbol. */
function toTypeHierarchyItem(uri: string, symbol: IndexedSymbol, fqn: string): TypeHierarchyItem {
  return {
    name: symbol.name,
    kind: toLspSymbolKind(symbol.kind),
    uri,
    range: symbol.range,
    selectionRange: symbol.nameRange,
    data: { fqn },
  };
}

function fqnFromItem(item: TypeHierarchyItem): string | undefined {
  const data = item.data as { fqn?: string } | undefined;
  return data?.fqn;
}

/** Fase 17.6: `textDocument/prepareTypeHierarchy` — resolves whatever classlike is under the cursor, whether that's its own declaration or any reference to it (a `new`, an `extends`, a type hint, ...). */
export function createPrepareTypeHierarchyHandler(index: SymbolIndex, crossFileIndex?: CrossFileIndex) {
  return (params: TypeHierarchyPrepareParams): TypeHierarchyItem[] | null => {
    if (!crossFileIndex) return null;

    const uri = params.textDocument.uri;
    const fileIndex = index.getFileIndex(uri);
    const hit = fileIndex && index.findSymbolAtPosition(uri, params.position);
    if (!hit) return null;

    const fqn = resolveReferenceFqn(fileIndex, hit.name, hit.containerClassName);
    const resolved = resolveClasslike(index, crossFileIndex, fqn);
    return resolved ? [toTypeHierarchyItem(resolved.uri, resolved.symbol, fqn.replace(/^\\/, ""))] : null;
  };
}

/** Fase 17.6: `typeHierarchy/supertypes` — only the DIRECT `extends`/`implements` targets, not the whole ancestor chain (`isSameOrDescendantOf`/`getAllMembers` walk transitively; a type hierarchy tree expands one level at a time as the client asks for more). */
export function createSupertypesHandler(index: SymbolIndex, crossFileIndex?: CrossFileIndex) {
  return (params: TypeHierarchySupertypesParams): TypeHierarchyItem[] | null => {
    if (!crossFileIndex) return null;

    const fqn = fqnFromItem(params.item);
    const resolved = fqn ? resolveClasslike(index, crossFileIndex, fqn) : undefined;
    if (!resolved) return null;

    const items: TypeHierarchyItem[] = [];
    for (const bareName of directAncestorNames(resolved.symbol)) {
      const ancestorFqn = resolveAncestorFqn(resolved.fileIndex, resolved.symbol, bareName);
      const ancestor = resolveClasslike(index, crossFileIndex, ancestorFqn);
      if (ancestor) items.push(toTypeHierarchyItem(ancestor.uri, ancestor.symbol, ancestorFqn.replace(/^\\/, "")));
    }
    return items;
  };
}

/** Fase 17.6: `typeHierarchy/subtypes` — every indexed classlike whose own `extends`/`implements` resolves DIRECTLY to this item's FQN. A pure scan of what's already indexed (same spirit as `findCallArgumentValues`) — no on-demand PSR-4 loading needed, since a subtype can only ever be found by having already been indexed itself. */
export function createSubtypesHandler(index: SymbolIndex) {
  return (params: TypeHierarchySubtypesParams): TypeHierarchyItem[] | null => {
    const fqn = fqnFromItem(params.item);
    if (!fqn) return null;

    const items: TypeHierarchyItem[] = [];
    for (const fileIndex of index.allFileIndexes()) {
      for (const symbol of fileIndex.symbols) {
        if (symbol.containerName || !CLASSLIKE_KINDS.includes(symbol.kind)) continue;

        const isDirectChild = directAncestorNames(symbol).some(
          (bareName) => resolveAncestorFqn(fileIndex, symbol, bareName).replace(/^\\/, "") === fqn,
        );
        if (isDirectChild) {
          const candidateFqn = fqnOf(symbol.namespace ?? fileIndex.namespace, symbol.name).replace(/^\\/, "");
          items.push(toTypeHierarchyItem(fileIndex.uri, symbol, candidateFqn));
        }
      }
    }
    return items;
  };
}
