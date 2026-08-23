import type { FrameworkPlugin, PluginContext, VirtualMember } from "@php-code-sense/shared";
import { CompletionItemKind, type CompletionItem, type CompletionParams, type Position } from "vscode-languageserver/node";
import { CLASSLIKE_KINDS, classNameOf, fqnOf, resolveReferenceFqn, type CrossFileIndex } from "../indexer/crossFileIndex";
import type { SymbolIndex } from "../indexer/symbolIndex";
import type { IndexedSymbol, SymbolKind } from "../indexer/walk";
import { getAllMembers, isSameOrDescendantOf } from "../types/hierarchy";
import { redirectStaticReceiverFqn } from "../types/inference";
import { inferVariableTypeAtPosition } from "../types/propagation";

function virtualMemberCompletionItem(member: VirtualMember, declaringFqn: string): CompletionItem {
  return {
    label: member.name,
    kind: member.kind === "method" ? CompletionItemKind.Method : CompletionItemKind.Property,
    detail: member.type ? `${declaringFqn}->${member.name}: ${member.type}` : `${declaringFqn}->${member.name}`,
    insertText: member.name,
  };
}

/** Every registered plugin's virtual members for `fqn`, static-ness already filtered. */
function virtualMembersOf(
  plugins: readonly FrameworkPlugin[],
  pluginContext: PluginContext | undefined,
  fqn: string,
  wantStatic: boolean,
): VirtualMember[] {
  if (!pluginContext) return [];
  return plugins.flatMap((plugin) => plugin.provideVirtualMembers?.(fqn, pluginContext) ?? []).filter((member) => Boolean(member.isStatic) === wantStatic);
}

type CompletionContextKind =
  | "new"
  | "extends-class"
  | "extends-interface"
  | "implements"
  | "use-trait"
  | "use-import"
  | "static-access"
  | "instance-access"
  | "bare";

interface DetectedContext {
  kind: CompletionContextKind;
  /** Whatever's already typed right before the cursor — a bare name, or (for `use`) possibly a `Foo\Bar` path. */
  partial: string;
  /** Only for `static-access`: the class/interface/enum reference before the `::`. */
  className?: string;
  /** Only for `instance-access`: the bare variable name before the `->` (no `$`). */
  variableName?: string;
}

/**
 * Fase 3.3/3.4: a lightweight, line-text regex heuristic — not an AST reparse —
 * to tell which syntactic slot the cursor sits in. The user is often mid-edit
 * with syntactically invalid code at this exact point, so the already-built
 * (necessarily-valid-at-last-save) Symbol Table can't answer "what am I typing
 * right now"; a single line of text is enough for this and stays far cheaper
 * than reparsing, matching this stage's "sem depender de inferência de tipos" goal.
 */
function detectContext(rawLine: string, linePrefix: string): DetectedContext {
  const staticMatch = /([\w\\]+)::([\w]*)$/.exec(linePrefix);
  if (staticMatch) return { kind: "static-access", className: staticMatch[1], partial: staticMatch[2] };

  // Fase 3.11: `$post->` / `$post->tit` — direct variable member access. Chained
  // access (`$post->author()->`) isn't detected here; that's a documented gap,
  // not attempted with a line-text heuristic.
  const instanceMatch = /\$(\w+)->(\w*)$/.exec(linePrefix);
  if (instanceMatch) return { kind: "instance-access", variableName: instanceMatch[1], partial: instanceMatch[2] };

  const newMatch = /\bnew\s+([\w\\]*)$/.exec(linePrefix);
  if (newMatch) return { kind: "new", partial: newMatch[1] };

  // `extends Foo, Bar` (multi-extends, interfaces only) or `extends Foo` (single, classes) —
  // either way only the last, still-being-typed name in the list matters.
  const extendsMatch = /\bextends\s+(?:[\w\\]+\s*,\s*)*([\w\\]*)$/.exec(linePrefix);
  if (extendsMatch) {
    const kind = /\binterface\b/.test(rawLine) ? "extends-interface" : "extends-class";
    return { kind, partial: extendsMatch[1] };
  }

  const implementsMatch = /\bimplements\s+(?:[\w\\]+\s*,\s*)*([\w\\]*)$/.exec(linePrefix);
  if (implementsMatch) return { kind: "implements", partial: implementsMatch[1] };

  // Indented `use Foo;` is an in-class trait use; column-0 `use Foo\Bar;` is an import.
  const useMatch = /^(\s*)use\s+(?:[\w\\]+\s*,\s*)*([\w\\]*)$/.exec(linePrefix);
  if (useMatch) return { kind: useMatch[1].length > 0 ? "use-trait" : "use-import", partial: useMatch[2] };

  const bareMatch = /([\w\\]*)$/.exec(linePrefix);
  return { kind: "bare", partial: bareMatch?.[1] ?? "" };
}

