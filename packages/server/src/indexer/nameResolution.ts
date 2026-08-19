export function fqnOf(namespace: string | undefined, className: string): string {
  return namespace ? `${namespace}\\${className}` : className;
}

export interface NamespaceContext {
  namespace?: string;
  imports: Array<{ alias: string; fqn: string }>;
}

/**
 * Resolves a bare or partially-qualified name against `use` imports (2.3),
 * falling back to "same namespace as this file". No `self`/`static`/`parent`
 * handling here — that needs a `containerClassName` plus the class hierarchy,
 * which only `crossFileIndex.ts`'s `resolveReferenceFqn` has access to.
 *
 * Lives in its own dependency-free module so both `walk.ts` (resolving a
 * native class type-hint while it's still mid-parse, with only its own
 * `namespace`/`imports` in scope) and `crossFileIndex.ts` (resolving a
 * captured reference against a full `FileIndex`) can use it without either
 * importing the other — `walk.ts` → `crossFileIndex.ts` → `symbolIndex.ts` →
 * `walk.ts` would otherwise be a cycle.
 */
export function resolveBareNameFqn(context: NamespaceContext, name: string): string {
  if (name.startsWith("\\")) return name.slice(1);

  const separatorIndex = name.indexOf("\\");
  const firstSegment = separatorIndex === -1 ? name : name.slice(0, separatorIndex);
  const rest = separatorIndex === -1 ? "" : name.slice(separatorIndex);

  const imported = context.imports.find((entry) => entry.alias === firstSegment);
  if (imported) return imported.fqn + rest;

  return fqnOf(context.namespace, name);
}
