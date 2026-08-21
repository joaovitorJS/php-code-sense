import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { FrameworkPlugin, PluginContext } from "@php-code-sense/shared";
import { RenameFile, TextDocumentEdit, type Position, type PrepareRenameParams, type Range, type RenameParams, type TextEdit, type WorkspaceEdit } from "vscode-languageserver/node";
import { classNameOf, findIndexedDeclarationUri, findSymbolByFqn, resolveReferenceFqn, type CrossFileIndex } from "../indexer/crossFileIndex";
import { fqnOf } from "../indexer/nameResolution";
import { isPositionInRange, type FileIndex, type SymbolIndex } from "../indexer/symbolIndex";
import type { IndexedSymbol, SymbolKind } from "../indexer/walk";
import { getAllMembers } from "../types/hierarchy";
import { receiverClassFqn } from "../types/propagation";

const CLASSLIKE_KINDS: SymbolKind[] = ["class", "interface", "trait", "enum"];

/** Exported for `documentHighlight.ts` (Fase 17.1) — the same "what is the cursor actually on" dispatch a rename needs is also exactly what a same-file highlight needs, just scoped differently once resolved. */
export type RenameTarget =
  | { kind: "classlike"; fqn: string }
  | { kind: "function"; fqn: string }
  | { kind: "method"; declaringFqn: string; methodName: string }
  | { kind: "variable"; uri: string; scopeRange?: Range; variableName: string };

export interface RenameHit {
  target: RenameTarget;
  range: Range;
  placeholder: string;
}

function declaringFqnOf(fileIndex: FileIndex, symbol: IndexedSymbol): string {
  return fqnOf(symbol.namespace ?? fileIndex.namespace, symbol.containerName!);
}

/**
 * Fase 7.3 (classlike) + Fase 9.4 (function/method): resolves what's
 * renameable at a position — from either its declaration or a usage/call-site
 * — and the exact range/placeholder text to report back to the editor.
 *
 * Looks at `fileIndex.symbols`/`fileIndex.references` directly rather than
 * going through `SymbolIndex.findSymbolAtPosition`: that method's `PositionHit`
 * strips `kind`/`containerName`/`receiverVariableName`, which is fine for
 * hover/definition (they only ever need a name to resolve) but not enough
 * here — telling a method-call apart from a plain name reference, or finding
 * a method declaration's owning class, needs the raw `ReferenceEntry`/
 * `IndexedSymbol` fields.
 *
 * Deliberately conservative beyond classes/interfaces/traits/enums/functions/
 * methods: a property/constant/variable declaration, or any reference this
 * function can't confidently identify, reports "not renameable" rather than
 * attempting a risky partial rename — same philosophy as the diagnostics
 * pass (Fase 7.2) and the method-rename identity check below.
 */
