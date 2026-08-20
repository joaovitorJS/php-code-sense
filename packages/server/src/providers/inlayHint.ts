import type { FrameworkPlugin, PluginContext } from "@php-code-sense/shared";
import { InlayHintKind, type InlayHint, type InlayHintParams } from "vscode-languageserver/node";
import type { CrossFileIndex } from "../indexer/crossFileIndex";
import { isPositionInRange, type SymbolIndex } from "../indexer/symbolIndex";
import { formatType } from "../types/phpType";
import { inferVariableTypeAtPosition } from "../types/propagation";
import { resolveTargetSymbol } from "./signatureHelp";

/**
 * Fase 12: two kinds of hint, both reusing existing resolution rather than
 * inferring anything new.
 *
 * - Variable type, right after `$name` (`AssignmentEntry.variableRange`,
 *   added alongside this feature specifically so the hint doesn't land at
 *   the end of the whole statement) — skipped for a `new Post()` RHS, since
 *   the type is already visible right there (same convention TypeScript's
 *   own inlay hints use).
 * - Parameter name before each call argument, via the exact same
 *   `resolveTargetSymbol` `signatureHelp.ts` already uses to figure out
 *   which real declared symbol a call site resolves to.
 *
 * Both are filtered to `params.range` — the client only asks for what's in
 * (or near) the current viewport, not the whole file.
 */
export function createInlayHintHandler(
  symbolIndex: SymbolIndex,
  crossFileIndex?: CrossFileIndex,
  plugins: readonly FrameworkPlugin[] = [],
  pluginContext?: PluginContext,
) {
  return (params: InlayHintParams): InlayHint[] => {
    if (!crossFileIndex) return [];
    const fileIndex = symbolIndex.getFileIndex(params.textDocument.uri);
    if (!fileIndex) return [];

    const hints: InlayHint[] = [];

    for (const assignment of fileIndex.assignments) {
      if (assignment.source.kind === "new") continue;
      if (!isPositionInRange(assignment.variableRange.end, params.range)) continue;

      const type = inferVariableTypeAtPosition(
        symbolIndex,
        crossFileIndex,
        fileIndex,
        assignment.variableName,
        assignment.range.end,
        assignment.containerClassName,
        0,
        plugins,
        pluginContext,
      );
      if (!type) continue;

      hints.push({ position: assignment.variableRange.end, label: `: ${formatType(type)}`, kind: InlayHintKind.Type });
    }

    for (const site of fileIndex.callSites) {
      if (!isPositionInRange(site.range.start, params.range)) continue;
      const symbol = resolveTargetSymbol(symbolIndex, crossFileIndex, fileIndex, site, plugins, pluginContext);
      if (!symbol?.parameters) continue;

      site.argumentRanges.forEach((argumentRange, index) => {
        const parameter = symbol.parameters?.[index];
        if (!parameter) return;
        hints.push({ position: argumentRange.start, label: `${parameter.name}:`, kind: InlayHintKind.Parameter, paddingRight: true });
      });
    }

    return hints;
  };
}