const KINDS_BY_CONTEXT: Record<Exclude<CompletionContextKind, "use-import" | "static-access" | "instance-access">, SymbolKind[]> = {
  new: ["class"],
  "extends-class": ["class"],
  "extends-interface": ["interface"],
  implements: ["interface"],
  "use-trait": ["trait"],
  bare: ["function", "constant"],
};

function shortNameOf(fqn: string): string {
  return fqn.split("\\").pop() || fqn;
}

function toCompletionItemKind(kind: SymbolKind): CompletionItemKind {
  switch (kind) {
    case "class":
      return CompletionItemKind.Class;
    case "interface":
      return CompletionItemKind.Interface;
    case "trait":
      return CompletionItemKind.Struct;
    case "enum":
      return CompletionItemKind.Enum;
    case "function":
      return CompletionItemKind.Function;
    case "constant":
      return CompletionItemKind.Constant;
    default:
      return CompletionItemKind.Text;
  }
}

function startsWithCaseInsensitive(value: string, prefix: string): boolean {
  return value.toLowerCase().startsWith(prefix.toLowerCase());
}

/** Every top-level (no `containerName`) declaration of the given kinds, workspace-wide, with its FQN. */
function collectTopLevelSymbols(
  index: SymbolIndex,
  kinds: SymbolKind[],
): Array<{ fqn: string; symbol: IndexedSymbol }> {
  const results: Array<{ fqn: string; symbol: IndexedSymbol }> = [];
  for (const fileIndex of index.allFileIndexes()) {
    for (const symbol of fileIndex.symbols) {
      if (symbol.containerName || !kinds.includes(symbol.kind)) continue;
      results.push({ fqn: fqnOf(symbol.namespace ?? fileIndex.namespace, symbol.name), symbol });
    }
  }
  return results;
}

// Class constants have no static/non-static distinction of their own (`::` is just how
// they're always accessed) — enum cases share the same "constant" kind and the same rule.
function isStaticMember(symbol: IndexedSymbol): boolean {
  if (symbol.kind === "constant") return true;
  if (symbol.kind === "method" || symbol.kind === "property") return symbol.modifiers?.isStatic === true;
  return false;
}

function staticMemberCompletionKind(symbol: IndexedSymbol, containerIsEnum: boolean): CompletionItemKind {
  if (symbol.kind === "constant") return containerIsEnum ? CompletionItemKind.EnumMember : CompletionItemKind.Constant;
  if (symbol.kind === "method") return CompletionItemKind.Method;
  return CompletionItemKind.Property;
}

/**
 * Fase 3.4: `User::` — static methods, class constants (and enum cases), and
 * static properties declared directly on the referenced class. Inherited
 * members (from `extends`/traits) are Fase 3.9's job, once hierarchy exists.
 */
