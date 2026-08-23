import type { CompletionItem, Location, Position } from "vscode-languageserver-types";

// Re-exported so a plugin package only needs `@php-code-sense/shared` to
// implement `FrameworkPlugin`'s hook signatures, not a direct LSP types dependency.
export type { CompletionItem, Location, Position };

/** A resolved location inside a workspace file, independent of any LSP request context. */
export interface SymbolLocation {
  uri: string;
  line: number;
  character: number;
}

/** A method/property a class effectively has beyond what's declared or documented — e.g. Eloquent's `$fillable`-derived attributes. */
export interface VirtualMember {
  name: string;
  kind: "method" | "property";
  isStatic?: boolean;
  /** Raw type text (e.g. `"string"`, `"int|null"`) — parse with the core's own type parser if structure is needed. */
  type?: string;
}

/**
 * Read-only query access into the core's already-built Symbol Table, handed to
 * every hook call — this is how a plugin resolves anything real (a plugin gets
 * no other access to the running index). Exposing *queries* here doesn't leak
 * framework knowledge into the server; the server still knows nothing about
 * what a plugin does with the answers.
 */
export interface PluginContext {
  /** Where a class/interface/trait/enum is declared, if it's indexed (workspace or already-loaded stubs) — not vendor packages the workspace scan doesn't reach. */
  findClassLocation(fqn: string): Location | undefined;
  /** Is `fqn` the same class as `ancestorFqn`, or does it descend from it via `extends`/`implements`? */
  isSameOrDescendantOf(fqn: string, ancestorFqn: string): boolean;
  /** `fqn`'s own `extends` target, already resolved to a FQN — `undefined` if it doesn't extend anything (indexed). */
  getSuperclassFqn(fqn: string): string | undefined;
  /** A property's literal initializer, when it's a plain array of string literals (e.g. `protected $fillable = ['title', 'body'];`) — `undefined` otherwise, including when the property or its value isn't found. */
  getPropertyStringArrayValues(fqn: string, propertyName: string): string[] | undefined;
  /** Every string-literal argument equal to `value`, passed as argument to a call whose short name is `functionName` (bare function or method), across the whole indexed workspace — e.g. every `->name('posts.show')`. */
  findCallArgumentReferences(functionName: string, value: string): SymbolLocation[];
  /** A file at `relativePath` (from the workspace root), if it exists on disk — `undefined` if it doesn't, or no workspace root is known. Not limited to indexed `.php` files (e.g. `.blade.php` isn't PHP-indexed but still resolvable this way). */
  resolveWorkspaceFile(relativePath: string): SymbolLocation | undefined;
  /**
   * String keys "provided" alongside the call whose short name is `functionName`
   * and whose first argument is the string literal `firstArgumentValue` — read
   * from a later plain keyed-array-literal argument (string keys only) or a
   * `compact('a', 'b')`-style argument — across the whole workspace. Empty if no
   * such call is found, or its data argument isn't in a recognized shape. E.g.
   * `getCallDataKeys("view", "welcome")` for `view('welcome', ['title' => ...])`.
   */
  getCallDataKeys(functionName: string, firstArgumentValue: string): string[];
  /** The raw text of a document by URI — an open editor buffer's live content if there is one, otherwise its on-disk content. `undefined` if the file doesn't exist and isn't open. */
  getDocumentText(uri: string): string | undefined;
  /** `uri`'s path relative to the workspace root, POSIX-style (forward slashes) — `undefined` if it's outside the root or no root is known. */
  relativePathOf(uri: string): string | undefined;
  /** Fase 10: `fqn`'s own declared method names — not inherited ones. Lets a plugin scan a class's own methods (e.g. to recognize which ones are Eloquent relations) without reaching into the server's internal Symbol Table. */
  getOwnMethodNames(fqn: string): string[];
  /**
   * Fase 10: the short name of the function/method enclosing `position`, if
   * any (e.g. `"rules"` for a cursor inside a `FormRequest::rules()` body) —
   * lets a plugin condition a completion/hover on "which method is this
   * string literal inside", without the core knowing why that matters.
   */
  findEnclosingMethodName(uri: string, position: Position): string | undefined;
  /**
   * Fase 10: when `fqn`'s method `methodName` has a body that's just a single
   * `return $this-><call>(...);`, the bare name of that inner call and — only
   * when its first argument is a `X::class` constant — that class's bare
   * name. `undefined` for any other method shape (multiple statements, not a
   * `$this->` call, first argument not `::class`, method not found). This is
   * a purely syntactic fact about the method body — recognizing that
   * `<call>` means "this is a hasMany relation" is entirely up to the plugin.
   */
  getMethodReturnCall(fqn: string, methodName: string): { calleeMethodName: string; firstArgumentClassName?: string } | undefined;
  /**
   * Bug fix: when `fqn`'s method `methodName` has a body that's just a single
   * `return X::class;`, `X`'s FQN (already resolved via that file's own
   * namespace/`use` table) — `undefined` for any other method shape (multiple
   * statements, not a bare `::class` constant, method not found). Same
   * "purely syntactic fact" philosophy as `getMethodReturnCall` — recognizing
   * that this method is named `getFacadeAccessor` and what that implies is
   * entirely up to the plugin.
   */
  getMethodReturnClassConstant(fqn: string, methodName: string): string | undefined;
  /**
   * Fase 15: every inner call captured from a closure passed as the last
   * argument to a call whose own short name is one of `outerCalleeNames` and
   * whose first argument is `outerFirstArgument`, across the whole indexed
   * workspace — e.g. `findClosureCalls(["create", "table"], "posts")` for
   * every column-defining call inside any `Schema::create('posts', function
   * (Blueprint $table) { $table->string('title'); ... })`/`Schema::table('posts', ...)`.
   * Framework-agnostic: the core has no idea this is a migration.
   */
  findClosureCalls(outerCalleeNames: readonly string[], outerFirstArgument: string): Array<{ methodName: string; firstArgumentValue?: string }>;
  /** Every file directly inside `relativeDirectory` (from the workspace root, non-recursive), as workspace-root-relative POSIX paths — empty if the directory doesn't exist. */
  listWorkspaceFiles(relativeDirectory: string): string[];
  /**
   * The value a call was chained onto, when that call is itself the receiver
   * of another call whose short name is `functionName` and first argument is
   * the string literal `value` — e.g. `findChainedCallArgument("name", "posts.show")`
   * returns `"/posts/{id}"` for `Route::get('/posts/{id}', ...)->name('posts.show')`.
   * `undefined` if no such call is found, or it isn't chained this way.
   */
  findChainedCallArgument(functionName: string, value: string): string | undefined;
  /**
   * Fase 16: every string-literal value passed as the *first* argument to a
   * call whose short name is `functionName`, across the whole indexed
   * workspace — e.g. `findCallArgumentValues("directive")` lists every
   * `Blade::directive('name', ...)` registration's own `'name'`, wherever in
   * the project it's registered. Framework-agnostic: works for any
   * `X::method('literal', ...)` shape (an unrelated method literally named
   * `directive` would also match — accepted gap, same as elsewhere in this
   * API the core doesn't know which calls are "real").
   */
  findCallArgumentValues(functionName: string): string[];
}

