import type { PluginContext, VirtualMember } from "@php-code-sense/shared";

export const ELOQUENT_MODEL_FQN = "Illuminate\\Database\\Eloquent\\Model";

/**
 * Whether `fqn` is (or extends, transitively) Eloquent's base Model — works
 * even though `Illuminate\Database\Eloquent\Model` itself typically isn't
 * indexed (it lives in `vendor/`, which workspace scans skip): the ancestor
 * walk only needs to reach a matching FQN *string*, not resolve it further.
 */
export function isEloquentModel(fqn: string, context: PluginContext): boolean {
  return context.isSameOrDescendantOf(fqn, ELOQUENT_MODEL_FQN);
}

// `$fillable` is Eloquent's usual source of mass-assignable column names;
// `$guarded` is the inverse convention (rarer, and doesn't literally enumerate
// fields on its own), so it's not read as a fallback here — that would surface
// the *excluded* columns as if they were the actual attributes.
const ATTRIBUTES_PROPERTY = "fillable";

/**
 * Fase 4.3: Eloquent models expose their `$fillable` columns as magic
 * `__get`/`__set` attributes — not real declared properties. Types aren't
 * inferable this way (no migration/cast reading here), so they surface
 * untyped; still far more useful for `$post->title`-style completion than
 * nothing at all.
 */
export function provideEloquentVirtualMembers(fqn: string, context: PluginContext): VirtualMember[] {
  if (!isEloquentModel(fqn, context)) return [];

  const columns = context.getPropertyStringArrayValues(fqn, ATTRIBUTES_PROPERTY);
  return columns?.map((name) => ({ name, kind: "property" as const })) ?? [];
}
