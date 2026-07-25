import type { Hover, HoverParams } from "vscode-languageserver/node";
import type { SymbolIndex } from "../indexer/symbolIndex";

/**
 * Fase 1 scope: basic signature hover, same-file only. Only queries the
 * already-built SymbolIndex — never touches php-parser/AST directly.
 */
export function createHoverHandler(index: SymbolIndex) {
  return (params: HoverParams): Hover | undefined => {
    const uri = params.textDocument.uri;
    const hit = index.findSymbolAtPosition(uri, params.position);
    if (!hit) return undefined;

    const declaration = index.findDeclaration(uri, hit.name);
    const text = declaration?.signature ?? hit.name;

    return {
      contents: { kind: "markdown", value: "```php\n" + text + "\n```" },
      range: hit.range,
    };
  };
}