/** A string-literal call argument at the cursor (e.g. `route('posts.show')`) — `value` is the string itself, `functionName` the call's short name. */
export interface MagicStringReference {
  functionName: string;
  argumentIndex: number;
  value: string;
}

/** Markdown hover content a plugin contributes — `hover.ts` wraps this into a real LSP `Hover` at the range the core already found. */
export interface PluginHoverContent {
  contents: string;
}

/**
 * Contract a framework layer (e.g. the Laravel plugin) implements to extend the
 * core language server without the server knowing anything about that framework.
 * Every hook is optional — a plugin only implements what it contributes.
 */
export interface FrameworkPlugin {
  name: string;
  resolveSymbol?(reference: string, from: SymbolLocation, context: PluginContext): Location | undefined;
  provideCompletionItems?(uri: string, position: Position, context: PluginContext): CompletionItem[];
  provideDefinition?(uri: string, position: Position, context: PluginContext): Location | undefined;
  /** Additional methods/properties `fqn` effectively has, beyond what's declared/documented. */
  provideVirtualMembers?(fqn: string, context: PluginContext): VirtualMember[];
  /** Resolve a string-literal call argument (e.g. `route('posts.show')`, `view('admin.dashboard')`) to wherever it points — `undefined` if this plugin doesn't recognize `reference.functionName`. */
  resolveMagicString?(reference: MagicStringReference, from: SymbolLocation, context: PluginContext): Location | undefined;
  /** Fase 10: hover content this plugin can offer at `position` (e.g. a validation rule's description) — tried before the core's own hover fallback. */
  provideHover?(uri: string, position: Position, context: PluginContext): PluginHoverContent | undefined;
  /** Fase 11: whether calling `methodName` on an array/collection-typed value yields a single element of it (e.g. Eloquent's `Collection::first()`) — lets the core "chain into" a plugin's collection convention (`$post->comments->first()->title`) without knowing what the collection class actually is. */
  isCollectionElementAccessor?(methodName: string): boolean;
  /**
   * Bug fix: whether this plugin recognizes `reference` as *something real*
   * (e.g. a Laravel Facade like `Auth`/`DB`/`Route`), even when it can't
   * resolve it to an actual indexed `Location` (its real target class
   * typically lives in `vendor/`, which a workspace scan never reaches).
   * Without this, "class not found" diagnostics (7.2) had no way to tell
   * "genuinely undeclared" apart from "a recognized Facade whose target just
   * isn't indexed" — every single Facade reference in a real Laravel
   * codebase misfired as an error, since `resolveSymbol`'s `undefined`
   * already means both "not a Facade" *and* "is one, but unresolved".
   */
  recognizesReference?(reference: string, context: PluginContext): boolean;
  /**
   * Bug fix: when `fqn` is used as a static-access receiver (`Foo::bar()`),
   * the class whose real members should be resolved instead — e.g. a Laravel
   * Facade forwards to whatever `getFacadeAccessor()` names, since the Facade
   * class itself typically declares no real members of its own at all.
   * `undefined` when this plugin has no opinion (resolution proceeds against
   * `fqn` itself, unchanged).
   */
  redirectStaticReceiverFqn?(fqn: string, context: PluginContext): string | undefined;
}
