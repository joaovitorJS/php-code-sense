import type { FrameworkPlugin, PluginContext } from "@php-code-sense/shared";
import type { Hover, HoverParams, Position } from "vscode-languageserver/node";
import type { CrossFileIndex } from "../indexer/crossFileIndex";
import { isPositionInRange, type FileIndex, type SymbolIndex } from "../indexer/symbolIndex";
import type { IndexedSymbol, ReferenceEntry } from "../indexer/walk";
import { formatType } from "../types/phpType";
import { getAllMembers } from "../types/hierarchy";
import { inferVariableTypeAtPosition, resolveMethodCallReceiverFqn, resolveStaticCallReceiverFqn } from "../types/propagation";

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
  fileIndex: FileIndex,
  reference: ReferenceEntry,
  plugins: readonly FrameworkPlugin[],
  pluginContext: PluginContext | undefined,
): IndexedSymbol | undefined {
  const receiverFqn =
    reference.kind === "method-call"
      ? resolveMethodCallReceiverFqn(index, crossFileIndex, fileIndex, reference, plugins, pluginContext)
      : resolveStaticCallReceiverFqn(fileIndex, reference, plugins, pluginContext);
  if (!receiverFqn) return undefined;

  return getAllMembers(index, crossFileIndex, receiverFqn).find(
    (candidate) => candidate.symbol.kind === "method" && candidate.symbol.name === reference.name,
  )?.symbol;
}

/**
 * Bug fix: a plain variable reference (`$address` used inside a method body,
 * not the `->`/`::` cases above) never showed a type at all — hovering it
 * fell straight through to the same-file/bare-name fallback below, which
 * never matches a variable (only classes/functions/methods are indexed as
 * top-level symbols). Resolves via the same `inferVariableTypeAtPosition`
 * every other provider already uses (assignments, type guards, and — since
 * this variable is quite possibly a parameter with no assignment at all —
 * the enclosing function's own declared parameter types). Rendered as a
 * phpDoc-style tag: `@param` when this exact name is one of the enclosing
 * function's parameters (regardless of whether it's since been reassigned —
 * a minor, accepted imprecision, same "good enough, don't over-engineer"
 * standard as elsewhere in this codebase), `@var` for an ordinary local.
 */
function variableHoverText(
  symbolIndex: SymbolIndex,
  crossFileIndex: CrossFileIndex,
  fileIndex: FileIndex,
  reference: ReferenceEntry,
  position: Position,
  plugins: readonly FrameworkPlugin[],
  pluginContext: PluginContext | undefined,
): string | undefined {
  const type = inferVariableTypeAtPosition(
    symbolIndex,
    crossFileIndex,
    fileIndex,
    reference.name,
    position,
    reference.containerClassName,
    0,
    plugins,
    pluginContext,
  );
  if (!type) return undefined;

  const enclosingFn = symbolIndex.findEnclosingFunctionSymbol(fileIndex.uri, position);
  const isParameter = enclosingFn?.parameters?.some((parameter) => parameter.name === reference.name) ?? false;
  const tag = isParameter ? "@param" : "@var";
  return `${tag} ${formatType(type)} $${reference.name}`;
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

    const fileIndex = index.getFileIndex(uri);
    const reference = fileIndex?.references.find((ref) => isPositionInRange(params.position, ref.range));

    let symbol: IndexedSymbol | undefined;
    let variableTypeText: string | undefined;

    if (crossFileIndex && fileIndex && (reference?.kind === "method-call" || reference?.kind === "static-call")) {
      symbol = crossFileMember(index, crossFileIndex, fileIndex, reference, plugins, pluginContext);
    } else if (crossFileIndex && fileIndex && reference?.kind === "variable") {
      variableTypeText = variableHoverText(index, crossFileIndex, fileIndex, reference, params.position, plugins, pluginContext);
    }

    const declaration = index.findDeclaration(uri, hit.name);
    symbol ??= declaration;
    const text = variableTypeText ?? symbol?.signature ?? hit.name;

    return {
      contents: { kind: "markdown", value: hoverMarkdown(text, variableTypeText ? undefined : symbol?.docBlock?.summary) },
      range: hit.range,
    };
  };
}
