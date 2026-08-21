import type { FrameworkPlugin, Location, PluginContext } from "@php-code-sense/shared";
import type { TypeDefinitionParams } from "vscode-languageserver/node";
import { findSymbolByFqn, resolveReferenceFqn, type CrossFileIndex } from "../indexer/crossFileIndex";
import { isPositionInRange, type SymbolIndex } from "../indexer/symbolIndex";
import { inferVariableTypeAtPosition } from "../types/propagation";
import type { PhpType } from "../types/phpType";

/**
 * Fase 17.4: digs through the `PhpType` shapes worth following to a
 * navigable class — `generic`'s own `base` (`Collection<Post>` → `Post`),
 * `nullable`'s `inner` (`Post|null` → `Post`, the common shape a `find()`-style
 * method returns), and `array`'s `itemType` (`Comment[]` → `Comment`, how a
 * plural Eloquent relation is typed since Fase 11) — a deliberate extension
 * beyond the plain `class` case `receiverClassFqn` (`propagation.ts`) already
 * unwraps, kept as its own function rather than widening that one (other
 * providers depend on its narrower, `class`-only behavior). `union`/
 * `intersection`/scalars/etc. have no single obvious class to jump to —
 * accepted gap, same as everywhere else this project declines to guess.
 */
export function classFqnOfType(type: PhpType | undefined): string | undefined {
  if (!type) return undefined;
  switch (type.kind) {
    case "class":
      return type.name;
    case "generic":
      return type.base;
    case "nullable":
      return classFqnOfType(type.inner);
    case "array":
      return type.itemType ? classFqnOfType(type.itemType) : undefined;
    default:
      return undefined;
  }
}

/**
 * Fase 17.4: `textDocument/typeDefinition` — deliberately scoped to
 * variables (including `$this`), matching the README's own wording
 * ("navegar pro tipo de uma variável"). Doesn't cover a property access
 * without a call (`$post->author`, no `()`) — `walk.ts` never captures a
 * positional reference for a bare `propertylookup` that isn't itself a
 * call's callee (only `visitMethodCall`, reached from inside `visitCall`,
 * creates one), so there's nothing at that position to resolve without a
 * new indexer capture — a bigger change than reusing what already exists,
 * and outside "a variable"'s own scope. Reads the raw `fileIndex.references`
 * (not `SymbolIndex.findSymbolAtPosition`, which strips `kind`) — same
 * lesson already applied in `rename.ts`/`documentHighlight.ts`.
 */
export function createTypeDefinitionHandler(
  index: SymbolIndex,
  crossFileIndex?: CrossFileIndex,
  plugins: readonly FrameworkPlugin[] = [],
  pluginContext?: PluginContext,
) {
  return (params: TypeDefinitionParams): Location | undefined => {
    if (!crossFileIndex) return undefined;

    const fileIndex = index.getFileIndex(params.textDocument.uri);
    if (!fileIndex) return undefined;

    const reference = fileIndex.references.find((ref) => ref.kind === "variable" && isPositionInRange(params.position, ref.range));
    if (!reference) return undefined;

    const fqn =
      reference.name === "this"
        ? reference.containerClassName
          ? resolveReferenceFqn(fileIndex, "self", reference.containerClassName)
          : undefined
        : classFqnOfType(
            inferVariableTypeAtPosition(
              index,
              crossFileIndex,
              fileIndex,
              reference.name,
              reference.range.start,
              reference.containerClassName,
              0,
              plugins,
              pluginContext,
            ),
          );
    if (!fqn) return undefined;

    const found = findSymbolByFqn(index, fqn);
    return found ? { uri: found.uri, range: found.symbol.nameRange } : undefined;
  };
}
