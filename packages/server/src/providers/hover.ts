import type { FrameworkPlugin, PluginContext } from "@php-code-sense/shared";
import type { Hover, HoverParams } from "vscode-languageserver/node";
import type { SymbolIndex } from "../indexer/symbolIndex";

/**
 * Fase 1 scope: basic signature hover, same-file only. Only queries the
 * already-built SymbolIndex — never touches php-parser/AST directly.
 *
 * Fase 10: a plugin's `provideHover` is tried first (e.g. a validation rule's
 * description) — same "plugins get first refusal" pattern `definition.ts`
 * already uses. A plugin hover reuses whatever range the core found at this
 * position (a reference/declaration), if any; `undefined` when there's none,
 * which is still fine for the LSP (VSCode just doesn't highlight anything).
 */
export function createHoverHandler(index: SymbolIndex, plugins: readonly FrameworkPlugin[] = [], pluginContext?: PluginContext) {
  return (params: HoverParams): Hover | undefined => {
    const uri = params.textDocument.uri;
    const hit = index.findSymbolAtPosition(uri, params.position);

    if (pluginContext) {
      for (const plugin of plugins) {
        const fromPlugin = plugin.provideHover?.(uri, params.position, pluginContext);
        if (fromPlugin) return { contents: { kind: "markdown", value: fromPlugin.contents }, range: hit?.range };
      }
    }

    if (!hit) return undefined;

    const declaration = index.findDeclaration(uri, hit.name);
    const text = declaration?.signature ?? hit.name;

    return {
      contents: { kind: "markdown", value: "```php\n" + text + "\n```" },
      range: hit.range,
    };
  };
}