export function resolveRenameHit(
  index: SymbolIndex,
  crossFileIndex: CrossFileIndex | undefined,
  uri: string,
  position: Position,
  plugins: readonly FrameworkPlugin[],
  pluginContext: PluginContext | undefined,
): RenameHit | undefined {
  const fileIndex = index.getFileIndex(uri);
  if (!fileIndex) return undefined;

  const declSymbol = fileIndex.symbols.find((symbol) => isPositionInRange(position, symbol.nameRange));
  if (declSymbol) {
    if (CLASSLIKE_KINDS.includes(declSymbol.kind)) {
      const fqn = fqnOf(declSymbol.namespace ?? fileIndex.namespace, declSymbol.name);
      return { target: { kind: "classlike", fqn }, range: declSymbol.nameRange, placeholder: declSymbol.name };
    }
    if (declSymbol.kind === "function") {
      const fqn = fqnOf(declSymbol.namespace ?? fileIndex.namespace, declSymbol.name);
      return { target: { kind: "function", fqn }, range: declSymbol.nameRange, placeholder: declSymbol.name };
    }
    if (declSymbol.kind === "method" && declSymbol.containerName) {
      const target: RenameTarget = { kind: "method", declaringFqn: declaringFqnOf(fileIndex, declSymbol), methodName: declSymbol.name };
      return { target, range: declSymbol.nameRange, placeholder: declSymbol.name };
    }
    return undefined; // property/constant/variable declarations: not renameable yet
  }

  const reference = fileIndex.references.find((ref) => isPositionInRange(position, ref.range));
  if (!reference || reference.callFunctionName) return undefined;

  if (reference.kind === "name" || reference.kind === "use-import") {
    const fqn = resolveReferenceFqn(fileIndex, reference.name, reference.containerClassName);
    if (!findIndexedDeclarationUri(index, fqn)) return undefined;
    return { target: { kind: "classlike", fqn }, range: reference.range, placeholder: reference.name };
  }

  if (reference.kind === "call") {
    const fqn = resolveReferenceFqn(fileIndex, reference.name, reference.containerClassName);
    if (findSymbolByFqn(index, fqn)?.symbol.kind !== "function") return undefined;
    return { target: { kind: "function", fqn }, range: reference.range, placeholder: reference.name };
  }

  if (reference.kind === "method-call" && reference.receiverVariableName && crossFileIndex) {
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
    if (!receiverFqn) return undefined;

    const member = getAllMembers(index, crossFileIndex, receiverFqn).find(
      (candidate) => candidate.symbol.kind === "method" && candidate.symbol.name === reference.name,
    );
    if (!member) return undefined;
    return {
      target: { kind: "method", declaringFqn: member.declaringFqn, methodName: reference.name },
      range: reference.range,
      placeholder: reference.name,
    };
  }

  if (reference.kind === "variable") {
    const scopeRange = index.findEnclosingFunctionSymbol(uri, position)?.range;
    return {
      target: { kind: "variable", uri, scopeRange, variableName: reference.name },
      range: reference.range,
      placeholder: reference.name,
    };
  }

  return undefined;
}

export function createPrepareRenameHandler(
  index: SymbolIndex,
  crossFileIndex?: CrossFileIndex,
  plugins: readonly FrameworkPlugin[] = [],
  pluginContext?: PluginContext,
) {
  return (params: PrepareRenameParams): { range: Range; placeholder: string } | undefined => {
    const hit = resolveRenameHit(index, crossFileIndex, params.textDocument.uri, params.position, plugins, pluginContext);
    return hit ? { range: hit.range, placeholder: hit.placeholder } : undefined;
  };
}

