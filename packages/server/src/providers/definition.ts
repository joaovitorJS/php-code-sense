import type { FrameworkPlugin, PluginContext } from "@php-code-sense/shared";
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
 *
 * Fase 4: registered plugins get first refusal, *before* any of that — a
 * Laravel Facade reference (`Route::`) would otherwise resolve "successfully"
 * to the facade class itself (if it's indexed at all) rather than the real
 * class it forwards to, so the core resolution needs to be overridable, not
 * just a fallback for when it comes up empty.
 */
export function createDefinitionHandler(
  index: SymbolIndex,
  crossFileIndex?: CrossFileIndex,
  plugins: readonly FrameworkPlugin[] = [],
  pluginContext?: PluginContext,
) {
  return (params: DefinitionParams): Location | undefined => {
    const uri = params.textDocument.uri;
    const hit = index.findSymbolAtPosition(uri, params.position);
    if (!hit) return undefined;

    if (pluginContext) {
      const from = { uri, line: params.position.line, character: params.position.character };

      if (hit.callFunctionName) {
        // A string-literal call argument (`route('posts.show')`) isn't a class/function
        // name — only a plugin's dedicated hook can make sense of it, and there's no
        // sensible core fallback to try if no plugin recognizes the calling function.
        const reference = { functionName: hit.callFunctionName, argumentIndex: hit.callArgumentIndex ?? 0, value: hit.name };
        for (const plugin of plugins) {
          const fromPlugin = plugin.resolveMagicString?.(reference, from, pluginContext);
          if (fromPlugin) return fromPlugin;
        }
        return undefined;
      }

      for (const plugin of plugins) {
        const fromPlugin = plugin.resolveSymbol?.(hit.name, from, pluginContext) ?? plugin.provideDefinition?.(uri, params.position, pluginContext);
        if (fromPlugin) return fromPlugin;
      }
    }

    const sameFileDeclaration = index.findDeclaration(uri, hit.name);
    if (sameFileDeclaration) return { uri, range: sameFileDeclaration.nameRange };

    return resolveCrossFile(index, crossFileIndex, uri, hit.name, hit.containerClassName);
  };
}
