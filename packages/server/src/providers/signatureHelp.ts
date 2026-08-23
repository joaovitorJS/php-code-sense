import type { FrameworkPlugin, PluginContext } from "@php-code-sense/shared";
import type { Position, SignatureHelp, SignatureHelpParams } from "vscode-languageserver/node";
import { findSymbolByFqn, resolveReferenceFqn, type CrossFileIndex } from "../indexer/crossFileIndex";
import type { FileIndex, SymbolIndex } from "../indexer/symbolIndex";
import type { CallSiteEntry, IndexedSymbol } from "../indexer/walk";
import { getAllMembers } from "../types/hierarchy";
import { redirectStaticReceiverFqn } from "../types/inference";
import { formatType } from "../types/phpType";
import { receiverClassFqn } from "../types/propagation";

function isBeforeOrAt(a: Position, b: Position): boolean {
  return a.line < b.line || (a.line === b.line && a.character <= b.character);
}

function isPositionInRange(position: Position, range: { start: Position; end: Position }): boolean {
  return isBeforeOrAt(range.start, position) && isBeforeOrAt(position, range.end);
}

/** Linear offset, big enough that no realistic line has more characters than this — lets range "size" (for picking the innermost containing call site) reduce to plain subtraction. */
function linearOffset(position: Position): number {
  return position.line * 1_000_000 + position.character;
}

function rangeSize(range: { start: Position; end: Position }): number {
  return linearOffset(range.end) - linearOffset(range.start);
}

/** The call site the cursor is inside, preferring the innermost one — nested calls (`foo(bar($x))`) naturally produce nested ranges, so "smallest containing range" is exactly "innermost". */
function findCallSiteAtPosition(fileIndex: FileIndex, position: Position): CallSiteEntry | undefined {
  const containing = fileIndex.callSites.filter((site) => isPositionInRange(position, site.range));
  return containing.sort((a, b) => rangeSize(a.range) - rangeSize(b.range))[0];
}

function activeParameterIndex(site: CallSiteEntry, position: Position): number {
  return site.argumentRanges.filter((range) => isBeforeOrAt(range.end, position)).length;
}

/** Fase 12: exported so `inlayHint.ts` can reuse the exact same "what does this call site actually call" resolution for parameter-name hints, instead of duplicating it. */
export function resolveTargetSymbol(
  symbolIndex: SymbolIndex,
  crossFileIndex: CrossFileIndex,
  fileIndex: FileIndex,
  site: CallSiteEntry,
  plugins: readonly FrameworkPlugin[],
  pluginContext: PluginContext | undefined,
): IndexedSymbol | undefined {
  if (site.kind === "call") {
    const fqn = resolveReferenceFqn(fileIndex, site.calleeName, site.containerClassName);
    const found = findSymbolByFqn(symbolIndex, fqn);
    return found?.symbol.kind === "function" ? found.symbol : undefined;
  }

  if (site.kind === "new") {
    const fqn = resolveReferenceFqn(fileIndex, site.calleeName, site.containerClassName);
    return getAllMembers(symbolIndex, crossFileIndex, fqn).find(
      (member) => member.symbol.kind === "method" && member.symbol.name === "__construct",
    )?.symbol;
  }

  if (site.kind === "static-call" && site.receiverClassName) {
    const fqn = resolveReferenceFqn(fileIndex, site.receiverClassName, site.containerClassName);
    const effectiveFqn = redirectStaticReceiverFqn(fqn, plugins, pluginContext);
    return getAllMembers(symbolIndex, crossFileIndex, effectiveFqn).find(
      (member) => member.symbol.kind === "method" && member.symbol.name === site.calleeName,
    )?.symbol;
  }

  if (site.kind === "method-call" && site.receiverVariableName) {
    const receiverFqn = receiverClassFqn(
      symbolIndex,
      crossFileIndex,
      fileIndex,
      site.receiverVariableName,
      site.range.start,
      site.containerClassName,
      plugins,
      pluginContext,
    );
    if (!receiverFqn) return undefined;
    return getAllMembers(symbolIndex, crossFileIndex, receiverFqn).find(
      (member) => member.symbol.kind === "method" && member.symbol.name === site.calleeName,
    )?.symbol;
  }

  return undefined;
}

/**
 * Fase 9.3: parameter hints while typing a call. `resolveTargetSymbol` only
 * ever resolves a *real declared* `IndexedSymbol` (needed for its own
 * `parameters`/`signature`) — a plugin's purely-virtual method (Fase 10's
 * Eloquent relations/query-builder table, which carries no parameter info)
 * won't get signature help this way, only real methods. `plugins`/
 * `pluginContext` are still threaded through to `receiverClassFqn` so a
 * receiver whose *type* only resolves via a plugin (e.g. `$post->author`, a
 * `belongsTo` relation) still lets signature help reach a real method one
 * hop further in (`$post->author->save(...)`).
 */
export function createSignatureHelpHandler(
  symbolIndex: SymbolIndex,
  crossFileIndex?: CrossFileIndex,
  plugins: readonly FrameworkPlugin[] = [],
  pluginContext?: PluginContext,
) {
  return (params: SignatureHelpParams): SignatureHelp | undefined => {
    if (!crossFileIndex) return undefined;

    const fileIndex = symbolIndex.getFileIndex(params.textDocument.uri);
    if (!fileIndex) return undefined;

    const site = findCallSiteAtPosition(fileIndex, params.position);
    if (!site) return undefined;

    const symbol = resolveTargetSymbol(symbolIndex, crossFileIndex, fileIndex, site, plugins, pluginContext);
    if (!symbol?.signature) return undefined;

    return {
      signatures: [
        {
          label: symbol.signature,
          parameters: symbol.parameters?.map((parameter) => ({
            label: parameter.type ? `${formatType(parameter.type)} $${parameter.name}` : `$${parameter.name}`,
          })),
        },
      ],
      activeSignature: 0,
      activeParameter: activeParameterIndex(site, params.position),
    };
  };
}
