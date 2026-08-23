import type { Program } from "php-parser";
import type { Range } from "vscode-languageserver/node";
import { parseDocBlock, type DocBlock } from "./docblock";
import { resolveBareNameFqn } from "./nameResolution";
import { parseType, type PhpType } from "../types/phpType";

export type SymbolKind = "class" | "interface" | "trait" | "enum" | "function" | "method" | "property" | "constant" | "variable";
export type ReferenceKind = "call" | "name" | "variable" | "string-argument" | "method-call" | "static-call" | "use-import" | "include-path";

export interface SymbolModifiers {
  visibility?: "public" | "protected" | "private";
  isStatic?: boolean;
  isAbstract?: boolean;
  isFinal?: boolean;
  isReadonly?: boolean;
}

export interface TypedParameter {
  name: string;
  type?: PhpType;
}

export interface TraitAlias {
  trait: string;
  method: string;
  alias: string;
}

export interface TraitExclusion {
  trait: string;
  method: string;
}

export interface IndexedSymbol {
  name: string;
  kind: SymbolKind;
  range: Range;
  nameRange: Range;
  containerName?: string;
  /**
   * The namespace active where *this symbol itself* was declared — not
   * necessarily the file's only namespace: a single file can hold several
   * `namespace { ... }` blocks (rare in application code, but real — PHP core
   * stub files do this to declare both global and sub-namespaced classes).
   * Prefer this over `FileIndex.namespace` when computing a symbol's FQN.
   */
  namespace?: string;
  signature?: string;
  modifiers?: SymbolModifiers;
  /** For `kind: "class"` — the bare (not yet FQN-resolved) name in its `extends` clause, if any. */
  extends?: string;
  /** Fase 3.5: whatever `@param`/`@return`/`@var`/`@property`/`@method` tags its leading docblock had. */
  docBlock?: DocBlock;
  /** Fase 3.7 — for `kind: "function" | "method"`: each parameter's type, native hint preferred over a matching `@param`. */
  parameters?: TypedParameter[];
  /** Fase 3.7 — for `kind: "function" | "method"`: native return type-hint, falling back to `@return`. */
  returnType?: PhpType;
  /** Fase 3.7 — for `kind: "property"`: native type-hint, falling back to the statement's `@var`. */
  propertyType?: PhpType;
  /** Fase 4 — for `kind: "property"`: the literal values, when initialized to a plain array of string literals (e.g. `protected $fillable = ['title', 'body'];`). `undefined` if there's no initializer, or it's anything else. Framework-agnostic capture — a Laravel plugin decides what `$fillable`/`$hidden`/etc. *mean*. */
  arrayLiteralValues?: string[];
  /** Fase 3.9 — for `kind: "class" | "enum"`: bare (unresolved) interface names in its `implements` clause. */
  implementsNames?: string[];
  /** Fase 3.9 — for `kind: "interface"`: bare (unresolved) names in its (possibly multiple) `extends` clause. */
  extendsNames?: string[];
  /** Fase 3.9 — for `kind: "class" | "trait" | "enum"`: bare (unresolved) names from `use Trait1, Trait2;`. */
  traitNames?: string[];
  /** Fase 3.9 — `TraitB::method as aliasName` adaptations declared in this class's trait use. */
  traitAliases?: TraitAlias[];
  /** Fase 3.9 — `TraitA::method insteadof TraitB;` adaptations — the *losing* trait+method pairs to exclude. */
  traitExclusions?: TraitExclusion[];
  /**
   * Fase 10 — for `kind: "function" | "method"`, only when the body is a
   * single `return <expr>;` statement: the same syntactic description
   * `AssignmentEntry.source` already uses for an assignment's RHS, reused
   * here for a return statement's expression. Lets a plugin recognize a
   * method shaped like `return $this->hasMany(Comment::class);` (an Eloquent
   * relation) without the core knowing what that means — see
   * `PluginContext.getMethodReturnCall`.
   */
  returnExpression?: AssignmentSource;
}

export interface ReferenceEntry {
  /** For `kind: "string-argument"`/`"include-path"` — the string literal's own value, not an identifier name. */
  name: string;
  range: Range;
  kind: ReferenceKind;
  /** The class/interface/trait/enum lexically enclosing this reference, if any — what `self`/`static`/`parent` resolve against. */
  containerClassName?: string;
  /**
   * Only for `kind: "string-argument"` — the short name of the function/method
   * this string was passed to (e.g. `"route"` for `route('posts.show')`, or
   * `"name"` for `Route::get(...)->name('posts.show')`), and its 0-based
   * position among that call's arguments. Framework-agnostic capture: any
   * call's string-literal arguments are recorded this way; it's up to a
   * consumer (e.g. `laravel-plugin`) to recognize which function names it
   * cares about.
   */
  callFunctionName?: string;
  callArgumentIndex?: number;
  /**
   * Only on the `kind: "string-argument"` entry for a call's *first* argument —
   * string keys "provided" alongside it, read from a later plain keyed-array-
   * literal argument (string keys only) or a `compact('a', 'b')`-style
   * argument (e.g. `view('welcome', ['title' => $t])` or
   * `view('welcome', compact('title'))` → `["title"]`). `undefined` if there's
   * no such argument, or it's not in one of these two recognized shapes.
   */
  siblingDataKeys?: string[];
  /**
   * Only for `kind: "method-call"` (`$x->method()`) — the receiver's bare
   * variable name, when the receiver is a plain `$variable` (e.g. `"post"` for
   * `$post->save()`, or `"this"` for `$this->save()`). `undefined` for
   * anything else a receiver could be (a chained call, a property access,
   * ...). Note `"this"` is never actually *assigned*, so generic assignment-
   * based type inference (Fase 3.8) can't resolve it on its own — a consumer
   * needs to special-case it to the enclosing class directly (as Fase 7.2's
   * diagnostics do), the same way `self` already resolves.
   */
  receiverVariableName?: string;
  /**
   * Only for `kind: "method-call"`, and only when `receiverVariableName` is
   * unset — the property name when the receiver is itself a one-level
   * property access on `$this` (e.g. `"service"` for
   * `$this->service->method()`, a very common pattern for constructor-
   * promoted service/repository properties in Laravel controllers).
   * `undefined` for a property access on anything other than `$this`
   * (`$post->author->method()`) or more than one level deep — resolving
   * those would need general expression-type inference at the reference-
   * capture site, which this indexer doesn't do; `$this` alone is safe and
   * unambiguous, since its enclosing class is always known.
   */
  receiverThisPropertyName?: string;
  /**
   * Bug fix — only for `kind: "static-call"` (`Foo::method()`) — the bare
   * class name on the left of `::` (a class name, or `self`/`static`/
   * `parent`), same restriction `CallSiteEntry.receiverClassName` already
   * accepts for signature help. Lets Go to Definition/hover resolve the
   * receiver's real class the same way a method-call's receiver already does,
   * instead of leaving every static call's method name entirely unclickable.
   */
  receiverClassName?: string;
  /**
   * Fase 15 — only for `kind: "string-argument"`, when this call is itself
   * chained onto another call (`Route::get('/posts/{id}', ...)->name('posts.show')`
   * — the `'posts.show'` entry's callee is `.name`, whose receiver `.what` is
   * itself a `call`): that earlier call's own first argument, when it's a
   * string literal (`"/posts/{id}"`). Framework-agnostic: describes only
   * "the call this one is chained onto had a string as its first argument",
   * without knowing anything about routes.
   */
  chainedFirstArgumentValue?: string;
}

/** One `use` import: the local name code refers to it by, and the FQN it actually points to. */
export interface ImportEntry {
  alias: string;
  fqn: string;
}

