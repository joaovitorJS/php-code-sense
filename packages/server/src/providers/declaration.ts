import type { FrameworkPlugin, PluginContext } from "@php-code-sense/shared";
import type { DeclarationParams, Location, Position } from "vscode-languageserver/node";
import type { CrossFileIndex } from "../indexer/crossFileIndex";
import { isPositionInRange, type SymbolIndex } from "../indexer/symbolIndex";
import type { AssignmentEntry } from "../indexer/walk";
import { createDefinitionHandler } from "./definition";

function isBefore(a: Position, b: Position): boolean {
  return a.line < b.line || (a.line === b.line && a.character < b.character);
}

/**
 * Fase 17.5: `textDocument/declaration` — PHP has no header/implementation
 * split the way C/C++ does, so for classes/functions/constants "declaration"
 * and "definition" are the exact same location; this delegates straight to
 * `createDefinitionHandler` for those (real PHP tooling, e.g. PhpStorm,
 * treats the two as one action too). The one place PHP genuinely has a
 * distinct "initial declaration" concept `definition.ts` doesn't already
 * cover is a local variable: its *first* assignment within the enclosing
 * function/method — same scope-by-range pattern `rename.ts`'s `variable`
 * target already uses (`findEnclosingFunctionSymbol`), just picking the
 * earliest position instead of collecting every occurrence.
 *
 * Gap accepted, documented: a parameter that's never reassigned has no
 * navigable "declaration" here — `TypedParameter` (Fase 3.7) keeps only
 * `name`/`type`, no range for its own token in the signature, so there's no
 * position to jump to even though it's the true first declaration. Adding
 * that would need a new indexer capture, the same kind of call already made
 * in Fase 17.4 for property access. `$this` falls into the same case (never
 * assigned) and simply doesn't resolve, needing no special-casing. A
 * method-call reference (`$x->method()`) gets exactly the same
 * (non-)treatment `definition.ts` already gives it today — not a new gap.
 */
export function createDeclarationHandler(
  index: SymbolIndex,
  crossFileIndex?: CrossFileIndex,
  plugins: readonly FrameworkPlugin[] = [],
  pluginContext?: PluginContext,
) {
  const definitionHandler = createDefinitionHandler(index, crossFileIndex, plugins, pluginContext);

  return (params: DeclarationParams): Location | undefined => {
    const uri = params.textDocument.uri;
    const fileIndex = index.getFileIndex(uri);
    const reference = fileIndex?.references.find((ref) => ref.kind === "variable" && isPositionInRange(params.position, ref.range));

    if (reference) {
      const scopeRange = index.findEnclosingFunctionSymbol(uri, params.position)?.range;
      let first: AssignmentEntry | undefined;
      for (const assignment of fileIndex!.assignments) {
        if (assignment.variableName !== reference.name) continue;
        if (scopeRange && !isPositionInRange(assignment.variableRange.start, scopeRange)) continue;
        if (!first || isBefore(assignment.variableRange.start, first.variableRange.start)) first = assignment;
      }
      return first ? { uri, range: first.variableRange } : undefined;
    }

    return definitionHandler(params);
  };
}
