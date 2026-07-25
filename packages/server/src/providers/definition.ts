import type { DefinitionParams, Location } from "vscode-languageserver/node";
import type { SymbolIndex } from "../indexer/symbolIndex";

/**
 * Fase 1 scope: same-file only. Never touches php-parser/AST directly — only
 * queries the already-built SymbolIndex, per CLAUDE.md's provider constraint.
 */
export function createDefinitionHandler(index: SymbolIndex) {
  return (params: DefinitionParams): Location | undefined => {
    const uri = params.textDocument.uri;
    const hit = index.findSymbolAtPosition(uri, params.position);
    if (!hit) return undefined;

    const declaration = index.findDeclaration(uri, hit.name);
    if (!declaration) return undefined;

    return { uri, range: declaration.nameRange };
  };
}