/**
 * Fase 9.3: one call/`new` expression — enough to answer "which call is the
 * cursor inside, and at which argument" for signature help. `range` is the
 * whole call/`new` expression's own span (not just the argument list) —
 * nested calls (`foo(bar($x))`) naturally produce nested ranges, so
 * "innermost call containing the cursor" is just "the containing entry with
 * the smallest range", no extra bookkeeping needed.
 */
export interface CallSiteEntry {
  range: Range;
  argumentRanges: Range[];
  /** The function/method/class name being called (bare, not yet FQN-resolved). */
  calleeName: string;
  kind: "call" | "static-call" | "method-call" | "new";
  containerClassName?: string;
  /** For `kind: "method-call"` — the receiver's bare variable name, when it's a plain `$variable` (same restriction as `ReferenceEntry.receiverVariableName`). */
  receiverVariableName?: string;
  /** For `kind: "static-call"` — the bare name on the left of `::` (a class name, or `self`/`static`/`parent`). */
  receiverClassName?: string;
}

/**
 * Fase 3.8: the syntactic shape of an assignment's right-hand side — just
 * enough to resolve it into a `PhpType` *later*, once a `SymbolIndex` +
 * `CrossFileIndex` exist (walk.ts itself only ever sees one file in isolation).
 * `methodCall`/`propertyAccess` nest an inner `AssignmentSource` so a chain
 * like `$post->author()->name` resolves one hop at a time.
 */
export type AssignmentSource =
  | { kind: "new"; className: string }
  | { kind: "functionCall"; functionName: string }
  | { kind: "staticMethodCall"; className: string; methodName: string }
  /**
   * Bug fix — `X::class` on its own (not as a call/argument): a bare class-name
   * *string* magic constant, never a real object. Deliberately never resolved
   * to `{kind: "class", name: X}` by general variable-type propagation (that
   * would incorrectly make `$class->` suggest `X`'s members, when `$class` is
   * actually just a string) — only readable via the dedicated
   * `PluginContext.getMethodReturnClassConstant` fact-read (e.g. a Facade's
   * `getFacadeAccessor(): string { return Foo::class; }`).
   */
  | { kind: "classConstant"; className: string }
  | { kind: "variable"; variableName: string }
  | {
      kind: "methodCall";
      on: AssignmentSource;
      methodName: string;
      /** Fase 10 — only when this call's first argument is a `X::class` constant: `X`'s bare name. Framework-agnostic (any `$x->foo(Bar::class)` shape, not just Eloquent relations) — a plugin decides what that combination means. */
      firstArgumentClassName?: string;
    }
  | { kind: "propertyAccess"; on: AssignmentSource; propertyName: string }
  /** `$arr[0]`/`$arr['key']` — framework-agnostic: any `Foo[]`-typed expression indexed this way is a `Foo`, regardless of the actual index value. */
  | { kind: "arrayAccess"; on: AssignmentSource }
  | { kind: "literal"; type: PhpType }
  | { kind: "unknown" };

export interface AssignmentEntry {
  variableName: string;
  /** The whole assignment statement's range (`$x = new Post()`, left through right side). */
  range: Range;
  /** Fase 12 — just the left-hand `$variableName`'s own span, e.g. for placing an inlay type hint right after the variable name rather than at the end of the whole statement. */
  variableRange: Range;
  containerClassName?: string;
  source: AssignmentSource;
}

/**
 * Fase 14: a type narrowed inside an `if ($x instanceof Foo)`/`if (is_string($x))`
 * block's own body — `range` is that body's span, so a position query only
 * picks this up while actually inside it. Just another candidate
 * `inferVariableTypeAtPosition` (3.8) weighs alongside real assignments, not
 * a separate mechanism — see `propagation.ts`.
 */
export interface TypeGuardEntry {
  variableName: string;
  type: PhpType;
  range: Range;
  containerClassName?: string;
}

/**
 * Fase 15: one call whose last argument is a closure and whose first
 * argument is a string literal (e.g. `Schema::create('posts', function
 * (Blueprint $table) { ... })`) — fully framework-agnostic: the core has no
 * idea this is a migration. `innerCalls` lists every top-level statement
 * inside the closure's body that's a method call chain rooted at the
 * closure's own (first) parameter, keeping only the *innermost* call in
 * each chain (the one closest to the parameter variable — `string` in
 * `$table->string('title')->nullable()`), since that's the call whose first
 * argument (if any) names the "thing" (a column) the rest of the chain only
 * modifies.
 */
export interface ClosureCallEntry {
  /** The short name of the function/method the closure was passed to (`"create"`, `"table"`, ...). */
  outerCalleeName: string;
  /** That same call's own first argument, when it's a string literal (e.g. the table name). */
  outerFirstArgument: string;
  innerCalls: Array<{ methodName: string; firstArgumentValue?: string }>;
}

export interface WalkResult {
  symbols: IndexedSymbol[];
  references: ReferenceEntry[];
  namespace?: string;
  imports: ImportEntry[];
  assignments: AssignmentEntry[];
  callSites: CallSiteEntry[];
  typeGuards: TypeGuardEntry[];
  closureCalls: ClosureCallEntry[];
}

// php-parser's own types.d.ts is imprecise for some fields (e.g. Class.extends
// and Call.what are typed as Identifier but are actually "name" kind nodes at
// runtime — verified empirically). Traversal below dispatches on the real
// `kind` string and duck-types field access instead of trusting those types.
interface PhpPosition {
  line: number;
  column: number;
}
interface PhpLocation {
  start: PhpPosition;
  end: PhpPosition;
}
type AnyNode = Record<string, unknown> & { kind?: string; loc?: PhpLocation | null };

/** Fase 12: exported so providers that need to convert a raw `php-parser` node's `.loc` themselves (`selectionRange.ts`) don't reimplement this. */
export function toRange(loc: PhpLocation): Range {
  return {
    start: { line: loc.start.line - 1, character: loc.start.column },
    end: { line: loc.end.line - 1, character: loc.end.column },
  };
}

/** Fase 12: exported for the same reason as `toRange` — `selectionRange.ts` walks raw nodes generically, same duck-typing this file already relies on. */
export function isNode(value: unknown): value is AnyNode {
  return typeof value === "object" && value !== null && typeof (value as AnyNode).kind === "string";
}

function nodeName(node: AnyNode): string | undefined {
  return typeof node.name === "string" ? node.name : undefined;
}

/** Resolves a `Declaration.name`-shaped field (Identifier node, or occasionally a plain string). */
function nameOf(nameField: unknown, fallback: AnyNode): { name: string; range: Range } | undefined {
  if (typeof nameField === "string") {
    return fallback.loc ? { name: nameField, range: toRange(fallback.loc) } : undefined;
  }
  if (isNode(nameField)) {
    const name = nodeName(nameField);
    if (!name) return undefined;
    const loc = nameField.loc ?? fallback.loc;
    return loc ? { name, range: toRange(loc) } : undefined;
  }
  return undefined;
}

function typeNameOf(typeField: unknown): string | undefined {
  return isNode(typeField) ? nodeName(typeField) : undefined;
}

function bareNamesOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter(isNode).map(nodeName).filter((name): name is string => Boolean(name))
    : [];
}

/** Every item's own name-node in a list (an `implements`/interface `extends`/`use Trait, Trait2;` clause) already carries its own `.loc` — same shape as a class's single `extends`, just plural. */
function nameListNodes(value: unknown): AnyNode[] {
  return Array.isArray(value) ? value.filter(isNode) : [];
}

// Bug fix: a param with no native type hint (`$props` in `render(string
// $component, $props = [])`) but a matching `@param` docblock tag (a very
// common real-world pattern — the real type is a union PHP's syntax can't
// express, or the codebase predates native union types) previously showed
// up bare in hover's signature line, even though `parametersOf` below
// already resolves this same fallback for signature help. Native type wins
// when both exist, matching `parametersOf`'s own "native preferred" rule.
function parameterSignature(param: unknown, docBlock: DocBlock | undefined): string {
  if (!isNode(param)) return "";
  const info = nameOf(param.name, param);
  const paramName = `$${info?.name ?? "?"}`;
  const typeName = typeNameOf(param.type) ?? docBlock?.params.find((p) => p.name === paramName)?.type;
  return typeName ? `${typeName} ${paramName}` : paramName;
}

