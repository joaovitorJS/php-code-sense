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
function provideAttributeVirtualMembers(fqn: string, context: PluginContext): VirtualMember[] {
  if (!isEloquentModel(fqn, context)) return [];

  const columns = context.getPropertyStringArrayValues(fqn, ATTRIBUTES_PROPERTY);
  return columns?.map((name) => ({ name, kind: "property" as const })) ?? [];
}

/** Whether a relation method's accessor (`$post->comments`) is a single related model or a collection of them — decides the virtual member's display/resolved type below. */
const RELATION_METHODS: Record<string, "one" | "many"> = {
  hasOne: "one",
  belongsTo: "one",
  morphOne: "one",
  morphTo: "one",
  hasMany: "many",
  belongsToMany: "many",
  morphMany: "many",
  morphToMany: "many",
  morphedByMany: "many",
};

/**
 * Fase 10.1: a method shaped like `public function comments() { return $this->hasMany(Comment::class); }`
 * is Eloquent's relation convention — recognized purely from the generic
 * `getMethodReturnCall` shape `PluginContext` exposes (no core knowledge of
 * "hasMany" involved). Accessed in real code as a property (`$post->comments`,
 * via Eloquent's `__get`), so it's exposed as `kind: "property"`, not
 * `"method"`, same as `$fillable` columns above.
 *
 * Scope: a singular relation (`belongsTo`/`hasOne`/...) resolves to the real
 * related model class, so `$post->author->name` chains normally through the
 * core's own property resolution — no new type modeling needed. A plural
 * relation (`hasMany`/...) surfaces as `RelatedModel[]` (Fase 11) — the
 * core's own array `PhpType` already knows how to chain `->first()`/`[0]`
 * into an `itemType`, via `isCollectionElementAccessor` below and the core's
 * `arrayAccess` handling, so this project still never stubs
 * `Illuminate\Database\Eloquent\Collection` as a real class. Remaining gaps:
 * `foreach ($post->comments as $c)` (would need block-scoped variable typing
 * the indexer doesn't have) and autocomplete suggesting `first()`/`last()`/etc.
 * right after `$post->comments->` (this only makes `->title` *resolve* once
 * typed, it doesn't teach completion to suggest the accessor names).
 */
function provideRelationVirtualMembers(fqn: string, context: PluginContext): VirtualMember[] {
  if (!isEloquentModel(fqn, context)) return [];

  const members: VirtualMember[] = [];

  for (const methodName of context.getOwnMethodNames(fqn)) {
    const call = context.getMethodReturnCall(fqn, methodName);
    if (!call) continue;

    const arity = RELATION_METHODS[call.calleeMethodName];
    if (!arity) continue;

    if (arity === "one" && call.firstArgumentClassName) {
      members.push({ name: methodName, kind: "property", type: call.firstArgumentClassName });
    } else if (arity === "many") {
      members.push({
        name: methodName,
        kind: "property",
        type: call.firstArgumentClassName ? `${call.firstArgumentClassName}[]` : "array",
      });
    }
  }

  return members;
}

/**
 * Fase 10.2: the query-builder methods every Eloquent Model has, whether or
 * not the project ran `ide-helper:generate` (Fase 4 already resolves these
 * for free when it did, via the generated `@method` docblock tags — this is
 * only the fallback for projects without one). `type: "static"` resolves back
 * to the model's own class (same substitution `self`/`static` already gets
 * from a real declared/docblock return type) — good enough for
 * `Post::where(...)->first()->title` to chain, without modeling a distinct
 * Builder type. Listed as `isStatic: true`: the common entry point is
 * `Post::method()`, even though Eloquent's `Model::__call` technically also
 * forwards these from a hydrated instance.
 */
const QUERY_BUILDER_SCALAR_METHOD_NAMES = [
  "where",
  "orWhere",
  "whereIn",
  "whereNotIn",
  "whereNull",
  "whereNotNull",
  "find",
  "findOrFail",
  "first",
  "firstOrFail",
  "firstOrCreate",
  "firstOrNew",
  "create",
  "update",
  "updateOrCreate",
  "with",
  "orderBy",
  "latest",
  "oldest",
];

/**
 * Fase 11: unlike the scalar methods above, these actually return a
 * Collection/paginator of Models, not a single Model — `type: "static[]"`
 * resolves to `RelatedModel[]` the same way a plural relation does, so
 * `Post::where(...)->get()->first()->title` chains through
 * `isCollectionElementAccessor` below instead of pretending `get()` hands
 * back a single Model directly.
 */
const QUERY_BUILDER_COLLECTION_METHOD_NAMES = ["get", "all", "paginate"];

function provideQueryBuilderVirtualMembers(fqn: string, context: PluginContext): VirtualMember[] {
  if (!isEloquentModel(fqn, context)) return [];

  return [
    ...QUERY_BUILDER_SCALAR_METHOD_NAMES.map((name) => ({ name, kind: "method" as const, isStatic: true, type: "static" })),
    ...QUERY_BUILDER_COLLECTION_METHOD_NAMES.map((name) => ({ name, kind: "method" as const, isStatic: true, type: "static[]" })),
  ];
}

