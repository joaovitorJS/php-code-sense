import type { PrepareRenameParams, Range, RenameParams, TextEdit, WorkspaceEdit } from "vscode-languageserver/node";
import { classNameOf, findIndexedDeclarationUri, resolveReferenceFqn } from "../indexer/crossFileIndex";
import type { SymbolIndex } from "../indexer/symbolIndex";
import type { SymbolKind } from "../indexer/walk";

const CLASSLIKE_KINDS: SymbolKind[] = ["class", "interface", "trait", "enum"];

/**
 * Fase 7.3: workspace-wide, safe rename — reuses the exact same FQN-based
 * cross-file matching `references.ts` (Fase 2.6) already proved out, just
 * turning each matching location into a `TextEdit` instead of a `Location`.
 *
 * Deliberately scoped to classes/interfaces/traits/enums only: a function or
 * method rename would need call-site resolution across every possible
 * receiver type, and a variable rename would need real per-function scope
 * tracking (not just "same file") to avoid touching an unrelated variable
 * that happens to share a name — neither exists today. `findIndexedDeclarationUri`
 * only ever matches a classlike symbol, so anything else naturally reports as
 * "not renameable" here rather than attempting an unsafe partial rename.
 */
function renameableFqn(index: SymbolIndex, uri: string, position: { line: number; character: number }): string | undefined {
  const hit = index.findSymbolAtPosition(uri, position);
  if (!hit || hit.callFunctionName) return undefined;

  const fileIndex = index.getFileIndex(uri);
  if (!fileIndex) return undefined;

  const fqn = resolveReferenceFqn(fileIndex, hit.name, hit.containerClassName);
  return findIndexedDeclarationUri(index, fqn) ? fqn : undefined;
}

export function createPrepareRenameHandler(index: SymbolIndex) {
  return (params: PrepareRenameParams): { range: Range; placeholder: string } | undefined => {
    const uri = params.textDocument.uri;
    if (!renameableFqn(index, uri, params.position)) return undefined;

    const hit = index.findSymbolAtPosition(uri, params.position);
    return hit ? { range: hit.range, placeholder: hit.name } : undefined;
  };
}

export function createRenameHandler(index: SymbolIndex) {
  return (params: RenameParams): WorkspaceEdit | undefined => {
    const uri = params.textDocument.uri;
    const fqn = renameableFqn(index, uri, params.position);
    if (!fqn) return undefined;

    const changes: Record<string, TextEdit[]> = {};
    const addEdit = (editUri: string, range: Range): void => {
      (changes[editUri] ??= []).push({ range, newText: params.newName });
    };

    for (const candidate of index.allFileIndexes()) {
      for (const reference of candidate.references) {
        if (resolveReferenceFqn(candidate, reference.name, reference.containerClassName) === fqn) {
          addEdit(candidate.uri, reference.range);
        }
      }
    }

    const declarationUri = findIndexedDeclarationUri(index, fqn);
    const className = declarationUri ? classNameOf(fqn) : undefined;
    // Tried across every classlike kind, not just "class" — `fqn` could just as
    // well name an interface/trait/enum, and `findDeclaration` needs the right
    // one to find its own declaration site (not just its usages).
    const declaration =
      declarationUri && className
        ? CLASSLIKE_KINDS.map((kind) => index.findDeclaration(declarationUri, className, kind)).find(Boolean)
        : undefined;
    if (declarationUri && declaration) addEdit(declarationUri, declaration.nameRange);

    return { changes };
  };
}