function classSignature(name: string, node: AnyNode): string {
  const extendsName = typeNameOf(node.extends);
  return extendsName ? `class ${name} extends ${extendsName}` : `class ${name}`;
}

// Reads whichever modifier fields the node actually has — php-parser spells the
// same concept differently across node types (`isFinal`/`final`, `isReadonly`/`readonly`).
function extractModifiers(node: AnyNode): SymbolModifiers | undefined {
  const modifiers: SymbolModifiers = {};
  if (typeof node.visibility === "string") modifiers.visibility = node.visibility as SymbolModifiers["visibility"];
  if (node.isStatic === true) modifiers.isStatic = true;
  if (node.isAbstract === true) modifiers.isAbstract = true;
  if (node.isFinal === true || node.final === true) modifiers.isFinal = true;
  if (node.isReadonly === true || node.readonly === true) modifiers.isReadonly = true;
  return Object.keys(modifiers).length > 0 ? modifiers : undefined;
}

// Uses the *last* leading comment block (closest to the declaration) in the
// rare case more than one precedes it; php-parser attaches raw text only —
// tag semantics are Fase 3.5's `parseDocBlock`'s job, not php-parser's.
function docBlockOf(node: AnyNode): DocBlock | undefined {
  const comments = node.leadingComments;
  if (!Array.isArray(comments) || comments.length === 0) return undefined;
  const last: unknown = comments[comments.length - 1];
  if (!isNode(last) || last.kind !== "commentblock" || typeof last.value !== "string") return undefined;
  return parseDocBlock(last.value, last.loc ? last.loc.start.line - 1 : undefined);
}

// `['title', 'body']` → ["title", "body"]; `undefined` for anything not a
// plain array of string literals (a key, a non-string entry, a variable, ...).
function stringArrayLiteralOf(node: unknown): string[] | undefined {
  if (!isNode(node) || node.kind !== "array" || !Array.isArray(node.items)) return undefined;

  const values: string[] = [];
  for (const item of node.items) {
    if (!isNode(item) || item.kind !== "entry" || item.key !== null) return undefined;
    const value = item.value;
    if (!isNode(value) || value.kind !== "string" || typeof value.value !== "string") return undefined;
    values.push(value.value);
  }
  return values;
}

function functionSignature(name: string, node: AnyNode, kind: "function" | "method", docBlock: DocBlock | undefined): string {
  const params = Array.isArray(node.arguments) ? node.arguments.map((param) => parameterSignature(param, docBlock)).join(", ") : "";
  const returnType = typeNameOf(node.type);
  const suffix = returnType ? `: ${returnType}` : "";
  if (kind === "method") {
    const visibility = typeof node.visibility === "string" ? node.visibility : "public";
    const staticPrefix = node.isStatic === true ? " static" : "";
    return `${visibility}${staticPrefix} function ${name}(${params})${suffix}`;
  }
  return `function ${name}(${params})${suffix}`;
}

