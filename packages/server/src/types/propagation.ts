import type { FrameworkPlugin, PluginContext } from "@php-code-sense/shared";
import type { Position } from "vscode-languageserver/node";
import type { AssignmentSource } from "../indexer/walk";
import { resolveReferenceFqn, type CrossFileIndex } from "../indexer/crossFileIndex";
import { isPositionInRange, type FileIndex, type SymbolIndex } from "../indexer/symbolIndex";
import {
  findMethodReturnType,
  findPropertyType,
  inferFunctionCallType,
  inferNewExpressionType,
  inferStaticMethodCallType,
  redirectStaticReceiverFqn,
} from "./inference";
import type { PhpType } from "./phpType";

function isBeforeOrAt(a: Position, b: Position): boolean {
  return a.line < b.line || (a.line === b.line && a.character <= b.character);
}

/** Linear offset, big enough that no realistic line has more characters than this — lets "which candidate starts later" reduce to plain subtraction (same technique `signatureHelp.ts` already uses for call-site ranges). */
function linearOffset(position: Position): number {
  return position.line * 1_000_000 + position.character;
}

function classFqnOf(type: PhpType | undefined): string | undefined {
  if (type?.kind === "class") return type.name;
  // Fase 14: `Collection<Post>` chains the same way `Foo[]` already does —
  // the "class" side of a generic is its `base`, regardless of what its
  // type arguments are (those get threaded through separately, see
  // `genericTypeArguments` below).
  if (type?.kind === "generic") return type.base;
  return undefined;
}

function genericTypeArguments(type: PhpType | undefined): readonly PhpType[] {
  return type?.kind === "generic" ? type.typeArguments : [];
}

/** Whether some registered plugin recognizes `methodName` as "collapses an array/collection-typed receiver to one of its elements" (e.g. Eloquent's `Collection::first()`) — the core only knows arrays might have plugin-defined methods like this, never which names those are. */
function isCollectionElementAccessor(plugins: readonly FrameworkPlugin[], methodName: string): boolean {
  return plugins.some((plugin) => plugin.isCollectionElementAccessor?.(methodName));
}

const MAX_DEPTH = 10;

function resolveAssignmentSource(
  symbolIndex: SymbolIndex,
  crossFileIndex: CrossFileIndex,
  fileIndex: FileIndex,
  source: AssignmentSource,
  containerClassName: string | undefined,
  position: Position,
  depth: number,
  plugins: readonly FrameworkPlugin[],
  pluginContext: PluginContext | undefined,
): PhpType | undefined {
  if (depth > MAX_DEPTH) return undefined;

  switch (source.kind) {
    case "new":
      return inferNewExpressionType(fileIndex, source.className, containerClassName);
    case "functionCall":
      return inferFunctionCallType(symbolIndex, fileIndex, source.functionName, containerClassName);
    case "staticMethodCall":
      return inferStaticMethodCallType(
        symbolIndex,
        crossFileIndex,
        fileIndex,
        source.className,
        source.methodName,
        containerClassName,
        plugins,
        pluginContext,
      );
    case "literal":
      return source.type;
    case "variable":
      return inferVariableTypeAtPosition(
        symbolIndex,
        crossFileIndex,
        fileIndex,
        source.variableName,
        position,
        containerClassName,
        depth + 1,
        plugins,
        pluginContext,
      );
    case "methodCall": {
      const onType = resolveAssignmentSource(
        symbolIndex,
        crossFileIndex,
        fileIndex,
        source.on,
        containerClassName,
        position,
        depth + 1,
        plugins,
        pluginContext,
      );
      if (onType?.kind === "array" && onType.itemType && isCollectionElementAccessor(plugins, source.methodName)) {
        return onType.itemType;
      }
      const fqn = classFqnOf(onType);
      return fqn
        ? findMethodReturnType(symbolIndex, crossFileIndex, fqn, source.methodName, plugins, pluginContext, genericTypeArguments(onType))
        : undefined;
    }
    case "propertyAccess": {
      const onType = resolveAssignmentSource(
        symbolIndex,
        crossFileIndex,
        fileIndex,
        source.on,
        containerClassName,
        position,
        depth + 1,
        plugins,
        pluginContext,
      );
      const fqn = classFqnOf(onType);
      return fqn
        ? findPropertyType(symbolIndex, crossFileIndex, fqn, source.propertyName, plugins, pluginContext, genericTypeArguments(onType))
        : undefined;
    }
    case "arrayAccess": {
      const onType = resolveAssignmentSource(
        symbolIndex,
        crossFileIndex,
        fileIndex,
        source.on,
        containerClassName,
        position,
        depth + 1,
        plugins,
        pluginContext,
      );
      return onType?.kind === "array" ? onType.itemType : undefined;
    }
    case "classConstant":
      // `X::class` is a string, never a real object — see `AssignmentSource`'s
      // own doc comment for why this deliberately doesn't resolve to a class type.
      return undefined;
    case "unknown":
      return undefined;
  }
}