function suggestStaticMembers(
  index: SymbolIndex,
  crossFileIndex: CrossFileIndex | undefined,
  uri: string,
  position: Position,
  className: string,
  partial: string,
  plugins: readonly FrameworkPlugin[] = [],
  pluginContext?: PluginContext,
): CompletionItem[] {
  if (!crossFileIndex) return [];

  const fileIndex = index.getFileIndex(uri);
  if (!fileIndex) return [];

  const containerClassName = index.findEnclosingClassName(uri, position);
  const fqn = redirectStaticReceiverFqn(resolveReferenceFqn(fileIndex, className, containerClassName), plugins, pluginContext);
  const targetUri = crossFileIndex.findDeclarationUri(fqn);
  const targetFile = targetUri ? index.getFileIndex(targetUri) : undefined;

  const virtualItems = virtualMembersOf(plugins, pluginContext, fqn, true)
    .filter((member) => startsWithCaseInsensitive(member.name, partial))
    .map((member) => virtualMemberCompletionItem(member, fqn));

  if (!targetFile) return virtualItems;

  const containerShortName = classNameOf(fqn);
  const containerSymbol = targetFile.symbols.find(
    (symbol) => CLASSLIKE_KINDS.includes(symbol.kind) && !symbol.containerName && symbol.name === containerShortName,
  );
  const containerIsEnum = containerSymbol?.kind === "enum";

  const coreItems = targetFile.symbols
    .filter((symbol) => symbol.containerName === containerShortName && isStaticMember(symbol))
    .filter((symbol) => startsWithCaseInsensitive(symbol.name, partial))
    .map((symbol) => ({
      label: symbol.name,
      kind: staticMemberCompletionKind(symbol, containerIsEnum),
      detail: symbol.signature ?? `${containerShortName}::${symbol.name}`,
      insertText: symbol.name,
    }));

  return [...coreItems, ...virtualItems];
}

function instanceMemberCompletionKind(symbol: IndexedSymbol): CompletionItemKind {
  return symbol.kind === "method" ? CompletionItemKind.Method : CompletionItemKind.Property;
}

function isVisibleFrom(
  index: SymbolIndex,
  crossFileIndex: CrossFileIndex,
  declaringFqn: string,
  visibility: string | undefined,
  currentClassFqn: string | undefined,
): boolean {
  if (!visibility || visibility === "public") return true;
  if (!currentClassFqn) return false;
  if (currentClassFqn === declaringFqn) return true;
  if (visibility === "protected") return isSameOrDescendantOf(index, crossFileIndex, currentClassFqn, declaringFqn);
  return false; // private, and not the declaring class itself
}

/**
 * Fase 3.11: `$post->` — resolves `$post`'s type (3.8's propagation), then
 * every method/property reachable on that class (3.9's hierarchy — own,
 * inherited, and via traits), excluding static-only members (those are
 * `Foo::`'s job) and anything visibility rules hide from the current class.
 */
function suggestInstanceMembers(
  index: SymbolIndex,
  crossFileIndex: CrossFileIndex | undefined,
  uri: string,
  position: Position,
  variableName: string,
  partial: string,
  plugins: readonly FrameworkPlugin[] = [],
  pluginContext?: PluginContext,
): CompletionItem[] {
  if (!crossFileIndex) return [];

  const fileIndex = index.getFileIndex(uri);
  if (!fileIndex) return [];

  const containerClassName = index.findEnclosingClassName(uri, position);
  const receiverType = inferVariableTypeAtPosition(index, crossFileIndex, fileIndex, variableName, position, containerClassName, 0, plugins, pluginContext);
  if (receiverType?.kind !== "class") return [];

  const currentClassFqn = containerClassName ? resolveReferenceFqn(fileIndex, containerClassName) : undefined;

  const coreItems = getAllMembers(index, crossFileIndex, receiverType.name)
    .filter(({ symbol }) => (symbol.kind === "method" || symbol.kind === "property") && symbol.modifiers?.isStatic !== true)
    .filter(({ symbol, declaringFqn }) => isVisibleFrom(index, crossFileIndex, declaringFqn, symbol.modifiers?.visibility, currentClassFqn))
    .filter(({ symbol }) => startsWithCaseInsensitive(symbol.name, partial))
    .map(({ symbol, declaringFqn }) => ({
      label: symbol.name,
      kind: instanceMemberCompletionKind(symbol),
      detail: symbol.signature ?? `${declaringFqn}->${symbol.name}`,
      insertText: symbol.name,
    }));

  // Virtual members (e.g. Eloquent's $fillable-derived attributes) are always
  // treated as accessible — matching how they actually behave at runtime
  // (PHP magic `__get`/`__set`, not a real declared member with visibility).
  const virtualItems = virtualMembersOf(plugins, pluginContext, receiverType.name, false)
    .filter((member) => startsWithCaseInsensitive(member.name, partial))
    .map((member) => virtualMemberCompletionItem(member, receiverType.name));

  return [...coreItems, ...virtualItems];
}