export function createRenameHandler(
  index: SymbolIndex,
  crossFileIndex?: CrossFileIndex,
  plugins: readonly FrameworkPlugin[] = [],
  pluginContext?: PluginContext,
  supportsRenameFile = false,
) {
  return (params: RenameParams): WorkspaceEdit | undefined => {
    const hit = resolveRenameHit(index, crossFileIndex, params.textDocument.uri, params.position, plugins, pluginContext);
    if (!hit) return undefined;

    const changes: Record<string, TextEdit[]> = {};
    const addEdit = (editUri: string, range: Range): void => {
      (changes[editUri] ??= []).push({ range, newText: params.newName });
    };

    const { target } = hit;

    if (target.kind === "classlike" || target.kind === "function") {
      const matchKinds = target.kind === "classlike" ? (["name", "use-import"] as const) : (["call"] as const);
      for (const candidate of index.allFileIndexes()) {
        for (const reference of candidate.references) {
          if (!(matchKinds as readonly string[]).includes(reference.kind)) continue;
          if (resolveReferenceFqn(candidate, reference.name, reference.containerClassName) === target.fqn) {
            addEdit(candidate.uri, reference.range);
          }
        }
      }

      let declarationUri: string | undefined;
      if (target.kind === "classlike") {
        declarationUri = findIndexedDeclarationUri(index, target.fqn);
        const className = declarationUri ? classNameOf(target.fqn) : undefined;
        // Tried across every classlike kind, not just "class" — `target.fqn` could
        // just as well name an interface/trait/enum.
        const declaration =
          declarationUri && className
            ? CLASSLIKE_KINDS.map((kind) => index.findDeclaration(declarationUri!, className, kind)).find(Boolean)
            : undefined;
        if (declarationUri && declaration) addEdit(declarationUri, declaration.nameRange);
      } else {
        const found = findSymbolByFqn(index, target.fqn);
        if (found) addEdit(found.uri, found.symbol.nameRange);
      }

      // Fase 13: a class/interface/trait/enum rename also moves its own file
      // to match — PSR-4 only maps a class's *namespace* to a directory,
      // never its short name to anything beyond "the file happens to be
      // called that", so the new path is always just the same directory with
      // the new short name; no PSR-4/autoload lookup needed (that machinery
      // only finds files that already exist, useless for predicting a new
      // one anyway). Method/function renames never touch a file. Only
      // attempted when the client declared it accepts a `RenameFile`
      // resource operation (`supportsRenameFile`, read once in `onInitialize`)
      // — otherwise this stays exactly the text-only rename from before.
      if (target.kind === "classlike" && supportsRenameFile && declarationUri) {
        const newUri = pathToFileURL(join(dirname(fileURLToPath(declarationUri)), `${params.newName}.php`)).href;
        return {
          documentChanges: [
            ...Object.entries(changes).map(([uri, edits]) => TextDocumentEdit.create({ uri, version: null }, edits)),
            RenameFile.create(declarationUri, newUri),
          ],
        };
      }

      return { changes };
    }

    // Fase 9.5: variables never cross files — every reference (read, write, or
    // as a method-call's receiver, all captured as `kind: "variable"` — see
    // `visitVariable`) with the same name, scoped to the same enclosing
    // function/method (by range) as the one under the cursor, or to the whole
    // file when there's no enclosing function (top-level script code).
    //
    // Known gap (documented, not solved here): PHP closures/arrow functions
    // get no `IndexedSymbol`/range boundary of their own in the walker today
    // — a closure's own same-named parameter (not `use`'d from the outer
    // scope) would be incorrectly included in the rename, since nothing
    // distinguishes its lexical boundary from the enclosing function's.
    if (target.kind === "variable") {
      const fileIndex = index.getFileIndex(target.uri);
      if (fileIndex) {
        for (const reference of fileIndex.references) {
          if (reference.kind !== "variable" || reference.name !== target.variableName) continue;
          if (target.scopeRange && !isPositionInRange(reference.range.start, target.scopeRange)) continue;
          addEdit(target.uri, reference.range);
        }
      }
      return { changes };
    }

    // target.kind === "method": every method-call reference across the workspace
    // whose receiver resolves (directly, or via the class hierarchy — traits/
    // extends/implements) to this *exact* declaration — not just any method
    // sharing the same name — plus the declaration itself. An unresolvable
    // receiver (a chained call, an untyped parameter) is skipped, not guessed
    // at, same conservative stance as Fase 7.2's diagnostics. This deliberately
    // does not follow an override into a subclass's own separate declaration —
    // only the exact method under the cursor (and call-sites resolving to it)
    // is renamed.
    if (crossFileIndex) {
      for (const candidate of index.allFileIndexes()) {
        for (const reference of candidate.references) {
          if (reference.kind !== "method-call" || reference.name !== target.methodName || !reference.receiverVariableName) continue;

          const receiverFqn = receiverClassFqn(
            index,
            crossFileIndex,
            candidate,
            reference.receiverVariableName,
            reference.range.start,
            reference.containerClassName,
            plugins,
            pluginContext,
          );
          if (!receiverFqn) continue;

          const member = getAllMembers(index, crossFileIndex, receiverFqn).find(
            (m) => m.symbol.kind === "method" && m.symbol.name === target.methodName,
          );
          if (member?.declaringFqn === target.declaringFqn) addEdit(candidate.uri, reference.range);
        }
      }

      const declarationUri = findIndexedDeclarationUri(index, target.declaringFqn);
      const declaration = declarationUri ? index.findDeclaration(declarationUri, target.methodName, "method") : undefined;
      if (declarationUri && declaration) addEdit(declarationUri, declaration.nameRange);
    }

    return { changes };
  };
}
