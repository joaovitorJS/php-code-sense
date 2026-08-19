import type { PluginContext, SymbolLocation } from "@php-code-sense/shared";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Location } from "vscode-languageserver/node";
import { classNameOf, findSymbolByFqn, type CrossFileIndex } from "./indexer/crossFileIndex";
import { resolveBareNameFqn } from "./indexer/nameResolution";
import type { SymbolIndex } from "./indexer/symbolIndex";
import { isSameOrDescendantOf } from "./types/hierarchy";

/**
 * Fase 4: the read-only view of the core Symbol Table a `FrameworkPlugin` gets
 * — built from the same `SymbolIndex`/`CrossFileIndex` every core provider
 * already queries, just narrowed to what `packages/shared`'s `PluginContext`
 * exposes. No new query mechanism (CLAUDE.md §3) — this is a thin façade.
 */
export function createPluginContext(symbolIndex: SymbolIndex, crossFileIndex: CrossFileIndex): PluginContext {
  return {
    findClassLocation(fqn: string): Location | undefined {
      const found = findSymbolByFqn(symbolIndex, fqn);
      return found ? { uri: found.uri, range: found.symbol.nameRange } : undefined;
    },

    isSameOrDescendantOf(fqn: string, ancestorFqn: string): boolean {
      return isSameOrDescendantOf(symbolIndex, crossFileIndex, fqn, ancestorFqn);
    },

    getSuperclassFqn(fqn: string): string | undefined {
      const found = findSymbolByFqn(symbolIndex, fqn);
      if (found?.symbol.kind !== "class" || !found.symbol.extends) return undefined;

      const fileIndex = symbolIndex.getFileIndex(found.uri);
      if (!fileIndex) return undefined;

      const namespace = found.symbol.namespace ?? fileIndex.namespace;
      return resolveBareNameFqn({ namespace, imports: fileIndex.imports }, found.symbol.extends);
    },

    getPropertyStringArrayValues(fqn: string, propertyName: string): string[] | undefined {
      const found = findSymbolByFqn(symbolIndex, fqn);
      if (!found) return undefined;

      const fileIndex = symbolIndex.getFileIndex(found.uri);
      const containerShortName = classNameOf(fqn.replace(/^\\/, ""));
      const property = fileIndex?.symbols.find(
        (symbol) => symbol.kind === "property" && symbol.containerName === containerShortName && symbol.name === propertyName,
      );
      return property?.arrayLiteralValues;
    },

    findCallArgumentReferences(functionName: string, value: string): SymbolLocation[] {
      return symbolIndex
        .findCallArgumentReferences(functionName, value)
        .map((hit) => ({ uri: hit.uri, line: hit.range.start.line, character: hit.range.start.character }));
    },

    resolveWorkspaceFile(relativePath: string): SymbolLocation | undefined {
      const filePath = join(crossFileIndex.getRootPath(), relativePath);
      if (!existsSync(filePath)) return undefined;
      return { uri: pathToFileURL(filePath).href, line: 0, character: 0 };
    },
  };
}