export function walk(program: Program): WalkResult {
  const symbols: IndexedSymbol[] = [];
  const references: ReferenceEntry[] = [];
  const callSites: CallSiteEntry[] = [];
  const imports: ImportEntry[] = [];
  const assignments: AssignmentEntry[] = [];
  const typeGuards: TypeGuardEntry[] = [];
  const closureCalls: ClosureCallEntry[] = [];
  let namespace: string | undefined;
  // Tracks the class/interface/trait/enum we're lexically inside, independent of
  // `containerName` (which tracks a *declared symbol's* owner, e.g. a method's
  // class) — needed so a reference deep inside a method body can still resolve
  // `self`/`static`/`parent` against the right enclosing type (Fase 3.2).
  let currentClassName: string | undefined;
  // Fase 14: the enclosing class/interface/trait's own `@template` names (if
  // any) — a bare `@return T` inside one of its methods must NOT be resolved
  // to a FQN like any other bare class name would be (`resolveDocClassNames`),
  // since `T` here names a template parameter, not a real class; the
  // container's own docblock is already parsed by the time its body (where
  // its methods live) is visited, so this is available in time.
  let currentClassTemplateNames: ReadonlySet<string> = new Set();
  // Accumulates `use Trait1, Trait2 { ... }` data while inside a class/trait/enum
  // body, applied to that classlike's own symbol once its body finishes (Fase 3.9)
  // — `traituse` is a body statement, so this can't be known at push-time like
  // `extends`/`implements` can.
  let traitCollector: { names: string[]; aliases: TraitAlias[]; exclusions: TraitExclusion[] } | undefined;

  // php-parser's type-hint AST shapes, converted into Fase 3.6's PhpType model:
  // scalars/void/never/mixed/array arrive as "typereference" (reusing 3.6's own
  // string parser for the keyword), classes as "name" — resolved against
  // *this file's* current namespace/imports, same as any other reference,
  // since a native type-hint is subject to the same resolution rules — self/
  // static/parent as their own reference kinds (Fase 3.2 handles those for
  // expressions too), and PHP 8's native unions/intersections as
  // "uniontype"/"intersectiontype". Nested here (not top-level) specifically
  // to close over `namespace`/`imports` as they stand at this point in the walk.
  function typeNodeToPhpType(node: AnyNode): PhpType {
    switch (node.kind) {
      case "typereference":
        return parseType(typeof node.name === "string" ? node.name : "mixed");
      case "name":
        return typeof node.name === "string"
          ? { kind: "class", name: resolveBareNameFqn({ namespace, imports }, node.name) }
          : { kind: "mixed" };
      case "uniontype":
        return { kind: "union", types: (Array.isArray(node.types) ? node.types : []).filter(isNode).map(typeNodeToPhpType) };
      case "intersectiontype":
        return {
          kind: "intersection",
          types: (Array.isArray(node.types) ? node.types : []).filter(isNode).map(typeNodeToPhpType),
        };
      case "selfreference":
        return { kind: "self" };
      case "parentreference":
        return { kind: "parent" };
      case "staticreference":
        return { kind: "static" };
      default:
        return { kind: "mixed" };
    }
  }

  /** The native type-hint, wrapped as `nullable` when flagged — `undefined` only when there's no hint at all. */
  function nativeTypeOf(typeField: unknown, nullableFlag: unknown): PhpType | undefined {
    if (!isNode(typeField)) return undefined;
    const base = typeNodeToPhpType(typeField);
    return nullableFlag === true ? { kind: "nullable", inner: base } : base;
  }

  // Fase 14: a docblock's raw type text (`@param`/`@return`/`@var`) never
  // used to be resolved against *this file's* namespace/imports at all —
  // a bare `@return Post` (no `\`, relying on "same namespace as this
  // file", exactly how any other reference resolves) silently produced a
  // `{kind: "class", name: "Post"}` that could never match the real,
  // namespaced FQN. Harmless as long as nothing chained through it, but
  // generics/templates need to: `@return MyCollection<Post>`'s own `base`
  // *and* its `Post` type argument both have to resolve for
  // `MyCollection<Post>->first()` to land on the real `Post` class instead
  // of a dead-end bare name — so this resolves every class name found
  // anywhere in the parsed type, not just a generic's `base`.
  function resolveDocClassNames(type: PhpType): PhpType {
    if (type.kind === "class") {
      return currentClassTemplateNames.has(type.name) ? type : { kind: "class", name: resolveBareNameFqn({ namespace, imports }, type.name) };
    }
    if (type.kind === "generic") {
      return { kind: "generic", base: resolveBareNameFqn({ namespace, imports }, type.base), typeArguments: type.typeArguments.map(resolveDocClassNames) };
    }
    if (type.kind === "array" && (type.itemType || type.keyType)) {
      return {
        kind: "array",
        itemType: type.itemType && resolveDocClassNames(type.itemType),
        keyType: type.keyType && resolveDocClassNames(type.keyType),
      };
    }
    if (type.kind === "nullable") return { kind: "nullable", inner: resolveDocClassNames(type.inner) };
    if (type.kind === "union") return { kind: "union", types: type.types.map(resolveDocClassNames) };
    if (type.kind === "intersection") return { kind: "intersection", types: type.types.map(resolveDocClassNames) };
    return type;
  }

  function parseDocType(raw: string): PhpType {
    return resolveDocClassNames(parseType(raw));
  }

  function parametersOf(node: AnyNode, docBlock: DocBlock | undefined): TypedParameter[] | undefined {
    if (!Array.isArray(node.arguments)) return undefined;
    return node.arguments.filter(isNode).map((param): TypedParameter => {
      const info = nameOf(param.name, param);
      const paramName = info?.name ?? "?";
      const fromDoc = docBlock?.params.find((p) => p.name === `$${paramName}`);
      const type = nativeTypeOf(param.type, param.nullable) ?? (fromDoc ? parseDocType(fromDoc.type) : undefined);
      return { name: paramName, type };
    });
  }

  // PHP 8's constructor property promotion (`public readonly Foo $bar`, right
  // in the parameter list) declares a real class property — php-parser flags
  // it via the parameter's own `flags` (1=public, 2=protected, 4=private; 0 =
  // not promoted, a plain parameter), not through `propertystatement`/
  // `property`, which is the only shape `visitPropertyStatement` looks for.
  // Without this, `$this->service->method()` on a promoted property never
  // resolves — `findPropertyType` finds nothing to answer with.
  const PARAM_VISIBILITY: Record<number, SymbolModifiers["visibility"]> = { 1: "public", 2: "protected", 4: "private" };

  function promotedPropertiesOf(node: AnyNode, containerName: string | undefined): IndexedSymbol[] {
    if (!Array.isArray(node.arguments)) return [];
    const results: IndexedSymbol[] = [];
    for (const param of node.arguments) {
      if (!isNode(param) || typeof param.flags !== "number" || param.flags === 0 || !param.loc) continue;
      const info = nameOf(param.name, param);
      if (!info) continue;
      results.push({
        name: info.name,
        kind: "property",
        range: toRange(param.loc),
        nameRange: info.range,
        containerName,
        namespace,
        modifiers: { visibility: PARAM_VISIBILITY[param.flags], isReadonly: param.readonly === true },
        propertyType: nativeTypeOf(param.type, param.nullable),
      });
    }
    return results;
  }

  function visitChildren(children: unknown, containerName: string | undefined): void {
    if (Array.isArray(children)) {
      for (const child of children) visitNode(child, containerName);
    }
  }

  // Runs `body`, collecting any `traituse` inside it into a fresh collector, then
  // applies the result onto `classSymbol` (shared by visitClass/visitClassLike
  // since a class/trait/enum body can all contain `use Trait;` — an interface's
  // body cannot, but running this over it too is harmless: it'll just stay empty).
  function visitClassLikeBody(classSymbol: IndexedSymbol | undefined, body: unknown, className: string | undefined): void {
    const previousClassName = currentClassName;
    const previousTraitCollector = traitCollector;
    const previousTemplateNames = currentClassTemplateNames;
    currentClassName = className;
    traitCollector = { names: [], aliases: [], exclusions: [] };
    currentClassTemplateNames = new Set(classSymbol?.docBlock?.templates.map((t) => t.name));

    visitChildren(body, className);

    if (classSymbol && traitCollector.names.length > 0) classSymbol.traitNames = traitCollector.names;
    if (classSymbol && traitCollector.aliases.length > 0) classSymbol.traitAliases = traitCollector.aliases;
    if (classSymbol && traitCollector.exclusions.length > 0) classSymbol.traitExclusions = traitCollector.exclusions;

    traitCollector = previousTraitCollector;
    currentClassName = previousClassName;
    currentClassTemplateNames = previousTemplateNames;
  }

  function visitClass(node: AnyNode): void {
    const info = nameOf(node.name, node);
    const extendsName = isNode(node.extends) ? nodeName(node.extends) : undefined;
    const implementsNames = bareNamesOf(node.implements);
    let classSymbol: IndexedSymbol | undefined;
    if (info && node.loc) {
      classSymbol = {
        name: info.name,
        kind: "class",
        range: toRange(node.loc),
        nameRange: info.range,
        namespace,
        signature: classSignature(info.name, node),
        modifiers: extractModifiers(node),
        extends: extendsName,
        implementsNames: implementsNames.length > 0 ? implementsNames : undefined,
        docBlock: docBlockOf(node),
      };
      symbols.push(classSymbol);
    }
    const ext = node.extends;
    if (isNode(ext) && ext.loc) {
      const extName = nodeName(ext);
      if (extName) references.push({ name: extName, range: toRange(ext.loc), kind: "name", containerClassName: currentClassName });
    }
    // Fase 9.6: each `implements` item already has its own `.loc` — a navigable
    // reference here (same "name" kind as `extends` above) is what lets
    // find-references/rename reach a class's `implements Foo` clause, not just
    // its `extends`.
    for (const item of nameListNodes(node.implements)) {
      const name = nodeName(item);
      if (name && item.loc) references.push({ name, range: toRange(item.loc), kind: "name", containerClassName: currentClassName });
    }
    visitClassLikeBody(classSymbol, node.body, info?.name);
  }

  // Interfaces/traits/enums share the same "name + body" shape as a class but
  // have no abstract/final/readonly modifiers of their own. Interfaces can
  // `extends` several others (`node.extends` is an array here, unlike a
  // class's single one); enums can `implements`; only class/trait/enum bodies
  // can contain `use Trait;`.
  function visitClassLike(node: AnyNode, kind: "interface" | "trait" | "enum"): void {
    const info = nameOf(node.name, node);
    const extendsNames = kind === "interface" ? bareNamesOf(node.extends) : [];
    const implementsNames = kind === "enum" ? bareNamesOf(node.implements) : [];
    let classSymbol: IndexedSymbol | undefined;
    if (info && node.loc) {
      classSymbol = {
        name: info.name,
        kind,
        range: toRange(node.loc),
        nameRange: info.range,
        namespace,
        signature: `${kind} ${info.name}`,
        extendsNames: extendsNames.length > 0 ? extendsNames : undefined,
        implementsNames: implementsNames.length > 0 ? implementsNames : undefined,
        docBlock: docBlockOf(node),
      };
      symbols.push(classSymbol);
    }
    // Fase 9.6: same treatment as a class's `implements` above — interface
    // `extends`/enum `implements` items are their own name-nodes with a `.loc`.
    for (const item of [...nameListNodes(node.extends), ...nameListNodes(node.implements)]) {
      const name = nodeName(item);
      if (name && item.loc) references.push({ name, range: toRange(item.loc), kind: "name", containerClassName: currentClassName });
    }
    visitClassLikeBody(classSymbol, node.body, info?.name);
  }

  function visitTraitUse(node: AnyNode): void {
    // Fase 9.6: each `use Trait1, Trait2;` item is its own name-node with a
    // `.loc` — a navigable reference, same as `implements`/`extends` above.
    // Pushed regardless of `traitCollector` (which only matters for the
    // separate `traitNames`/alias/exclusion bookkeeping hierarchy.ts reads).
    for (const item of nameListNodes(node.traits)) {
      const name = nodeName(item);
      if (name && item.loc) references.push({ name, range: toRange(item.loc), kind: "name", containerClassName: currentClassName });
    }

    if (!traitCollector) return;
    traitCollector.names.push(...bareNamesOf(node.traits));

    const adaptations = Array.isArray(node.adaptations) ? node.adaptations : [];
    for (const adaptation of adaptations) {
      if (!isNode(adaptation)) continue;

      if (adaptation.kind === "traitprecedence") {
        const winningTrait = isNode(adaptation.trait) ? nodeName(adaptation.trait) : undefined;
        const method = isNode(adaptation.method) ? nodeName(adaptation.method) : undefined;
        if (!method) continue;
        for (const losingTrait of bareNamesOf(adaptation.instead)) {
          traitCollector.exclusions.push({ trait: losingTrait, method });
        }
        void winningTrait; // the winner needs no bookkeeping — simply not excluding it is enough
      } else if (adaptation.kind === "traitalias") {
        const trait = isNode(adaptation.trait) ? nodeName(adaptation.trait) : undefined;
        const method = isNode(adaptation.method) ? nodeName(adaptation.method) : undefined;
        const alias = isNode(adaptation.as) ? nodeName(adaptation.as) : undefined;
        if (trait && method && alias) traitCollector.aliases.push({ trait, method, alias });
      }
    }
  }

  function visitEnumCase(node: AnyNode, containerName: string | undefined): void {
    const info = nameOf(node.name, node);
    if (info && node.loc) {
      symbols.push({ name: info.name, kind: "constant", range: toRange(node.loc), nameRange: info.range, containerName, namespace });
    }
  }

  function visitClassConstant(node: AnyNode, containerName: string | undefined): void {
    const modifiers = extractModifiers(node);
    const docBlock = docBlockOf(node);
    const constants = Array.isArray(node.constants) ? node.constants : [];
    for (const constant of constants) {
      if (!isNode(constant)) continue;
      const info = nameOf(constant.name, constant);
      if (info && constant.loc) {
        symbols.push({
          name: info.name,
          kind: "constant",
          range: toRange(constant.loc),
          nameRange: info.range,
          containerName,
          namespace,
          modifiers,
          docBlock,
        });
      }
    }
  }

  // Fase 10: when a function/method's body is nothing but `return <expr>;`,
  // describe that expression the same syntactic way an assignment's RHS
  // already is — lets a plugin recognize a shape like `return $this->hasMany(Comment::class);`
  // (an Eloquent relation) via `PluginContext.getMethodReturnCall`, without
  // the core itself knowing what that shape means.
  function soleReturnExpression(bodyNode: unknown): AssignmentSource | undefined {
    if (!isNode(bodyNode) || bodyNode.kind !== "block" || !Array.isArray(bodyNode.children) || bodyNode.children.length !== 1) {
      return undefined;
    }
    const [statement] = bodyNode.children;
    if (!isNode(statement) || statement.kind !== "return" || statement.expr === null || statement.expr === undefined) {
      return undefined;
    }
    return describeAssignmentSource(statement.expr);
  }

  function visitFunctionLike(node: AnyNode, kind: "function" | "method", containerName: string | undefined): void {
    const info = nameOf(node.name, node);
    if (info && node.loc) {
      const docBlock = docBlockOf(node);
      symbols.push({
        name: info.name,
        kind,
        range: toRange(node.loc),
        nameRange: info.range,
        containerName,
        namespace,
        signature: functionSignature(info.name, node, kind, docBlock),
        modifiers: kind === "method" ? extractModifiers(node) : undefined,
        docBlock,
        parameters: parametersOf(node, docBlock),
        returnType: nativeTypeOf(node.type, node.nullable) ?? (docBlock?.returnType ? parseDocType(docBlock.returnType) : undefined),
        returnExpression: soleReturnExpression(node.body),
      });
    }
    if (kind === "method" && containerName) symbols.push(...promotedPropertiesOf(node, containerName));
    // descend into parameters (default-value expressions may contain calls) and the body
    visitChildren(node.arguments, info?.name ?? containerName);
    visitNode(node.body, info?.name ?? containerName);
  }

  // `public static int $count = 0;` puts visibility/isStatic/isAbstract/isFinal (and
  // the docblock, usually a `@var` tag) on the *statement* — shared across every
  // property it declares — while `readonly` is per-property.
  function visitPropertyStatement(node: AnyNode, containerName: string | undefined): void {
    const statementModifiers = extractModifiers(node);
    const statementDocBlock = docBlockOf(node);
    const properties = Array.isArray(node.properties) ? node.properties : [];
    for (const property of properties) {
      if (isNode(property)) visitProperty(property, containerName, statementModifiers, statementDocBlock);
    }
  }

  function visitProperty(
    node: AnyNode,
    containerName: string | undefined,
    statementModifiers?: SymbolModifiers,
    docBlock?: DocBlock,
  ): void {
    const info = nameOf(node.name, node);
    if (info && node.loc) {
      const ownModifiers = extractModifiers(node);
      const modifiers =
        statementModifiers || ownModifiers ? { ...statementModifiers, ...ownModifiers } : undefined;
      const propertyType = nativeTypeOf(node.type, node.nullable) ?? (docBlock?.varType ? parseDocType(docBlock.varType) : undefined);
      symbols.push({
        name: info.name,
        kind: "property",
        range: toRange(node.loc),
        nameRange: info.range,
        containerName,
        namespace,
        modifiers,
        docBlock,
        propertyType,
        arrayLiteralValues: stringArrayLiteralOf(node.value),
      });
    }
    visitNode(node.value, containerName);
  }

  /** The call's own short name regardless of callee shape: `bar(...)` → "bar", `Post::find(...)` → "find", `$x->name(...)` → "name". */
  function calleeShortName(callee: unknown): string | undefined {
    if (!isNode(callee)) return undefined;
    if (callee.kind === "name") return nodeName(callee);
    if (callee.kind === "staticlookup" || callee.kind === "propertylookup") {
      return isNode(callee.offset) ? nodeName(callee.offset) : undefined;
    }
    return undefined;
  }

  /** Fase 9.3: each argument expression's own range, in source order — used by signature help to compute which parameter index the cursor is at. */
  function argumentRangesOf(args: unknown): Range[] {
    return Array.isArray(args) ? args.filter(isNode).filter((arg) => arg.loc).map((arg) => toRange(arg.loc!)) : [];
  }

  /** The bare name on the left of a `::` (`Foo::bar()`) — a class name, or `self`/`static`/`parent`, which resolve the same way any other keyword reference does (Fase 3.2). */
  function bareReceiverClassName(node: unknown): string | undefined {
    if (!isNode(node)) return undefined;
    if (node.kind === "name") return nodeName(node);
    if (node.kind === "selfreference") return "self";
    if (node.kind === "staticreference") return "static";
    if (node.kind === "parentreference") return "parent";
    return undefined;
  }

  /** `Foo::class` — php-parser represents this as a `staticlookup` whose `.offset` is an `identifier` literally named `"class"`, not a real property/constant access. `undefined` for anything else (a real static call/property, a non-`::class` expression). */
  function classConstantNameOf(node: unknown): string | undefined {
    if (!isNode(node) || node.kind !== "staticlookup") return undefined;
    const offset = node.offset;
    if (!isNode(offset) || offset.kind !== "identifier" || offset.name !== "class") return undefined;
    return isNode(node.what) ? nodeName(node.what) : undefined;
  }

  // `['title' => $t, 'body' => $b]` → ["title", "body"]; `compact('title', 'body')` →
  // ["title", "body"]; `undefined` for anything else (unkeyed/mixed-key arrays, other calls, ...).
  function extractDataKeys(node: unknown): string[] | undefined {
    if (!isNode(node)) return undefined;

    if (node.kind === "array" && Array.isArray(node.items)) {
      const keys: string[] = [];
      for (const item of node.items) {
        if (!isNode(item) || item.kind !== "entry" || !isNode(item.key) || item.key.kind !== "string" || typeof item.key.value !== "string") {
          return undefined;
        }
        keys.push(item.key.value);
      }
      return keys;
    }

    if (node.kind === "call") {
      const callee = node.what;
      if (isNode(callee) && callee.kind === "name" && callee.name === "compact" && Array.isArray(node.arguments)) {
        const keys: string[] = [];
        for (const arg of node.arguments) {
          if (!isNode(arg) || arg.kind !== "string" || typeof arg.value !== "string") return undefined;
          keys.push(arg.value);
        }
        return keys;
      }
    }

    return undefined;
  }

  /** First argument's own string-literal value, when it is one — `undefined` for anything else (no arguments, a non-string first argument, ...). */
  function firstStringLiteralArgument(args: unknown): string | undefined {
    if (!Array.isArray(args) || args.length === 0) return undefined;
    const first = args[0];
    return isNode(first) && first.kind === "string" && typeof first.value === "string" ? first.value : undefined;
  }

  function captureStringArguments(functionName: string, args: unknown, chainedFirstArgumentValue: string | undefined): void {
    if (!Array.isArray(args)) return;
    args.forEach((arg, index) => {
      if (isNode(arg) && arg.kind === "string" && typeof arg.value === "string" && arg.loc) {
        references.push({
          name: arg.value,
          range: toRange(arg.loc),
          kind: "string-argument",
          containerClassName: currentClassName,
          callFunctionName: functionName,
          callArgumentIndex: index,
          siblingDataKeys: index === 0 ? extractDataKeys(args[1]) : undefined,
          chainedFirstArgumentValue: index === 0 ? chainedFirstArgumentValue : undefined,
        });
      }
    });
  }

  /** The closure's own first parameter's bare name (e.g. `"table"` for `function (Blueprint $table) { ... }`) — `undefined` if it takes none. */
  function closureParameterName(closure: AnyNode): string | undefined {
    const params = Array.isArray(closure.arguments) ? closure.arguments.filter(isNode) : [];
    const first = params[0];
    if (!first) return undefined;
    return nameOf(first.name, first)?.name;
  }

  // Follows a `$table->string('title')->nullable()`-style chain down to the
  // innermost call rooted directly at `$variableName` (`string`, not
  // `nullable`) — that's the call whose own first argument (if any) names
  // the "thing" (a column) the rest of the chain only further describes.
  function innermostVariableMethodCall(node: unknown, variableName: string): AnyNode | undefined {
    if (!isNode(node) || node.kind !== "call") return undefined;
    const callee = node.what;
    if (!isNode(callee) || callee.kind !== "propertylookup") return undefined;
    const receiver = callee.what;
    if (isNode(receiver) && receiver.kind === "variable" && receiver.name === variableName) return node;
    return innermostVariableMethodCall(receiver, variableName);
  }

  // Fase 15: `Schema::create('posts', function (Blueprint $table) { $table->string('title'); ... })`
  // — captured fully generically: the core never learns this is a migration,
  // only that "a call whose first argument is a string and last argument is
  // a closure had these method calls chained off its closure's own first
  // parameter, inside its body's top-level statements."
  function captureClosureCalls(outerCalleeName: string | undefined, args: unknown): void {
    if (!outerCalleeName || !Array.isArray(args) || args.length === 0) return;
    const last = args[args.length - 1];
    if (!isNode(last) || last.kind !== "closure") return;
    const outerFirstArgument = firstStringLiteralArgument(args);
    if (outerFirstArgument === undefined) return;

    const paramName = closureParameterName(last);
    if (!paramName) return;
    const body = last.body;
    if (!isNode(body) || body.kind !== "block" || !Array.isArray(body.children)) return;

    const innerCalls: Array<{ methodName: string; firstArgumentValue?: string }> = [];
    for (const statement of body.children) {
      if (!isNode(statement) || statement.kind !== "expressionstatement") continue;
      const innermost = innermostVariableMethodCall(statement.expression, paramName);
      if (!innermost) continue;
      const propertylookup = innermost.what as AnyNode;
      const offset = propertylookup.offset;
      if (!isNode(offset) || typeof offset.name !== "string") continue;
      innerCalls.push({ methodName: offset.name, firstArgumentValue: firstStringLiteralArgument(innermost.arguments) });
    }

    if (innerCalls.length > 0) closureCalls.push({ outerCalleeName, outerFirstArgument, innerCalls });
  }

  // Fase 15: only meaningful for a `propertylookup` callee whose own
  // receiver (`.what`) is itself a `call` with a string-literal first
  // argument (`Route::get('/posts/{id}', ...)->name(...)`) — anything else
  // (a plain call, a variable receiver, ...) yields `undefined`.
  function chainedFirstArgumentValueOf(callee: unknown): string | undefined {
    if (!isNode(callee) || callee.kind !== "propertylookup") return undefined;
    const receiver = callee.what;
    if (!isNode(receiver) || receiver.kind !== "call") return undefined;
    return firstStringLiteralArgument(receiver.arguments);
  }

  // `$post->save()` — the method name (`callee.offset`) as its own reference,
  // tagging the receiver's variable name when it's a plain `$variable` (the
  // only shape Fase 7's diagnostics can resolve a type for).
  // `$this->prop` — a one-level property access whose base is literally
  // `$this` (see `ReferenceEntry.receiverThisPropertyName`).
  function thisPropertyNameOf(node: AnyNode): string | undefined {
    if (node.kind !== "propertylookup") return undefined;
    const base = node.what;
    if (!isNode(base) || base.kind !== "variable" || base.name !== "this") return undefined;
    const offset = node.offset;
    return isNode(offset) && offset.kind === "identifier" && typeof offset.name === "string" ? offset.name : undefined;
  }

  function visitMethodCall(propertylookup: AnyNode): void {
    const offset = propertylookup.offset;
    if (!isNode(offset) || offset.kind !== "identifier" || typeof offset.name !== "string" || !offset.loc) return;

    const receiver = propertylookup.what;
    const receiverVariableName = isNode(receiver) && receiver.kind === "variable" && typeof receiver.name === "string" ? receiver.name : undefined;
    const receiverThisPropertyName = !receiverVariableName && isNode(receiver) ? thisPropertyNameOf(receiver) : undefined;

    references.push({
      name: offset.name,
      range: toRange(offset.loc),
      kind: "method-call",
      containerClassName: currentClassName,
      receiverVariableName,
      receiverThisPropertyName,
    });
  }

  // `Foo::bar()` — the method name (`callee.offset`) as its own reference,
  // mirroring `visitMethodCall` above. Skips the `Foo::class` shape (no
  // parens, never reaches `visitCall` at all) — this only ever sees a real
  // call, so `offset.name` is always a method name here, never `"class"`.
  function visitStaticMethodCall(staticlookup: AnyNode): void {
    const offset = staticlookup.offset;
    if (!isNode(offset) || offset.kind !== "identifier" || typeof offset.name !== "string" || !offset.loc) return;

    const receiverClassName = bareReceiverClassName(staticlookup.what);
    if (!receiverClassName) return;

    references.push({
      name: offset.name,
      range: toRange(offset.loc),
      kind: "static-call",
      containerClassName: currentClassName,
      receiverClassName,
    });
  }

  // Fase 9.3: the call site itself (range/arguments), regardless of callee
  // shape — pushed alongside whatever `ReferenceEntry` the shape already
  // produces, never replacing it.
  function pushCallSite(node: AnyNode, kind: CallSiteEntry["kind"], calleeName: string | undefined, extra?: Partial<CallSiteEntry>): void {
    if (!calleeName || !node.loc) return;
    callSites.push({
      range: toRange(node.loc),
      argumentRanges: argumentRangesOf(node.arguments),
      calleeName,
      kind,
      containerClassName: currentClassName,
      ...extra,
    });
  }

  function visitCall(node: AnyNode, containerName: string | undefined): void {
    const callee = node.what;
    if (isNode(callee) && callee.kind === "name" && callee.loc) {
      // plain call (`bar(5)`): the callee IS the name, record it directly as "call".
      const name = nodeName(callee);
      if (name) references.push({ name, range: toRange(callee.loc), kind: "call", containerClassName: currentClassName });
      pushCallSite(node, "call", name);
    } else {
      if (isNode(callee) && callee.kind === "propertylookup") {
        visitMethodCall(callee);
        const offset = callee.offset;
        const receiver = callee.what;
        pushCallSite(node, "method-call", isNode(offset) ? nodeName(offset) : undefined, {
          receiverVariableName: isNode(receiver) && receiver.kind === "variable" && typeof receiver.name === "string" ? receiver.name : undefined,
        });
      } else if (isNode(callee) && callee.kind === "staticlookup") {
        visitStaticMethodCall(callee);
        pushCallSite(node, "static-call", isNode(callee.offset) ? nodeName(callee.offset) : undefined, {
          receiverClassName: bareReceiverClassName(callee.what),
        });
      }
      // static call (`Post::find(1)`) or other calleee shape: descend generically so the
      // "name" case below picks up the class name nested inside (e.g. a staticlookup's `.what`).
      visitNode(callee, containerName);
    }
    const shortName = calleeShortName(callee);
    if (shortName) captureStringArguments(shortName, node.arguments, chainedFirstArgumentValueOf(callee));
    captureClosureCalls(shortName, node.arguments);
    visitChildren(node.arguments, containerName);
  }

  // `new Foo(1, 2)` — descends generically for the class-name reference (same
  // as before this call site was tracked at all: `new`'s `.what` is usually a
  // "name" node, occasionally `self`/`static`/a dynamic `$expr`) and captures
  // a call site only when the callee resolves to a bare name (a dynamic
  // `new $class()` has no `calleeName`, so `pushCallSite` is a no-op for it).
  function visitNew(node: AnyNode, containerName: string | undefined): void {
    const classNameNode = node.what;
    visitNode(classNameNode, containerName);
    pushCallSite(node, "new", bareReceiverClassName(classNameNode));
    visitChildren(node.arguments, containerName);
  }

  function visitVariable(node: AnyNode): void {
    if (typeof node.name === "string" && node.loc) {
      references.push({ name: node.name, range: toRange(node.loc), kind: "variable", containerClassName: currentClassName });
    }
  }

  // Purely syntactic — doesn't resolve anything, just describes the RHS shape
  // (`new X`, `f()`, `X::m()`, `$other`, `$x->m()`, `$x->p`, a literal, or
  // anything else) for Fase 3.8's post-indexing propagation step to resolve.
  function describeAssignmentSource(node: unknown): AssignmentSource {
    if (!isNode(node)) return { kind: "unknown" };

    switch (node.kind) {
      case "new": {
        const className = isNode(node.what) ? nodeName(node.what) : undefined;
        return className ? { kind: "new", className } : { kind: "unknown" };
      }
      case "variable":
        return typeof node.name === "string" ? { kind: "variable", variableName: node.name } : { kind: "unknown" };
      case "number":
        return { kind: "literal", type: { kind: "scalar", name: "int" } };
      case "string":
        return { kind: "literal", type: { kind: "scalar", name: "string" } };
      case "boolean":
        return { kind: "literal", type: { kind: "scalar", name: "bool" } };
      case "array":
        return { kind: "literal", type: { kind: "array" } };
      case "call": {
        const callee = node.what;
        if (isNode(callee) && callee.kind === "name" && typeof callee.name === "string") {
          return { kind: "functionCall", functionName: callee.name };
        }
        if (isNode(callee) && callee.kind === "staticlookup") {
          const classRef = isNode(callee.what) ? nodeName(callee.what) : undefined;
          const methodName = isNode(callee.offset) ? nodeName(callee.offset) : undefined;
          if (classRef && methodName) return { kind: "staticMethodCall", className: classRef, methodName };
        }
        if (isNode(callee) && callee.kind === "propertylookup") {
          const methodName = isNode(callee.offset) ? nodeName(callee.offset) : undefined;
          if (methodName) {
            const firstArgument = Array.isArray(node.arguments) ? node.arguments[0] : undefined;
            return {
              kind: "methodCall",
              on: describeAssignmentSource(callee.what),
              methodName,
              firstArgumentClassName: classConstantNameOf(firstArgument),
            };
          }
        }
        return { kind: "unknown" };
      }
      case "propertylookup": {
        const propertyName = isNode(node.offset) ? nodeName(node.offset) : undefined;
        return propertyName ? { kind: "propertyAccess", on: describeAssignmentSource(node.what), propertyName } : { kind: "unknown" };
      }
      case "offsetlookup":
        return { kind: "arrayAccess", on: describeAssignmentSource(node.what) };
      case "staticlookup": {
        const className = classConstantNameOf(node);
        return className ? { kind: "classConstant", className } : { kind: "unknown" };
      }
      default:
        return { kind: "unknown" };
    }
  }

  // Fase 14: `is_string($x)`/`is_int($x)`/etc. — recognized purely by callee
  // name + a single plain-variable argument, same restriction `visitMethodCall`/
  // `ReferenceEntry.receiverVariableName` already accept elsewhere (a
  // chained/complex expression isn't narrowed).
  const IS_FUNCTION_GUARD_TYPES: Record<string, PhpType> = {
    is_string: { kind: "scalar", name: "string" },
    is_int: { kind: "scalar", name: "int" },
    is_integer: { kind: "scalar", name: "int" },
    is_long: { kind: "scalar", name: "int" },
    is_float: { kind: "scalar", name: "float" },
    is_double: { kind: "scalar", name: "float" },
    is_bool: { kind: "scalar", name: "bool" },
    is_array: { kind: "array" },
    is_object: { kind: "scalar", name: "object" },
    is_callable: { kind: "scalar", name: "callable" },
    is_null: { kind: "scalar", name: "null" },
  };

  /**
   * Fase 14: the type guard(s) an `if` condition's test expression proves,
   * if any — `$var instanceof Foo` and `is_string($var)`-style calls
   * (against a single plain `$variable` argument, same restriction as
   * everywhere else a receiver/argument needs to be a bare variable), and
   * `&&` recursed into both sides (both must hold for the body to run, so
   * both narrow). `||` is deliberately NOT recursed into — it proves
   * nothing about either side individually holding inside the body.
   */
  function collectTypeGuards(node: unknown): Array<{ variableName: string; type: PhpType }> {
    if (!isNode(node)) return [];

    if (node.kind === "bin" && node.type === "&&") {
      return [...collectTypeGuards(node.left), ...collectTypeGuards(node.right)];
    }

    if (node.kind === "bin" && node.type === "instanceof") {
      const left = node.left;
      const right = node.right;
      if (isNode(left) && left.kind === "variable" && typeof left.name === "string" && isNode(right) && right.kind === "name" && typeof right.name === "string") {
        return [{ variableName: left.name, type: { kind: "class", name: resolveBareNameFqn({ namespace, imports }, right.name) } }];
      }
      return [];
    }

    if (node.kind === "call") {
      const callee = node.what;
      const args = node.arguments;
      if (isNode(callee) && callee.kind === "name" && typeof callee.name === "string" && Array.isArray(args) && args.length === 1) {
        const guardType = IS_FUNCTION_GUARD_TYPES[callee.name];
        const arg = args[0];
        if (guardType && isNode(arg) && arg.kind === "variable" && typeof arg.name === "string") {
          return [{ variableName: arg.name, type: guardType }];
        }
      }
    }

    return [];
  }

  function visitIf(node: AnyNode, containerName: string | undefined): void {
    const guards = collectTypeGuards(node.test);
    const body = node.body;
    if (guards.length > 0 && isNode(body) && body.loc) {
      const range = toRange(body.loc);
      for (const guard of guards) {
        typeGuards.push({ variableName: guard.variableName, type: guard.type, range, containerClassName: currentClassName });
      }
    }

    visitNode(node.test, containerName);
    visitNode(node.body, containerName);
    visitNode(node.alternate, containerName);
  }

  function visitAssign(node: AnyNode, containerName: string | undefined): void {
    const left = node.left;
    if (isNode(left) && left.kind === "variable" && typeof left.name === "string" && node.loc && left.loc) {
      assignments.push({
        variableName: left.name,
        range: toRange(node.loc),
        variableRange: toRange(left.loc),
        containerClassName: currentClassName,
        source: describeAssignmentSource(node.right),
      });
    }
    visitNode(node.left, containerName);
    visitNode(node.right, containerName);
  }

  // Fase 12: `require`/`require_once`/`include`/`include_once` — only when the
  // target is a plain string literal (not a dynamic expression like
  // `__DIR__ . '/foo.php'` or a variable), same kind of cut the project
  // already accepts elsewhere (e.g. Fase 10's one-level-deep `config()`
  // nesting) rather than evaluating arbitrary expressions. Reuses
  // `ReferenceEntry`/`"include-path"` instead of a new structure — a
  // `documentLink.ts` provider resolves the literal path relative to this
  // file's own directory.
  function visitInclude(node: AnyNode, containerName: string | undefined): void {
    const target = node.target;
    if (isNode(target) && target.kind === "string" && typeof target.value === "string" && target.loc) {
      references.push({ name: target.value, range: toRange(target.loc), kind: "include-path", containerClassName: currentClassName });
    }
    visitNode(target, containerName);
  }

  // Reached via generic fallback traversal wherever a bare class/type name
  // shows up: `new Post()`, `Post::find()`/`Post::class` (staticlookup's
  // `.what`), parameter/return/property type-hints, instanceof, catch types.
  function visitName(node: AnyNode): void {
    if (typeof node.name === "string" && node.loc) {
      references.push({ name: node.name, range: toRange(node.loc), kind: "name", containerClassName: currentClassName });
    }
  }

  // `self`/`static`/`parent` are their own node kinds in php-parser (not "name"),
  // but behave like a bare class-name reference for resolution purposes (Fase 3.2).
  function visitKeywordReference(node: AnyNode, name: string): void {
    if (node.loc) references.push({ name, range: toRange(node.loc), kind: "name", containerClassName: currentClassName });
  }

  // `use App\{Foo, Bar as Baz};` shares one groupPrefix ("App") across several
  // useitems; a plain `use Illuminate\...\Model;` is a usegroup of one item
  // with no prefix, where the item's own name is already the full path.
  function visitUseGroup(node: AnyNode): void {
    const groupPrefix = typeof node.name === "string" ? node.name : undefined;
    const items = Array.isArray(node.items) ? node.items : [];

    for (const item of items) {
      if (!isNode(item) || typeof item.name !== "string") continue;

      const fqn = groupPrefix ? `${groupPrefix}\\${item.name}` : item.name;
      const alias = isNode(item.alias) ? nodeName(item.alias) : undefined;
      imports.push({ alias: alias ?? item.name.split("\\").pop()!, fqn });

      // Also record the class-name segment as its own reference, so a rename
      // (Fase 7.3) or find-references picks up the `use` line itself, not just
      // the aliased/short name's usages elsewhere in the file. `item.loc` spans
      // just this item's own name text (e.g. "Models\Post", not the group's
      // "App\" prefix nor a trailing " as Alias") — the class's own segment
      // always sits at its *end*, so slicing from `item.loc.start` avoids ever
      // having to account for a trailing alias. Storing the FQN with a leading
      // "\" (PHP's own absolute-name syntax) makes `resolveBareNameFqn` return
      // it as-is, since a `use` path is already root-relative — never subject
      // to this file's own alias table the way a normal reference would be.
      if (item.loc) {
        const lastSegment = item.name.split("\\").pop()!;
        const nameStartColumn = item.loc.start.column + (item.name.length - lastSegment.length);
        const range: Range = {
          start: { line: item.loc.start.line - 1, character: nameStartColumn },
          end: { line: item.loc.start.line - 1, character: nameStartColumn + lastSegment.length },
        };
        references.push({ name: `\\${fqn}`, range, kind: "use-import" });
      }
    }
  }

  function visitNode(node: unknown, containerName: string | undefined): void {
    if (!isNode(node)) return;
    switch (node.kind) {
      case "program":
      case "block":
        visitChildren(node.children, containerName);
        return;
      case "namespace": {
        const hasName = typeof node.name === "string" && node.name.length > 0;
        if (node.withBrackets === true) {
          // `namespace Foo { ... }` / `namespace { ... }` — braced form. PHP
          // allows several such blocks in one file (rare in application code,
          // but real: PHP core stub files declare both global-namespace and
          // sub-namespaced classes this way), so scope this block's namespace
          // to just its own children and restore afterward.
          const previousNamespace = namespace;
          namespace = hasName ? (node.name as string) : undefined;
          visitChildren(node.children, containerName);
          namespace = previousNamespace;
        } else {
          // `namespace Foo;` — no braces. PHP forbids mixing this form with the
          // braced one in the same file, so this is the file's one and only
          // namespace, applying from here to EOF — nothing to restore.
          if (hasName) namespace = node.name as string;
          visitChildren(node.children, containerName);
        }
        return;
      }
      case "usegroup":
        visitUseGroup(node);
        return;
      case "name":
        visitName(node);
        return;
      case "selfreference":
        visitKeywordReference(node, "self");
        return;
      case "parentreference":
        visitKeywordReference(node, "parent");
        return;
      case "staticreference":
        visitKeywordReference(node, "static");
        return;
      case "class":
        visitClass(node);
        return;
      case "interface":
        visitClassLike(node, "interface");
        return;
      case "trait":
        visitClassLike(node, "trait");
        return;
      case "enum":
        visitClassLike(node, "enum");
        return;
      case "enumcase":
        visitEnumCase(node, containerName);
        return;
      case "traituse":
        visitTraitUse(node);
        return;
      case "classconstant":
      case "constantstatement":
        // top-level `const FOO = 1;` (constantstatement) has the same `.constants`
        // shape as a class constant, just with no visibility/final modifiers.
        visitClassConstant(node, containerName);
        return;
      case "function":
        visitFunctionLike(node, "function", containerName);
        return;
      case "method":
        visitFunctionLike(node, "method", containerName);
        return;
      case "propertystatement":
        visitPropertyStatement(node, containerName);
        return;
      case "property":
        visitProperty(node, containerName);
        return;
      case "call":
        visitCall(node, containerName);
        return;
      case "if":
        visitIf(node, containerName);
        return;
      case "new":
        visitNew(node, containerName);
        return;
      case "variable":
        visitVariable(node);
        return;
      case "assign":
        visitAssign(node, containerName);
        return;
      case "include":
        visitInclude(node, containerName);
        return;
      default:
        // Generic fallback for every other expression/statement kind (bin, return,
        // string, etc.) — descend into own properties that look like a node
        // or an array of nodes, without interpreting their meaning. This reaches
        // call/variable references buried in expressions without hand-enumerating
        // every expression shape php-parser produces (dozens of kinds, most of
        // which Phase 1 has no use for beyond "keep walking through them").
        for (const value of Object.values(node)) {
          if (isNode(value)) visitNode(value, containerName);
          else if (Array.isArray(value)) visitChildren(value, containerName);
        }
    }
  }

  visitNode(program, undefined);
  return { symbols, references, namespace, imports, assignments, callSites, typeGuards, closureCalls };
}
