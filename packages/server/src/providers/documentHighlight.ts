import type { FrameworkPlugin, PluginContext } from "@php-code-sense/shared";
import { DocumentHighlightKind, type DocumentHighlight, type DocumentHighlightParams, type Range } from "vscode-languageserver/node";
import { CLASSLIKE_KINDS, classNameOf, findIndexedDeclarationUri, findSymbolByFqn, resolveReferenceFqn, type CrossFileIndex } from "../indexer/crossFileIndex";
import { isPositionInRange, type SymbolIndex } from "../indexer/symbolIndex";
import type { SymbolKind } from "../indexer/walk";
import { getAllMembers } from "../types/hierarchy";
import { receiverClassFqn } from "../types/propagation";
import { resolveRenameHit } from "./rename";

function rangesEqual(a: Range, b: Range): boolean {
  return a.start.line === b.start.line && a.start.character === b.start.character && a.end.line === b.end.line && a.end.character === b.end.character;
}

/**
 * Fase 17.1: `textDocument/documentHighlight` — every occurrence of the
 * symbol under the cursor, scoped to just THIS document (unlike Find All
 * References, which scans the whole workspace). Reuses `rename.ts`'s own
 * `resolveRenameHit` for "what is the cursor actually on" — the same
 * classlike/function/method/variable dispatch a rename needs (including
 * full receiver-type resolution for methods, and enclosing-scope matching
 * for variables) answers the same underlying question a highlight does;
 * only the search scope (this file vs. the whole workspace) and the
 * destructive intent differ.
 *
 * Declarations live in `fileIndex.symbols`, never in `fileIndex.references`
 * — the two sets are disjoint by construction, so adding a resolved
 * declaration's own range alongside the reference-scan loop below can never
 * produce a duplicate entry.
 */
export function createDocumentHighlightHandler(
  index: SymbolIndex,
  crossFileIndex?: CrossFileIndex,
  plugins: readonly FrameworkPlugin[] = [],
  pluginContext?: PluginContext,
) {
  return (params: DocumentHighlightParams): DocumentHighlight[] | undefined => {
    const uri = params.textDocument.uri;
    const hit = resolveRenameHit(index, crossFileIndex, uri, params.position, plugins, pluginContext);
    if (!hit) return undefined;

    const fileIndex = index.getFileIndex(uri);
    if (!fileIndex) return undefined;

    const { target } = hit;
    const highlights: DocumentHighlight[] = [];

    if (target.kind === "classlike" || target.kind === "function") {
      const matchKinds = target.kind === "classlike" ? (["name", "use-import"] as const) : (["call"] as const);
      for (const reference of fileIndex.references) {
        if (!(matchKinds as readonly string[]).includes(reference.kind)) continue;
        if (resolveReferenceFqn(fileIndex, reference.name, reference.containerClassName) === target.fqn) {
          highlights.push({ range: reference.range });
        }
      }

      if (target.kind === "classlike") {
        const declarationUri = findIndexedDeclarationUri(index, target.fqn);
        if (declarationUri === uri) {
          const className = classNameOf(target.fqn);
          const declaration = className
            ? (CLASSLIKE_KINDS as readonly SymbolKind[]).map((kind) => index.findDeclaration(uri, className, kind)).find(Boolean)
            : undefined;
          if (declaration) highlights.push({ range: declaration.nameRange });
        }
      } else {
        const found = findSymbolByFqn(index, target.fqn);
        if (found?.uri === uri) highlights.push({ range: found.symbol.nameRange });
      }

      return highlights;
    }

    if (target.kind === "variable") {
      for (const reference of fileIndex.references) {
        if (reference.kind !== "variable" || reference.name !== target.variableName) continue;
        if (target.scopeRange && !isPositionInRange(reference.range.start, target.scopeRange)) continue;

        const isWrite = fileIndex.assignments.some(
          (assignment) => assignment.variableName === target.variableName && rangesEqual(assignment.variableRange, reference.range),
        );
        highlights.push({ range: reference.range, kind: isWrite ? DocumentHighlightKind.Write : DocumentHighlightKind.Read });
      }
      return highlights;
    }

    // target.kind === "method" — same receiver-type + hierarchy resolution
    // `rename.ts` uses, restricted to this file's own references.
    if (crossFileIndex) {
      for (const reference of fileIndex.references) {
        if (reference.kind !== "method-call" || reference.name !== target.methodName || !reference.receiverVariableName) continue;

        const receiverFqn = receiverClassFqn(
          index,
          crossFileIndex,
          fileIndex,
          reference.receiverVariableName,
          reference.range.start,
          reference.containerClassName,
          plugins,
          pluginContext,
        );
        if (!receiverFqn) continue;

        const member = getAllMembers(index, crossFileIndex, receiverFqn).find((candidate) => candidate.symbol.kind === "method" && candidate.symbol.name === target.methodName);
        if (member?.declaringFqn === target.declaringFqn) highlights.push({ range: reference.range });
      }

      const declarationUri = findIndexedDeclarationUri(index, target.declaringFqn);
      if (declarationUri === uri) {
        const declaration = index.findDeclaration(uri, target.methodName, "method");
        if (declaration) highlights.push({ range: declaration.nameRange });
      }
    }

    return highlights;
  };
}
