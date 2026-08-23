import type { FrameworkPlugin, PluginContext } from "@php-code-sense/shared";
import { DiagnosticSeverity, type Diagnostic, type Range } from "vscode-languageserver/node";
import { fqnOf, findIndexedDeclarationUri, findSymbolByFqn, resolveReferenceFqn, type CrossFileIndex } from "../indexer/crossFileIndex";
import type { FileIndex, SymbolIndex } from "../indexer/symbolIndex";
import { getAllMembers, hasUnresolvedAncestor } from "../types/hierarchy";
import { resolveMethodCallReceiverFqn } from "../types/propagation";

const SOURCE = "php-code-sense";

/** `Diagnostic.code` for a missing-method diagnostic — what `codeActions.ts`'s "create method" quick fix keys off of. */
export const MISSING_METHOD_CODE = "missing-method";

/** `Diagnostic.data` for a `MISSING_METHOD_CODE` diagnostic — everything the "create method" quick fix needs, without re-parsing the human-readable message. */
export interface MissingMethodData {
  fqn: string;
  methodName: string;
}

/** Fase 13 — `Diagnostic.code` for a class-not-found diagnostic, what the "Auto-import" quick fix keys off of. */
export const CLASS_NOT_FOUND_CODE = "class-not-found";

export interface ClassNotFoundData {
  shortName: string;
}

/** Fase 13 — `Diagnostic.code` for a concrete class missing inherited abstract/interface method(s), what the "Implement abstract methods" quick fix keys off of. */
export const MISSING_ABSTRACT_METHODS_CODE = "missing-abstract-methods";

export interface MissingAbstractMethodsData {
  classFqn: string;
  methodNames: string[];
}

// PHP's own scalar/pseudo-type keywords — `visitName` (walk.ts) captures every
// bare "name" node it sees, including parameter/return/property type-hints,
// with no way to tell "this came from a type-hint" from "this came from
// `new X()`" after the fact. These never name a real declared class, so they'd
// otherwise all misfire as "class not found". `self`/`static`/`parent` are
// normally resolved to a real, indexed class by `resolveReferenceFqn` — listed
// here only as a safety net for the (already-invalid-PHP) case of them
// appearing with no enclosing class to resolve against.
const PSEUDO_TYPES = new Set([
  "int",
  "float",
  "string",
  "bool",
  "boolean",
  "array",
  "object",
  "callable",
  "iterable",
  "mixed",
  "void",
  "never",
  "null",
  "false",
  "true",
  "self",
  "static",
  "parent",
]);

interface PhpParserErrorLike {
  message: string;
  loc?: { start: { line: number; column: number }; end: { line: number; column: number } };
}

function toErrorRange(loc: NonNullable<PhpParserErrorLike["loc"]>): Range {
  return {
    start: { line: loc.start.line - 1, character: loc.start.column },
    end: { line: loc.end.line - 1, character: loc.end.column },
  };
}

/** Fase 7.1: php-parser's own recovered syntax errors (`suppressErrors` keeps parsing instead of throwing), mapped straight to LSP diagnostics. */
export function syntaxDiagnostics(fileIndex: FileIndex): Diagnostic[] {
  return (fileIndex.errors as PhpParserErrorLike[])
    .filter((error): error is PhpParserErrorLike & { loc: NonNullable<PhpParserErrorLike["loc"]> } => Boolean(error.loc))
    .map((error) => ({
      severity: DiagnosticSeverity.Error,
      range: toErrorRange(error.loc),
      message: error.message.replace(/^Parse Error : /, ""),
      source: SOURCE,
    }));
}

function classExists(
  symbolIndex: SymbolIndex,
  crossFileIndex: CrossFileIndex,
  fileIndex: FileIndex,
  name: string,
  containerClassName: string | undefined,
  plugins: readonly FrameworkPlugin[],
  pluginContext: PluginContext | undefined,
): boolean {
  if (PSEUDO_TYPES.has(name.toLowerCase())) return true;
  const fqn = resolveReferenceFqn(fileIndex, name, containerClassName);
  if (findIndexedDeclarationUri(symbolIndex, fqn)) return true;

  // Bug fix: a Laravel Facade (`Auth`, `DB`, `Route`, ...) is a real,
  // recognized reference even when its target class isn't indexed (it
  // typically lives in `vendor/`, which a workspace scan never reaches) —
  // without asking plugins first, every single Facade reference in a real
  // Laravel codebase misfired as "class not found".
  if (pluginContext && plugins.some((plugin) => plugin.recognizesReference?.(name, pluginContext))) return true;

  // Bug fix: same reasoning, generalized beyond Facades — `vendor/` is never
  // part of the workspace scan (Fase 2.1), so a reference to *any*
  // third-party class (an exception, an interface, a base class, ...) can
  // never be confirmed OR denied. Only a class under the project's *own*
  // PSR-4 namespace (its own typo'd/missing class) is confidently flagged;
  // anything else is "can't verify", not an error.
  return !crossFileIndex.isWithinOwnNamespace(fqn);
}

