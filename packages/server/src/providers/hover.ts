import type { FrameworkPlugin, PluginContext } from "@php-code-sense/shared";
import type { Hover, HoverParams, Position } from "vscode-languageserver/node";
import type { CrossFileIndex } from "../indexer/crossFileIndex";
import { isPositionInRange, type SymbolIndex } from "../indexer/symbolIndex";
import type { IndexedSymbol } from "../indexer/walk";
import { getAllMembers } from "../types/hierarchy";
import { resolveMethodCallReceiverFqn, resolveStaticCallReceiverFqn } from "../types/propagation";

/**
 * Bug fix: a method-call (`$x->method()`) or static-call (`Foo::bar()`)
 * reference's real declared symbol, resolved the same receiver-aware way
 * Definition/SignatureHelp already do — without this, hovering such a
 * reference could only ever fall back to a same-file, name-only lookup
 * (below), which is both blind to any other file and liable to match an
 * unrelated same-named member in the current one. `undefined` when the
 * receiver can't be resolved or no matching member is found — same "no rich
 * content, not a guess" stance as everywhere else this resolution is used.
 */
function crossFileMember(
  index: SymbolIndex,
  crossFileIndex: CrossFileIndex,
  uri: string,
  position: Position,
  plugins: readonly FrameworkPlugin[],
  pluginContext: PluginContext | undefined,
): IndexedSymbol | undefined {
  const fileIndex = index.getFileIndex(uri);
  const reference = fileIndex?.references.find(
    (ref) => (ref.kind === "method-call" || ref.kind === "static-call") && isPositionInRange(position, ref.range),
  );
  if (!fileIndex || !reference) return undefined;

  const receiverFqn =
    reference.kind === "method-call"
      ? resolveMethodCallReceiverFqn(index, crossFileIndex, fileIndex, reference, plugins, pluginContext)
      : resolveStaticCallReceiverFqn(fileIndex, reference, plugins, pluginContext);
  if (!receiverFqn) return undefined;

  return getAllMembers(index, crossFileIndex, receiverFqn).find(
    (candidate) => candidate.symbol.kind === "method" && candidate.symbol.name === reference.name,
  )?.symbol;
}

/** Bug fix: appends a docblock's free-text description (if any) below the signature's own code block — matching Intelephense/PHPStorm, which show a method's prose, not just its bare signature. */
function hoverMarkdown(text: string, summary: string | undefined): string {
  const code = "```php\n" + text + "\n```";
  return summary ? `${code}\n\n${summary}` : code;
}

/**
 * Fase 1 scope: basic signature hover, same-file only. Only queries the
 * already-built SymbolIndex — never touches php-parser/AST directly.
 *
 * Fase 10: a plugin's `provideHover` is tried first (e.g. a validation rule's
 * description) — same "plugins get first refusal" pattern `definition.ts`
 * already uses. A plugin hover reuses whatever range the core found at this
 * position (a reference/declaration), if any; `undefined` when there's none,
 * which is still fine for the LSP (VSCode just doesn't highlight anything).
 *
 * Bug fix: `crossFileIndex` is optional (unset in a couple of older test
 * call-sites) — when present, a method-call/static-call reference is
 * resolved cross-file first (see `crossFileMemberSignature`), falling back
 * to the original same-file/bare-name behavior only when that can't resolve.
 */
export function createHoverHandler(
  index: SymbolIndex,
  plugins: readonly FrameworkPlugin[] = [],
  pluginContext?: PluginContext,
  crossFileIndex?: CrossFileIndex,
) {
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

    const crossFileSymbol = crossFileIndex ? crossFileMember(index, crossFileIndex, uri, params.position, plugins, pluginContext) : undefined;
    const declaration = index.findDeclaration(uri, hit.name);
    const symbol = crossFileSymbol ?? declaration;
    const text = symbol?.signature ?? hit.name;

    return {
      contents: { kind: "markdown", value: hoverMarkdown(text, symbol?.docBlock?.summary) },
      range: hit.range,
    };
  };
}
