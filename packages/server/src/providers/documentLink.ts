import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { DocumentLink, DocumentLinkParams } from "vscode-languageserver/node";
import { resolveReferenceFqn, type CrossFileIndex } from "../indexer/crossFileIndex";
import type { SymbolIndex } from "../indexer/symbolIndex";

/** `require`/`include`(`_once`) targets are captured relative to nothing in particular — resolve them the same way PHP itself would for a relative path: relative to the including file's own directory. `undefined` when the resolved path doesn't exist on disk (a dynamic prefix we can't evaluate, a typo, ...). */
function resolveIncludeTarget(fileUri: string, literalPath: string): string | undefined {
  try {
    const resolved = resolve(dirname(fileURLToPath(fileUri)), literalPath);
    return existsSync(resolved) ? pathToFileURL(resolved).href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Fase 12: two sources of link, neither needing new indexing beyond what
 * Fase 12 already added elsewhere.
 *
 * - `require`/`include`(`_once`) with a plain string-literal target —
 *   captured as a `"include-path"` reference in `walk.ts`; only linked when
 *   the resolved path actually exists on disk.
 * - `@see` docblock tags — captured in `docblock.ts` (with a `range` only
 *   when the comment's own position was known), resolved to a class the same
 *   way any other class reference in the project is: `resolveReferenceFqn` +
 *   `crossFileIndex.findDeclarationUri`.
 */
export function createDocumentLinkHandler(symbolIndex: SymbolIndex, crossFileIndex?: CrossFileIndex) {
  return (params: DocumentLinkParams): DocumentLink[] => {
    const fileIndex = symbolIndex.getFileIndex(params.textDocument.uri);
    if (!fileIndex) return [];

    const links: DocumentLink[] = [];

    for (const reference of fileIndex.references) {
      if (reference.kind !== "include-path") continue;
      const target = resolveIncludeTarget(fileIndex.uri, reference.name);
      if (target) links.push({ range: reference.range, target });
    }

    if (crossFileIndex) {
      for (const symbol of fileIndex.symbols) {
        for (const see of symbol.docBlock?.see ?? []) {
          if (!see.range) continue;
          const fqn = resolveReferenceFqn(fileIndex, see.target, symbol.containerName);
          const targetUri = crossFileIndex.findDeclarationUri(fqn);
          if (targetUri) links.push({ range: see.range, target: targetUri });
        }
      }
    }

    return links;
  };
}
