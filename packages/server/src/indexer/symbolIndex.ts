import type { Program } from "php-parser";
import type { Position, Range } from "vscode-languageserver/node";
import type { ParsedDocument } from "../parser/parseDocument";
import {
  walk,
  type AssignmentEntry,
  type CallSiteEntry,
  type ClosureCallEntry,
  type ImportEntry,
  type IndexedSymbol,
  type ReferenceEntry,
  type SymbolKind,
  type TypeGuardEntry,
} from "./walk";

export interface FileIndex {
  uri: string;
  symbols: IndexedSymbol[];
  references: ReferenceEntry[];
  errors: Program["errors"];
  namespace?: string;
  imports: ImportEntry[];
  assignments: AssignmentEntry[];
  callSites: CallSiteEntry[];
  typeGuards: TypeGuardEntry[];
  closureCalls: ClosureCallEntry[];
}

/** What's under the cursor: a name to resolve, whether it came from a reference or a declaration itself. */
export interface PositionHit {
  name: string;
  range: Range;
  /** Set when the hit came from a reference — the enclosing class, for resolving `self`/`static`/`parent`. */
  containerClassName?: string;
  /** Set when the hit is a string-literal call argument (e.g. `route('posts.show')`) — `name` is then the string's own value, not an identifier. */
  callFunctionName?: string;
  callArgumentIndex?: number;
}

/** Exported (Fase 9.4/9.5) so `rename.ts` can do its own position-to-symbol/reference lookups directly — `findSymbolAtPosition`'s `PositionHit` strips fields (`kind`, `containerName`, `receiverVariableName`) that rename needs to distinguish a classlike/function/method/variable target. */
export function isPositionInRange(position: Position, range: Range): boolean {
  if (position.line < range.start.line || position.line > range.end.line) return false;
  if (position.line === range.start.line && position.character < range.start.character) return false;
  if (position.line === range.end.line && position.character > range.end.character) return false;
  return true;
}

/**
 * Symbol Table for Fase 1: a per-file index of declarations + references.
 * Keyed by document URI so re-indexing one file never touches another —
 * the seam Fase 2's cross-file resolution builds on without a rewrite.
 */
export class SymbolIndex {
  private readonly files = new Map<string, FileIndex>();

  indexDocument(parsed: ParsedDocument): FileIndex {
    const { symbols, references, namespace, imports, assignments, callSites, typeGuards, closureCalls } = walk(parsed.ast);
    const fileIndex: FileIndex = {
      uri: parsed.uri,
      symbols,
      references,
      errors: parsed.errors,
      namespace,
      imports,
      assignments,
      callSites,
      typeGuards,
      closureCalls,
    };
    this.files.set(parsed.uri, fileIndex);
    return fileIndex;
  }

  removeDocument(uri: string): void {
    this.files.delete(uri);
  }

  /** Injects an already-built `FileIndex` (e.g. restored from the disk cache) without re-running `walk()` — otherwise identical to `indexDocument`'s own bookkeeping. */
  restoreFileIndex(fileIndex: FileIndex): void {
    this.files.set(fileIndex.uri, fileIndex);
  }

  getFileIndex(uri: string): FileIndex | undefined {
    return this.files.get(uri);
  }

  allFileIndexes(): FileIndex[] {
    return [...this.files.values()];
  }

  findDeclaration(uri: string, name: string, kind?: SymbolKind): IndexedSymbol | undefined {
    const file = this.files.get(uri);
    if (!file) return undefined;
    return file.symbols.find((symbol) => symbol.name === name && (!kind || symbol.kind === kind));
  }

  findSymbolAtPosition(uri: string, position: Position): PositionHit | undefined {
    const file = this.files.get(uri);
    if (!file) return undefined;

    const reference = file.references.find((ref) => isPositionInRange(position, ref.range));
    if (reference) {
      return {
        name: reference.name,
        range: reference.range,
        containerClassName: reference.containerClassName,
        callFunctionName: reference.callFunctionName,
        callArgumentIndex: reference.callArgumentIndex,
      };
    }

    const declaration = file.symbols.find((symbol) => isPositionInRange(position, symbol.nameRange));
    if (declaration) return { name: declaration.name, range: declaration.nameRange };

    return undefined;
  }

  /** Every string-literal argument named `value`, passed as argument to a call whose short name is `functionName`, across the whole indexed workspace (e.g. every `->name('posts.show')`). */
  findCallArgumentReferences(functionName: string, value: string): Array<{ uri: string; range: Range }> {
    const hits: Array<{ uri: string; range: Range }> = [];
    for (const file of this.files.values()) {
      for (const ref of file.references) {
        if (ref.kind === "string-argument" && ref.callFunctionName === functionName && ref.name === value) {
          hits.push({ uri: file.uri, range: ref.range });
        }
      }
    }
    return hits;
  }

