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
}

/** A string-literal call argument at the cursor (e.g. `route('posts.show')`) — `value` is the string itself, `functionName` the call's short name. */
export interface MagicStringReference {
  functionName: string;
  argumentIndex: number;
  value: string;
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
}
