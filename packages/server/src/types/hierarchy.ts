import { classNameOf, type CrossFileIndex } from "../indexer/crossFileIndex";
import { resolveBareNameFqn } from "../indexer/nameResolution";
import type { FileIndex, SymbolIndex } from "../indexer/symbolIndex";
import type { IndexedSymbol } from "../indexer/walk";

export interface InheritedMember {
  symbol: IndexedSymbol;
  /** The FQN of the class/interface/trait this member actually comes from — `symbol`'s own class for inherited members. */
  declaringFqn: string;
}

function memberKey(symbol: IndexedSymbol): string {
  return `${symbol.kind}:${symbol.name}`;
}

function ownMembersOf(fileIndex: FileIndex, containerShortName: string | undefined): IndexedSymbol[] {
  return fileIndex.symbols.filter((symbol) => symbol.containerName === containerShortName && symbol.kind !== "variable");
}

// A classlike's `extends`/`implements`/trait names are bare and need resolving
// against *its own* namespace — which may differ from the file's overall one
// when a file holds several `namespace { ... }` blocks (stub files do this).
function resolveAncestorFqn(fileIndex: FileIndex, containerSymbol: IndexedSymbol, bareName: string): string {
  return resolveBareNameFqn({ namespace: containerSymbol.namespace ?? fileIndex.namespace, imports: fileIndex.imports }, bareName);
}

/**
 * Fase 3.9: every member (method/property/constant) a class/interface/enum
 * has access to — its own, plus everything inherited via `extends`,
 * `implements`, and used traits, walked recursively. On a name+kind
 * collision, the nearer declaration wins ("resolver sobrescritas"): own
 * members are collected before ancestors', and closer ancestors before
 * further ones, so the first one seen for a given key sticks.
 *
 * Trait `insteadof`/`as` adaptations are honored (an excluded trait method
 * is dropped; an alias adds an *additional* entry under the alias name,
 * without removing the original) — full trait conflict resolution beyond
 * that (e.g. re-aliasing an alias) isn't attempted.
 */
export function getAllMembers(symbolIndex: SymbolIndex, crossFileIndex: CrossFileIndex, fqn: string): InheritedMember[] {
  const trimmedFqn = fqn.replace(/^\\/, "");
  // Bug fix: this recursive walk can span dozens of ancestor files for one
  // class (e.g. Eloquent's real `Model`, once `vendor/` is indexed) — caching
  // per FQN turns "every hover/definition/completion into a big hierarchy
  // recomputes it from scratch" into "computed once per class per session,"
  // invalidated automatically whenever any file reindexes (`SymbolIndex`'s
  // own `derivedCache`, not a separate cache this module has to manage).
  const cacheKey = `getAllMembers:${trimmedFqn}`;
  const cached = symbolIndex.getCached<InheritedMember[]>(cacheKey);
  if (cached) return cached;

  const seenFqns = new Set<string>();
  const seenMemberKeys = new Set<string>();
  const result: InheritedMember[] = [];

  function addIfNew(symbol: IndexedSymbol, declaringFqn: string): void {
    const key = memberKey(symbol);
    if (seenMemberKeys.has(key)) return;
    seenMemberKeys.add(key);
    result.push({ symbol, declaringFqn });
  }

  function visitTrait(traitFqn: string, usingClass: IndexedSymbol): void {
    const trimmed = traitFqn.replace(/^\\/, "");
    const targetUri = crossFileIndex.findDeclarationUri(trimmed);
    const targetFile = targetUri ? symbolIndex.getFileIndex(targetUri) : undefined;
    if (!targetFile) return;

    const traitShortName = classNameOf(trimmed);
    const excludedMethods = new Set(
      (usingClass.traitExclusions ?? []).filter((exclusion) => exclusion.trait === traitShortName).map((exclusion) => exclusion.method),
    );

    const traitMembers = ownMembersOf(targetFile, traitShortName);
    for (const member of traitMembers) {
      if (member.kind === "method" && excludedMethods.has(member.name)) continue;
      addIfNew(member, trimmed);
    }

    for (const alias of (usingClass.traitAliases ?? []).filter((entry) => entry.trait === traitShortName)) {
      const original = traitMembers.find((member) => member.kind === "method" && member.name === alias.method);
      if (original) addIfNew({ ...original, name: alias.alias }, trimmed);
    }
  }

  function visit(currentFqn: string): void {
    const trimmed = currentFqn.replace(/^\\/, "");
    if (seenFqns.has(trimmed)) return; // cycle guard — shouldn't happen in valid PHP, but stay defensive
    seenFqns.add(trimmed);

    const targetUri = crossFileIndex.findDeclarationUri(trimmed);
    const targetFile = targetUri ? symbolIndex.getFileIndex(targetUri) : undefined;
    if (!targetFile) return;

    const containerShortName = classNameOf(trimmed);
    const containerSymbol = targetFile.symbols.find((symbol) => !symbol.containerName && symbol.name === containerShortName);
    if (!containerSymbol) return;

    for (const member of ownMembersOf(targetFile, containerShortName)) addIfNew(member, trimmed);

    for (const traitName of containerSymbol.traitNames ?? []) {
      visitTrait(resolveAncestorFqn(targetFile, containerSymbol, traitName), containerSymbol);
    }

    const ancestorNames = [
      ...(containerSymbol.extends ? [containerSymbol.extends] : []),
      ...(containerSymbol.extendsNames ?? []),
      ...(containerSymbol.implementsNames ?? []),
    ];
    for (const ancestorName of ancestorNames) {
      visit(resolveAncestorFqn(targetFile, containerSymbol, ancestorName));
    }

    // Fase 15: `@mixin Foo` — a generic PHPStorm/phpDocumentor docblock
    // convention (not Laravel-specific — it just happens to be how a
    // Facade's own real class often documents what it forwards to), read
    // the same way any other ancestor is: own+inherited members of `Foo`
    // recursively, same "nearest wins" precedence (this class's own
    // members, visited above, already took every name they had).
    for (const mixinName of containerSymbol.docBlock?.mixins ?? []) {
      visit(resolveAncestorFqn(targetFile, containerSymbol, mixinName));
    }
  }

  visit(trimmedFqn);
  symbolIndex.setCached(cacheKey, result);
  return result;
}