/**
 * Fase 11: the Eloquent Collection methods that collapse a plural relation or
 * query-builder result down to a single element — wired to `FrameworkPlugin`'s
 * `isCollectionElementAccessor` hook so the core can chain
 * `$post->comments->first()->title` without knowing what a Collection is.
 */
const COLLECTION_ELEMENT_ACCESSOR_METHOD_NAMES = new Set(["first", "last", "firstOrFail", "sole", "pop", "shift", "find"]);

export function isEloquentCollectionElementAccessor(methodName: string): boolean {
  return COLLECTION_ELEMENT_ACCESSOR_METHOD_NAMES.has(methodName);
}

/** `App\Models\Post` → `"Post"`. */
function classNameOf(fqn: string): string {
  const lastSeparator = fqn.lastIndexOf("\\");
  return lastSeparator === -1 ? fqn : fqn.slice(lastSeparator + 1);
}

/** `PostComment` → `"post_comment"`. Doesn't handle acronyms (`HTTPClient` → `h_t_t_p_client`) — not a real concern for model class names. */
function toSnakeCase(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

// Just the common English pluralization rules Laravel's own convention relies
// on — no irregular plurals (`person` → `people`), same gap Eloquent itself
// only closes via an explicit `protected $table` override.
function pluralize(word: string): string {
  if (/[^aeiou]y$/i.test(word)) return `${word.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/i.test(word)) return `${word}es`;
  return `${word}s`;
}

const MIGRATIONS_DIRECTORY = "database/migrations";

// Laravel's own column-definition method names (`Blueprint::string()`, etc.)
// mapped to the scalar `PhpType` they produce — deliberately not exhaustive
// (no `json`/`uuid`/`date`/...): an unrecognized method name is just skipped,
// same "approximate hint beats none" tradeoff `$fillable` columns already
// accept by surfacing untyped.
const MIGRATION_COLUMN_SCALAR_TYPES: Record<string, string> = {
  string: "string",
  text: "string",
  char: "string",
  integer: "int",
  bigInteger: "int",
  unsignedBigInteger: "int",
  smallInteger: "int",
  boolean: "bool",
  decimal: "float",
  float: "float",
  double: "float",
};

/**
 * Fase 15: a model's columns as declared in its migration(s) — no
 * `$fillable`/docblock required. Table name is derived purely by Laravel's
 * own naming convention (snake_case + pluralized short class name); a model
 * overriding `protected $table` isn't read here (gap accepted, same class of
 * gap as the pluralizer's irregular-plural blind spot below). Aggregates
 * every `Schema::create`/`Schema::table` closure mentioning that table name,
 * anywhere in the workspace — a column later dropped via `dropColumn` still
 * shows up (no chronological schema reconstruction), same accepted gap as
 * `$fillable` never reflecting a later runtime mutation.
 */
function provideMigrationColumnVirtualMembers(fqn: string, context: PluginContext): VirtualMember[] {
  if (!isEloquentModel(fqn, context)) return [];
  if (context.listWorkspaceFiles(MIGRATIONS_DIRECTORY).length === 0) return [];

  const tableName = pluralize(toSnakeCase(classNameOf(fqn)));
  const seenColumnNames = new Set<string>();
  const members: VirtualMember[] = [];

  function addOnce(name: string, type: string): void {
    if (seenColumnNames.has(name)) return;
    seenColumnNames.add(name);
    members.push({ name, kind: "property", type });
  }

  for (const { methodName, firstArgumentValue } of context.findClosureCalls(["create", "table"], tableName)) {
    if (methodName === "timestamps") {
      addOnce("created_at", "string");
      addOnce("updated_at", "string");
    } else if (methodName === "softDeletes") {
      addOnce("deleted_at", "string");
    } else if (firstArgumentValue) {
      const scalarType = MIGRATION_COLUMN_SCALAR_TYPES[methodName];
      if (scalarType) addOnce(firstArgumentValue, scalarType);
    }
  }

  return members;
}

/**
 * Bug fix: the four sub-contributors above are independent and don't know
 * about each other, so the same column legitimately comes from more than one
 * in real code (`$fillable` *and* a migration both listing `address_name`,
 * say) — left uncombined, every such overlap doubled up verbatim in
 * `$model->` completion. Collisions are keyed by name+kind+static-ness (the
 * same fields `completion.ts` itself later filters/displays by); the
 * *migration* entry wins over `$fillable`'s when both exist, since it alone
 * carries a real `type` — `$fillable`'s never does.
 */
function dedupeByNameKindAndStatic(members: VirtualMember[]): VirtualMember[] {
  const byKey = new Map<string, VirtualMember>();
  for (const member of members) {
    const key = `${member.kind}:${Boolean(member.isStatic)}:${member.name}`;
    const existing = byKey.get(key);
    if (!existing || (!existing.type && member.type)) byKey.set(key, member);
  }
  return [...byKey.values()];
}

export function provideEloquentVirtualMembers(fqn: string, context: PluginContext): VirtualMember[] {
  return dedupeByNameKindAndStatic([
    ...provideAttributeVirtualMembers(fqn, context),
    ...provideRelationVirtualMembers(fqn, context),
    ...provideQueryBuilderVirtualMembers(fqn, context),
    ...provideMigrationColumnVirtualMembers(fqn, context),
  ]);
}