  /** String keys "provided" alongside the call whose short name is `functionName` and first argument is `firstArgumentValue` (e.g. `["title"]` for `view('welcome', ['title' => $t])`) — empty if no such call, or its data argument isn't a recognized shape. */
  getCallDataKeys(functionName: string, firstArgumentValue: string): string[] {
    for (const file of this.files.values()) {
      for (const ref of file.references) {
        if (
          ref.kind === "string-argument" &&
          ref.callFunctionName === functionName &&
          ref.callArgumentIndex === 0 &&
          ref.name === firstArgumentValue &&
          ref.siblingDataKeys
        ) {
          return ref.siblingDataKeys;
        }
      }
    }
    return [];
  }

  /**
   * Fase 15: every inner call captured from a closure passed to a call whose
   * own short name is one of `outerCalleeNames` and whose first argument is
   * `outerFirstArgument`, across the whole indexed workspace — e.g. every
   * column-defining call inside any `Schema::create('posts', ...)`/
   * `Schema::table('posts', ...)`'s closure body.
   */
  findClosureCalls(outerCalleeNames: readonly string[], outerFirstArgument: string): Array<{ methodName: string; firstArgumentValue?: string }> {
    const hits: Array<{ methodName: string; firstArgumentValue?: string }> = [];
    for (const file of this.files.values()) {
      for (const entry of file.closureCalls) {
        if (outerCalleeNames.includes(entry.outerCalleeName) && entry.outerFirstArgument === outerFirstArgument) {
          hits.push(...entry.innerCalls);
        }
      }
    }
    return hits;
  }

  /**
   * Fase 16: every string-literal value passed as the *first* argument to a
   * call whose short name is `functionName`, across the whole indexed
   * workspace — e.g. `findCallArgumentValues("directive")` lists every
   * `Blade::directive('name', ...)` registration's own `'name'`, wherever in
   * the project it's registered. Framework-agnostic: works for any
   * `X::method('literal', ...)` shape, not just Blade — a plugin decides
   * which `functionName`s matter to it.
   */
  findCallArgumentValues(functionName: string): string[] {
    const values: string[] = [];
    for (const file of this.files.values()) {
      for (const ref of file.references) {
        if (ref.kind === "string-argument" && ref.callFunctionName === functionName && ref.callArgumentIndex === 0) {
          values.push(ref.name);
        }
      }
    }
    return values;
  }

  /** Fase 15: the first `chainedFirstArgumentValue` found among string-literal arguments equal to `value`, passed to a call whose short name is `functionName` — e.g. the URI (`"/posts/{id}"`) for `Route::get('/posts/{id}', ...)->name('posts.show')` given `("name", "posts.show")`. `undefined` if no such call is found, or it isn't itself chained onto another call with a string-literal first argument. */
  findChainedCallArgument(functionName: string, value: string): string | undefined {
    for (const file of this.files.values()) {
      for (const ref of file.references) {
        if (ref.kind === "string-argument" && ref.callFunctionName === functionName && ref.name === value && ref.chainedFirstArgumentValue !== undefined) {
          return ref.chainedFirstArgumentValue;
        }
      }
    }
    return undefined;
  }

  /** The class/interface/trait/enum whose body range contains `position`, if any — for `self`/`static`/`parent` at a position with no reference yet (e.g. mid-completion). */
  findEnclosingClassName(uri: string, position: Position): string | undefined {
    const file = this.files.get(uri);
    if (!file) return undefined;
    return file.symbols.find((symbol) => CLASSLIKE_KINDS.includes(symbol.kind) && isPositionInRange(position, symbol.range))
      ?.name;
  }

  /** The function/method whose own body range contains `position`, if any (Fase 9.5) — the variable-rename scope boundary: two same-named variables are only "the same variable" when they fall inside the same enclosing function/method's range. */
  findEnclosingFunctionSymbol(uri: string, position: Position): IndexedSymbol | undefined {
    const file = this.files.get(uri);
    if (!file) return undefined;
    return file.symbols.find(
      (symbol) => (symbol.kind === "function" || symbol.kind === "method") && isPositionInRange(position, symbol.range),
    );
  }
}

const CLASSLIKE_KINDS: SymbolKind[] = ["class", "interface", "trait", "enum"];