/**
 * Bug fix: does `fqn`'s own ancestor chain (`extends`/`implements`/traits/
 * `@mixin`, *not* `fqn` itself) reach anything that isn't indexed? `vendor/`
 * is never part of the workspace scan (Fase 2.1) — an Eloquent Model's real
 * ancestor (`Illuminate\Database\Eloquent\Model`) or a vendor trait
 * (`Illuminate\Database\Eloquent\SoftDeletes`) is exactly this shape. Any
 * caller wanting to say "this class definitely doesn't have member X" (e.g.
 * the "method not found" diagnostic) needs this to be `false` first — a
 * `true` here means `getAllMembers` genuinely can't see everything `fqn` has,
 * so absence there proves nothing. `fqn` itself failing to resolve is a
 * different, already-covered failure mode (an actually-missing class, not an
 * ancestor this project can't reach) and reports `false` here on purpose.
 */
export function hasUnresolvedAncestor(symbolIndex: SymbolIndex, crossFileIndex: CrossFileIndex, fqn: string): boolean {
  const seen = new Set<string>();
  let foundUnresolved = false;

  function visit(currentFqn: string, depth: number): void {
    if (foundUnresolved) return;
    const trimmed = currentFqn.replace(/^\\/, "");
    if (seen.has(trimmed)) return;
    seen.add(trimmed);

    const targetUri = crossFileIndex.findDeclarationUri(trimmed);
    const targetFile = targetUri ? symbolIndex.getFileIndex(targetUri) : undefined;
    const containerShortName = classNameOf(trimmed);
    const containerSymbol = targetFile?.symbols.find((symbol) => !symbol.containerName && symbol.name === containerShortName);

    if (!containerSymbol || !targetFile) {
      if (depth > 0) foundUnresolved = true;
      return;
    }

    const relatedNames = [
      ...(containerSymbol.extends ? [containerSymbol.extends] : []),
      ...(containerSymbol.extendsNames ?? []),
      ...(containerSymbol.implementsNames ?? []),
      ...(containerSymbol.traitNames ?? []),
      ...(containerSymbol.docBlock?.mixins ?? []),
    ];
    for (const name of relatedNames) {
      visit(resolveAncestorFqn(targetFile, containerSymbol, name), depth + 1);
    }
  }

  visit(fqn, 0);
  return foundUnresolved;
}

/**
 * Fase 3.11: is `fqn` the same class as `ancestorFqn`, or does it descend from
 * it via `extends`/`implements`? Used for visibility ("respeitar
 * visibilidade"): a `protected` member is reachable from the declaring class
 * itself or any subclass, not from unrelated code. Traits aren't ancestors in
 * this sense (a trait's members become the using class's own), so this only
 * walks `extends`/`implements`.
 */
export function isSameOrDescendantOf(
  symbolIndex: SymbolIndex,
  crossFileIndex: CrossFileIndex,
  fqn: string,
  ancestorFqn: string,
): boolean {
  const target = ancestorFqn.replace(/^\\/, "");
  const seen = new Set<string>();

  function visit(currentFqn: string): boolean {
    const trimmed = currentFqn.replace(/^\\/, "");
    if (trimmed === target) return true;
    if (seen.has(trimmed)) return false;
    seen.add(trimmed);

    const targetUri = crossFileIndex.findDeclarationUri(trimmed);
    const targetFile = targetUri ? symbolIndex.getFileIndex(targetUri) : undefined;
    if (!targetFile) return false;

    const containerShortName = classNameOf(trimmed);
    const containerSymbol = targetFile.symbols.find((symbol) => !symbol.containerName && symbol.name === containerShortName);
    if (!containerSymbol) return false;

    const ancestorNames = [
      ...(containerSymbol.extends ? [containerSymbol.extends] : []),
      ...(containerSymbol.extendsNames ?? []),
      ...(containerSymbol.implementsNames ?? []),
    ];
    return ancestorNames.some((name) => visit(resolveAncestorFqn(targetFile, containerSymbol, name)));
  }

  return visit(fqn);
}