/**
 * Fase 3.8: "what type does `$variableName` have right before `position`" —
 * the simplest possible flow analysis, last-assignment-wins in textual order,
 * same file only. No general branch/loop-aware merging (an `if`/`else`
 * assigning two different types picks whichever one is textually last).
 *
 * Fase 14 adds exactly one branch-aware refinement, additively: a type guard
 * (`if ($x instanceof Foo)`/`is_string($x)`, `walk.ts`'s `TypeGuardEntry`) is
 * just another candidate alongside real assignments — its "start" is the
 * `if` body's own opening, and it only counts while `position` is actually
 * inside that body's range. Picking the candidate that starts *latest* (same
 * rule as before, just applied to a combined list) naturally lets a real
 * assignment *inside* the narrowed block override the guard, since its start
 * is later in the file — no separate "does this shadow the guard" check
 * needed. Only the `if`'s own true-branch narrows; `else`, negation, and a
 * guard "leaking" past the block on an early `return`/`throw` are all out of
 * scope (see README Fase 14).
 */
export function inferVariableTypeAtPosition(
  symbolIndex: SymbolIndex,
  crossFileIndex: CrossFileIndex,
  fileIndex: FileIndex,
  variableName: string,
  position: Position,
  containerClassName?: string,
  depth = 0,
  plugins: readonly FrameworkPlugin[] = [],
  pluginContext?: PluginContext,
): PhpType | undefined {
  if (depth > MAX_DEPTH) return undefined;

  const assignmentCandidates = fileIndex.assignments
    .filter(
      (assignment) =>
        assignment.variableName === variableName &&
        // Bug fix: hovering exactly on an assignment's own LHS (`$user =
        // ...`) used to resolve to nothing at all — the "after this
        // assignment's own end" rule below is right for every *other*
        // position (a variable's type from an assignment shouldn't count
        // until the assignment has textually finished), but right at the
        // LHS token itself, this exact assignment's own right-hand side is
        // unambiguously what's being asked about.
        (isBeforeOrAt(assignment.range.end, position) || isPositionInRange(position, assignment.variableRange)),
    )
    .map((assignment) => ({
      start: assignment.range.end,
      resolve: (): PhpType | undefined =>
        resolveAssignmentSource(
          symbolIndex,
          crossFileIndex,
          fileIndex,
          assignment.source,
          assignment.containerClassName ?? containerClassName,
          assignment.range.start,
          depth,
          plugins,
          pluginContext,
        ),
    }));

  const guardCandidates = fileIndex.typeGuards
    .filter((guard) => guard.variableName === variableName && isPositionInRange(position, guard.range))
    .map((guard) => ({ start: guard.range.start, resolve: (): PhpType | undefined => guard.type }));

  // Bug fix: a plain parameter (`function f(Address $address) {}`) was never
  // a type source at all before — only real `=` assignments and narrowing
  // guards were, so `$address->`/hover on an untouched parameter resolved to
  // nothing. `parametersOf` (walk.ts) already resolves a parameter's own
  // native-or-docblock type to a full FQN `PhpType`; anchoring this
  // candidate's "start" at the enclosing function's own start (always
  // earlier than anything inside its body) means a later real reassignment
  // of the same name still naturally wins via the same "latest start" pick
  // below, with no separate precedence logic needed.
  const enclosingFn = symbolIndex.findEnclosingFunctionSymbol(fileIndex.uri, position);
  const parameter = enclosingFn?.parameters?.find((candidate) => candidate.name === variableName);
  const parameterCandidates =
    parameter?.type && enclosingFn ? [{ start: enclosingFn.range.start, resolve: (): PhpType | undefined => parameter.type }] : [];

  const latest = [...assignmentCandidates, ...guardCandidates, ...parameterCandidates]
    .sort((a, b) => linearOffset(a.start) - linearOffset(b.start))
    .pop();

  return latest?.resolve();
}