/**
 * Fase 3.3: global (not type-driven — that's 3.11) autocomplete. Suggests
 * classes after `new`/`extends`, interfaces after `implements`/interface
 * `extends`, traits after an in-class `use`, any classlike after an import
 * `use`, static members after `Foo::` (Fase 3.4), and global functions/
 * constants everywhere else.
 */
export function createCompletionHandler(
  index: SymbolIndex,
  getLineText: (uri: string, line: number) => string | undefined,
  crossFileIndex?: CrossFileIndex,
  plugins: readonly FrameworkPlugin[] = [],
  pluginContext?: PluginContext,
) {
  return (params: CompletionParams): CompletionItem[] => {
    const rawLine = getLineText(params.textDocument.uri, params.position.line) ?? "";
    const linePrefix = rawLine.slice(0, params.position.character);
    const context = detectContext(rawLine, linePrefix);

    // Fase 4: a plugin can contribute completions of its own regardless of
    // which core context matched (e.g. Laravel's `route('name')` string
    // literal — Fase 5, not implemented yet, but the hook already stands).
    const pluginItems = pluginContext
      ? plugins.flatMap((plugin) => plugin.provideCompletionItems?.(params.textDocument.uri, params.position, pluginContext) ?? [])
      : [];

    if (context.kind === "static-access") {
      return [
        ...suggestStaticMembers(
          index,
          crossFileIndex,
          params.textDocument.uri,
          params.position,
          context.className ?? "",
          context.partial,
          plugins,
          pluginContext,
        ),
        ...pluginItems,
      ];
    }

    if (context.kind === "instance-access") {
      return [
        ...suggestInstanceMembers(
          index,
          crossFileIndex,
          params.textDocument.uri,
          params.position,
          context.variableName ?? "",
          context.partial,
          plugins,
          pluginContext,
        ),
        ...pluginItems,
      ];
    }

    if (context.kind === "use-import") {
      return [
        ...collectTopLevelSymbols(index, ["class", "interface", "trait", "enum"])
          .filter((entry) => startsWithCaseInsensitive(entry.fqn, context.partial))
          .map((entry) => ({
            label: shortNameOf(entry.fqn),
            kind: toCompletionItemKind(entry.symbol.kind),
            detail: entry.fqn,
            insertText: entry.fqn,
          })),
        ...pluginItems,
      ];
    }

    const kinds = KINDS_BY_CONTEXT[context.kind];
    const partialShortName = shortNameOf(context.partial);

    return [
      ...collectTopLevelSymbols(index, kinds)
        .filter((entry) => startsWithCaseInsensitive(entry.symbol.name, partialShortName))
        .map((entry) => ({
          label: entry.symbol.name,
          kind: toCompletionItemKind(entry.symbol.kind),
          detail: entry.fqn,
          insertText: entry.symbol.name,
        })),
      ...pluginItems,
    ];
  };
}