// Mirrors `inferFunctionCallType`'s own resolution exactly (Fase 3.7/3.10) — a
// completely unqualified call falls back to the global namespace, same as PHP
// itself, which is what makes native/stub functions resolve here too.
function functionExists(
  symbolIndex: SymbolIndex,
  fileIndex: FileIndex,
  name: string,
  containerClassName: string | undefined,
  plugins: readonly FrameworkPlugin[],
  pluginContext: PluginContext | undefined,
): boolean {
  const fqn = resolveReferenceFqn(fileIndex, name, containerClassName);
  const found = findSymbolByFqn(symbolIndex, fqn) ?? (fileIndex.namespace && !name.includes("\\") ? findSymbolByFqn(symbolIndex, name) : undefined);
  if (found?.symbol.kind === "function") return true;

  // Bug fix: same reasoning as `classExists`'s Facade check — a framework's
  // own global helper function (`redirect()`, `view()`, `collect()`, ...)
  // lives in `vendor/`, never part of the workspace scan, so it can never be
  // confirmed this way either.
  return pluginContext ? plugins.some((plugin) => plugin.recognizesReference?.(name, pluginContext)) : false;
}

function hasMagicMemberAccess(members: ReturnType<typeof getAllMembers>): boolean {
  return members.some((member) => member.symbol.kind === "method" && ["__call", "__get", "__set"].includes(member.symbol.name));
}

function isVirtualMethod(
  plugins: readonly FrameworkPlugin[],
  pluginContext: PluginContext | undefined,
  fqn: string,
  methodName: string,
): boolean {
  if (!pluginContext) return false;
  return plugins.some((plugin) =>
    (plugin.provideVirtualMembers?.(fqn, pluginContext) ?? []).some((member) => member.kind === "method" && member.name === methodName),
  );
}

/**
 * Fase 7.2: flags references the core can't resolve to anything real — an
 * unqualified class name, a bare function call, or a method call on a
 * variable whose type IS known — `$this` and `$this->promotedProp` included
 * (`resolveMethodCallReceiverFqn`), since neither is ever actually
 * *assigned* and generic type inference only tracks assignments.
 * Deliberately conservative otherwise: a missed diagnostic is far cheaper
 * than a false one, so anything else the core can't confidently resolve (a
 * dynamic `new $class()`/`$fn()`, a chained-call receiver, a property access
 * not rooted at `$this`) is silently skipped, not guessed at. A class with
 * `__call`/`__get`/`__set` anywhere in its hierarchy, or a plugin-contributed
 * virtual member (e.g. Eloquent's `$fillable` columns), suppresses the
 * corresponding method-call diagnostic — those really do exist at runtime.
 *
 * Known gap, not attempted here: `implements Foo`/interface `extends`/`use
 * TraitX;` bare names aren't captured as position-addressable references at
 * all (only a class's single `extends` is) — so a broken one of those goes
 * unflagged. Pre-existing scope of `walk.ts`'s reference capture, not
 * something this diagnostic pass changes.
 *
 * Bug fix — the biggest real-world source of false positives this ever
 * had: a class reference outside the project's own `composer.json` PSR-4
 * namespace (`CrossFileIndex.isWithinOwnNamespace`) never gets a "class not
 * found" diagnostic, even when it's genuinely unindexed — `vendor/` is never
 * part of the workspace scan (Fase 2.1, by design), so a third-party class
 * (any Illuminate exception/interface/base class, any other Composer
 * package) can never be confirmed *or* denied this way. Flagging those
 * anyway, as the original Fase 7.2 design did, meant nearly every real
 * Laravel file misfired constantly — only a name that resolves *into* the
 * project's own namespace is confidently flagged as missing.
 */
