import type { FrameworkPlugin, PluginContext } from "@php-code-sense/shared";
import { InlayHintKind, type InlayHint, type InlayHintParams } from "vscode-languageserver/node";
import type { CrossFileIndex } from "../indexer/crossFileIndex";
import { isPositionInRange, type SymbolIndex } from "../indexer/symbolIndex";
import { resolveTargetSymbol } from "./signatureHelp";

/**
 * Fase 12: parameter name before each call argument, via the exact same
 * `resolveTargetSymbol` `signatureHelp.ts` already uses to figure out which
 * real declared symbol a call site resolves to. Filtered to `params.range` —
 * the client only asks for what's in (or near) the current viewport, not the
 * whole file.
 *
 * Bug fix: an assigned variable's inferred type used to *also* get an inline
 * hint right after its own name (`$address: Address`) — removed on request:
 * hover already shows the same type (`@var Address $address`, since the
 * variable-hover feature shipped), and the inline version was noisy enough
 * in practice that the user asked for it to only ever show on hover.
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
