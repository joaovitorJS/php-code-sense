import type { DefinitionParams, Location } from "vscode-languageserver/node";
import { classNameOf, resolveReferenceFqn, type CrossFileIndex } from "../indexer/crossFileIndex";
import type { SymbolIndex } from "../indexer/symbolIndex";

function resolveCrossFile(
  index: SymbolIndex,
  crossFileIndex: CrossFileIndex | undefined,
  uri: string,
  name: string,
  containerClassName: string | undefined,
): Location | undefined {
  if (!crossFileIndex) return undefined;

  const fileIndex = index.getFileIndex(uri);
  if (!fileIndex) return undefined;

  const fqn = resolveReferenceFqn(fileIndex, name, containerClassName);
  const targetUri = crossFileIndex.findDeclarationUri(fqn);
  if (!targetUri) return undefined;

  const className = classNameOf(fqn);
  if (!className) return undefined;

  const declaration = index.findDeclaration(targetUri, className, "class");
  if (!declaration) return undefined;

  return { uri: targetUri, range: declaration.nameRange };
}

/**
 * Fase 2.5: same-file lookup first (Fase 1 behavior). If that fails, resolve
 * the reference to a FQN via the file's namespace/use table and consult the
 * cross-file index. Still only queries already-built indexes, never touches
 * php-parser/AST directly, per CLAUDE.md's provider constraint.
 */
export function createDefinitionHandler(index: SymbolIndex, crossFileIndex?: CrossFileIndex) {
  return (params: DefinitionParams): Location | undefined => {
    const uri = params.textDocument.uri;
    const hit = index.findSymbolAtPosition(uri, params.position);
    if (!hit) return undefined;

    const sameFileDeclaration = index.findDeclaration(uri, hit.name);
    if (sameFileDeclaration) return { uri, range: sameFileDeclaration.nameRange };

    return resolveCrossFile(index, crossFileIndex, uri, hit.name, hit.containerClassName);
  };
}
