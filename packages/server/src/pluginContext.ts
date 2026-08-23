import type { PluginContext, SymbolLocation } from "@php-code-sense/shared";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Location, Position } from "vscode-languageserver/node";
import { classNameOf, findSymbolByFqn, resolveReferenceFqn, type CrossFileIndex } from "./indexer/crossFileIndex";
import { resolveBareNameFqn } from "./indexer/nameResolution";
import type { SymbolIndex } from "./indexer/symbolIndex";
import { isSameOrDescendantOf } from "./types/hierarchy";

/** Reads straight from disk — the default when no editor-buffer-aware accessor is supplied (e.g. in tests, or outside a running server). */
function readDocumentTextFromDisk(uri: string): string | undefined {
  try {
    return readFileSync(fileURLToPath(uri), "utf8");
  } catch {
    return undefined;
  }
}

/**
 * Fase 4: the read-only view of the core Symbol Table a `FrameworkPlugin` gets
 * — built from the same `SymbolIndex`/`CrossFileIndex` every core provider
 * already queries, just narrowed to what `packages/shared`'s `PluginContext`
 * exposes. No new query mechanism (CLAUDE.md §3) — this is a thin façade.
 */
export function createPluginContext(
  symbolIndex: SymbolIndex,
  crossFileIndex: CrossFileIndex,
  readDocumentText: (uri: string) => string | undefined = readDocumentTextFromDisk,
): PluginContext {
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

    getCallDataKeys(functionName: string, firstArgumentValue: string): string[] {
      return symbolIndex.getCallDataKeys(functionName, firstArgumentValue);
    },

    getDocumentText(uri: string): string | undefined {
      return readDocumentText(uri);
    },

    relativePathOf(uri: string): string | undefined {
      let filePath: string;
      try {
        filePath = fileURLToPath(uri);
      } catch {
        return undefined;
      }
      const rel = relative(crossFileIndex.getRootPath(), filePath);
      if (rel.startsWith("..")) return undefined;
      return rel.split(sep).join("/");
    },

    findEnclosingMethodName(uri: string, position: Position): string | undefined {
      return symbolIndex.findEnclosingFunctionSymbol(uri, position)?.name;
    },

    getOwnMethodNames(fqn: string): string[] {
      const declarationUri = crossFileIndex.findDeclarationUri(fqn);
      const fileIndex = declarationUri ? symbolIndex.getFileIndex(declarationUri) : undefined;
      if (!fileIndex) return [];

      const containerShortName = classNameOf(fqn.replace(/^\\/, ""));
      return fileIndex.symbols
        .filter((symbol) => symbol.kind === "method" && symbol.containerName === containerShortName)
        .map((symbol) => symbol.name);
    },

    getMethodReturnCall(fqn: string, methodName: string): { calleeMethodName: string; firstArgumentClassName?: string } | undefined {
      const declarationUri = crossFileIndex.findDeclarationUri(fqn);
      const fileIndex = declarationUri ? symbolIndex.getFileIndex(declarationUri) : undefined;
      if (!fileIndex) return undefined;

      const containerShortName = classNameOf(fqn.replace(/^\\/, ""));
      const method = fileIndex.symbols.find(
        (symbol) => symbol.kind === "method" && symbol.containerName === containerShortName && symbol.name === methodName,
      );

      const returnExpression = method?.returnExpression;
      if (!returnExpression || returnExpression.kind !== "methodCall") return undefined;
      if (returnExpression.on.kind !== "variable" || returnExpression.on.variableName !== "this") return undefined;

      return {
        calleeMethodName: returnExpression.methodName,
        // Fase 11: resolved to a full FQN (via the *declaring* file's own
        // namespace/imports) rather than left as the bare `X::class` token —
        // a plugin's `VirtualMember.type` needs a real, indexable FQN to chain
        // through, not just whatever short name the source happened to write.
        firstArgumentClassName: returnExpression.firstArgumentClassName
          ? resolveReferenceFqn(fileIndex, returnExpression.firstArgumentClassName)
          : undefined,
      };
    },

    getMethodReturnClassConstant(fqn: string, methodName: string): string | undefined {
      const declarationUri = crossFileIndex.findDeclarationUri(fqn);
      const fileIndex = declarationUri ? symbolIndex.getFileIndex(declarationUri) : undefined;
      if (!fileIndex) return undefined;

      const containerShortName = classNameOf(fqn.replace(/^\\/, ""));
      const method = fileIndex.symbols.find(
        (symbol) => symbol.kind === "method" && symbol.containerName === containerShortName && symbol.name === methodName,
      );

      const returnExpression = method?.returnExpression;
      if (!returnExpression || returnExpression.kind !== "classConstant") return undefined;

      return resolveReferenceFqn(fileIndex, returnExpression.className);
    },

    findClosureCalls(outerCalleeNames, outerFirstArgument) {
      return symbolIndex.findClosureCalls(outerCalleeNames, outerFirstArgument);
    },

    listWorkspaceFiles(relativeDirectory: string): string[] {
      const dirPath = join(crossFileIndex.getRootPath(), relativeDirectory);
      try {
        return readdirSync(dirPath, { withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => `${relativeDirectory}/${entry.name}`);
      } catch {
        return [];
      }
    },

    findChainedCallArgument(functionName: string, value: string): string | undefined {
      return symbolIndex.findChainedCallArgument(functionName, value);
    },

    findCallArgumentValues(functionName: string): string[] {
      return symbolIndex.findCallArgumentValues(functionName);
    },
  };
}
