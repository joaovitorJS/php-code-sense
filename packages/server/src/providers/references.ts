import type { Location, ReferenceParams } from "vscode-languageserver/node";
import { classNameOf, findIndexedDeclarationUri, resolveReferenceFqn } from "../indexer/crossFileIndex";
import type { SymbolIndex } from "../indexer/symbolIndex";

/**
 * Fase 2.6: resolves the cursor position — a declaration or a reference,
 * either works, since `resolveReferenceFqn` (2.5) treats a class's own name
 * as "relative to this file's namespace" the same way it treats any other
 * unimported reference — to a FQN, then scans every indexed file's
 * references for anything resolving to that same FQN.
 */
export function createReferencesHandler(index: SymbolIndex) {
  return (params: ReferenceParams): Location[] | undefined => {
    const uri = params.textDocument.uri;
    const hit = index.findSymbolAtPosition(uri, params.position);
    if (!hit) return undefined;

    const fileIndex = index.getFileIndex(uri);
    if (!fileIndex) return undefined;

    const fqn = resolveReferenceFqn(fileIndex, hit.name, hit.containerClassName);
    const locations: Location[] = [];

    for (const candidate of index.allFileIndexes()) {
      for (const reference of candidate.references) {
        if (resolveReferenceFqn(candidate, reference.name, reference.containerClassName) === fqn) {
          locations.push({ uri: candidate.uri, range: reference.range });
        }
      }
    }

    if (params.context.includeDeclaration) {
      const declarationUri = findIndexedDeclarationUri(index, fqn);
      const className = declarationUri ? classNameOf(fqn) : undefined;
      const declaration = declarationUri && className ? index.findDeclaration(declarationUri, className, "class") : undefined;
      if (declarationUri && declaration) locations.push({ uri: declarationUri, range: declaration.nameRange });
    }

    return locations;
  };
}