/**
 * Fase 7.2 (moved here in Fase 9.4 so `rename.ts`'s method rename can reuse
 * it too, not just `diagnostics.ts`): the class FQN a method-call's receiver
 * resolves to, if any. `$this` is never actually *assigned* (`inferVariableTypeAtPosition`
 * only tracks assignments), so it needs its own resolution: it's always the
 * enclosing class itself, exactly what `self` already means via `resolveReferenceFqn`.
 */
export function receiverClassFqn(
  symbolIndex: SymbolIndex,
  crossFileIndex: CrossFileIndex,
  fileIndex: FileIndex,
  variableName: string,
  position: Position,
  containerClassName: string | undefined,
  plugins: readonly FrameworkPlugin[] = [],
  pluginContext?: PluginContext,
): string | undefined {
  if (variableName === "this") {
    return containerClassName ? resolveReferenceFqn(fileIndex, "self", containerClassName) : undefined;
  }
  const type = inferVariableTypeAtPosition(symbolIndex, crossFileIndex, fileIndex, variableName, position, containerClassName, 0, plugins, pluginContext);
  return type?.kind === "class" ? type.name : undefined;
}

/**
 * A method-call reference's receiver class FQN, whichever of the two shapes
 * `walk.ts` was able to capture it as (`receiverVariableName` — any plain
 * `$variable`, including `$this` itself — or `receiverThisPropertyName` —
 * `$this->prop`, one level). `undefined` for anything neither captured (a
 * chained call, a property access not rooted at `$this`, ...) — the caller
 * should treat that as "can't resolve", never guess. Shared by every
 * provider that needs a method-call's receiver type (diagnostics, rename,
 * document highlight, definition).
 */
export function resolveMethodCallReceiverFqn(
  symbolIndex: SymbolIndex,
  crossFileIndex: CrossFileIndex,
  fileIndex: FileIndex,
  reference: { receiverVariableName?: string; receiverThisPropertyName?: string; range: { start: Position }; containerClassName?: string },
  plugins: readonly FrameworkPlugin[] = [],
  pluginContext?: PluginContext,
): string | undefined {
  if (reference.receiverVariableName) {
    return receiverClassFqn(
      symbolIndex,
      crossFileIndex,
      fileIndex,
      reference.receiverVariableName,
      reference.range.start,
      reference.containerClassName,
      plugins,
      pluginContext,
    );
  }

  if (reference.receiverThisPropertyName && reference.containerClassName) {
    const selfFqn = resolveReferenceFqn(fileIndex, "self", reference.containerClassName);
    const propertyType = findPropertyType(
      symbolIndex,
      crossFileIndex,
      selfFqn,
      reference.receiverThisPropertyName,
      plugins,
      pluginContext,
    );
    return classFqnOf(propertyType);
  }

  return undefined;
}

/**
 * Bug fix: a static-call reference's (`Foo::bar()`) receiver class FQN,
 * resolved via that file's own namespace/`use` table and, when a plugin
 * recognizes it (e.g. a Laravel Facade), redirected to the class its real
 * members actually live on. Shared by `definition.ts` and `hover.ts` — the
 * two providers that resolve a static-call reference directly (rather than
 * through a `CallSiteEntry`, which `signatureHelp.ts`/`inlayHint.ts` use).
 */
export function resolveStaticCallReceiverFqn(
  fileIndex: FileIndex,
  reference: { receiverClassName?: string; containerClassName?: string },
  plugins: readonly FrameworkPlugin[] = [],
  pluginContext?: PluginContext,
): string | undefined {
  if (!reference.receiverClassName) return undefined;
  const fqn = resolveReferenceFqn(fileIndex, reference.receiverClassName, reference.containerClassName);
  return redirectStaticReceiverFqn(fqn, plugins, pluginContext);
}