export function referenceDiagnostics(
  symbolIndex: SymbolIndex,
  crossFileIndex: CrossFileIndex | undefined,
  fileIndex: FileIndex,
  plugins: readonly FrameworkPlugin[] = [],
  pluginContext?: PluginContext,
): Diagnostic[] {
  if (!crossFileIndex) return [];

  const diagnostics: Diagnostic[] = [];

  for (const reference of fileIndex.references) {
    if (
      reference.kind === "name" &&
      !classExists(symbolIndex, crossFileIndex, fileIndex, reference.name, reference.containerClassName, plugins, pluginContext) &&
      // A bare name isn't always a class reference — `walk.ts` captures every
      // "name" AST node generically, including a bare word sitting in plain
      // expression position (e.g. an unquoted callback argument like
      // `array_walk($x, array_map)`, or a global constant like `PHP_EOL`),
      // which PHP itself resolves as a constant lookup, never a class. Such a
      // name coinciding with a real function (native/stub or user-declared)
      // is proof it's this case, not an actually-missing class — flagging it
      // would be a false positive.
      !functionExists(symbolIndex, fileIndex, reference.name, reference.containerClassName, plugins, pluginContext)
    ) {
      const classNotFoundData: ClassNotFoundData = { shortName: reference.name };
      diagnostics.push({
        severity: DiagnosticSeverity.Warning,
        range: reference.range,
        message: `Classe "${reference.name}" não encontrada.`,
        source: SOURCE,
        code: CLASS_NOT_FOUND_CODE,
        data: classNotFoundData,
      });
      continue;
    }

    if (reference.kind === "call" && !functionExists(symbolIndex, fileIndex, reference.name, reference.containerClassName, plugins, pluginContext)) {
      diagnostics.push({
        severity: DiagnosticSeverity.Warning,
        range: reference.range,
        message: `Função "${reference.name}" não encontrada.`,
        source: SOURCE,
      });
      continue;
    }

    if (reference.kind === "method-call" && (reference.receiverVariableName || reference.receiverThisPropertyName)) {
      const receiverFqn = resolveMethodCallReceiverFqn(symbolIndex, crossFileIndex, fileIndex, reference, plugins, pluginContext);
      if (!receiverFqn) continue;

      // Bug fix: same reasoning as `classExists`'s own-namespace check — an
      // Eloquent Model's real ancestor (or a vendor trait like `SoftDeletes`)
      // is never indexed, so `getAllMembers` coming up empty for a name
      // proves nothing when the hierarchy reaches one of those; every single
      // Model method (`save`, `delete`, `fresh`, `trashed` via `SoftDeletes`,
      // ...) would otherwise misfire as "not found" on real Laravel code.
      if (hasUnresolvedAncestor(symbolIndex, crossFileIndex, receiverFqn)) continue;

      const members = getAllMembers(symbolIndex, crossFileIndex, receiverFqn);
      if (hasMagicMemberAccess(members)) continue;
      if (members.some((member) => member.symbol.kind === "method" && member.symbol.name === reference.name)) continue;
      if (isVirtualMethod(plugins, pluginContext, receiverFqn, reference.name)) continue;

      const data: MissingMethodData = { fqn: receiverFqn, methodName: reference.name };
      diagnostics.push({
        severity: DiagnosticSeverity.Warning,
        range: reference.range,
        message: `Método "${reference.name}" não encontrado em ${receiverFqn}.`,
        source: SOURCE,
        code: MISSING_METHOD_CODE,
        data,
      });
    }
  }

  return diagnostics;
}

/** Whether `declaringFqn` names an interface — an interface method carries no `isAbstract` flag of its own (PHP never writes the `abstract` keyword on one), so this is the other half of "must be implemented". */
function isInterface(symbolIndex: SymbolIndex, declaringFqn: string): boolean {
  return findSymbolByFqn(symbolIndex, declaringFqn)?.symbol.kind === "interface";
}

/**
 * Fase 13: a concrete class (never an abstract one — those are allowed to
 * leave inherited abstract/interface methods unimplemented) that doesn't
 * redeclare every abstract method its ancestors/interfaces require.
 * `getAllMembers` (Fase 3.9) already does the hard part: a class-own
 * (or trait-contributed — traits are visited before ancestors in the same
 * walk) declaration of a name always wins over an ancestor's, so whatever
 * `kind: "method"` entry survives with an abstract/interface origin is
 * exactly a method genuinely missing a concrete implementation.
 */
export function abstractMethodDiagnostics(symbolIndex: SymbolIndex, crossFileIndex: CrossFileIndex | undefined, fileIndex: FileIndex): Diagnostic[] {
  if (!crossFileIndex) return [];

  const diagnostics: Diagnostic[] = [];

  for (const classSymbol of fileIndex.symbols) {
    if (classSymbol.kind !== "class" || classSymbol.containerName || classSymbol.modifiers?.isAbstract) continue;

    const classFqn = fqnOf(classSymbol.namespace ?? fileIndex.namespace, classSymbol.name);
    const missing = getAllMembers(symbolIndex, crossFileIndex, classFqn)
      .filter(
        (member) =>
          member.symbol.kind === "method" && (member.symbol.modifiers?.isAbstract || isInterface(symbolIndex, member.declaringFqn)),
      )
      .map((member) => member.symbol.name);
    if (missing.length === 0) continue;

    const data: MissingAbstractMethodsData = { classFqn, methodNames: missing };
    diagnostics.push({
      severity: DiagnosticSeverity.Error,
      range: classSymbol.nameRange,
      message: `Classe "${classSymbol.name}" não implementa: ${missing.join(", ")}.`,
      source: SOURCE,
      code: MISSING_ABSTRACT_METHODS_CODE,
      data,
    });
  }

  return diagnostics;
}

/** Both diagnostic passes together — what the server actually publishes per document. */
export function computeDiagnostics(
  symbolIndex: SymbolIndex,
  crossFileIndex: CrossFileIndex | undefined,
  fileIndex: FileIndex,
  plugins: readonly FrameworkPlugin[] = [],
  pluginContext?: PluginContext,
): Diagnostic[] {
  return [
    ...syntaxDiagnostics(fileIndex),
    ...referenceDiagnostics(symbolIndex, crossFileIndex, fileIndex, plugins, pluginContext),
    ...abstractMethodDiagnostics(symbolIndex, crossFileIndex, fileIndex),
  ];
}
