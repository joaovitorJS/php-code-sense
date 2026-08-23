import type { FrameworkPlugin, PluginContext } from "@php-code-sense/shared";
import { classNameOf, findSymbolByFqn, resolveReferenceFqn, type CrossFileIndex } from "../indexer/crossFileIndex";
import type { FileIndex, SymbolIndex } from "../indexer/symbolIndex";
import { getAllMembers } from "./hierarchy";
import { parseType, stripLeadingBackslashes, type PhpType } from "./phpType";

/**
 * `self`/`static` in a *declared* return type mean "the type actually being
 * asked about here", which at a concrete call site (`Post::find()`) is simply
 * the resolved class itself — this is what makes `find()`'s `static` return
 * type usable by a caller instead of staying abstract.
 */
function resolveSelfStatic(type: PhpType, concreteClassName: string): PhpType {
  if (type.kind === "self" || type.kind === "static") return { kind: "class", name: concreteClassName };
  if (type.kind === "array" && (type.itemType || type.keyType)) {
    return {
      kind: "array",
      itemType: type.itemType && resolveSelfStatic(type.itemType, concreteClassName),
      keyType: type.keyType && resolveSelfStatic(type.keyType, concreteClassName),
    };
  }
  // Fase 14: `Collection<static>` etc. — same recursion `array.itemType`/`keyType` already gets.
  if (type.kind === "generic") {
    return { kind: "generic", base: type.base, typeArguments: type.typeArguments.map((arg) => resolveSelfStatic(arg, concreteClassName)) };
  }
  return type;
}

/**
 * Fase 14: when a real declared method/property's return/property type is
 * bare `{kind: "class", name: X}` and `X` names one of the container
 * class's own `@template` parameters, substitutes the caller-supplied
 * concrete argument (by position — `receiverTypeArguments[i]` for the i-th
 * `@template`) instead of leaving `X` to be treated as an actual (and
 * non-existent) class named e.g. `"T"`. A single `@template` — by far the
 * common case — is handled directly; multiple ones work too as long as the
 * declared order matches the argument order (no name-based remapping
 * beyond that). No-op when there's no matching template or no argument
 * supplied for its position — `type` passes through unchanged, same as
 * today for any other bare class name.
 */
function substituteTemplate(type: PhpType, templates: readonly { name: string }[] | undefined, typeArguments: readonly PhpType[]): PhpType {
  if (type.kind !== "class" || !templates) return type;
  const index = templates.findIndex((template) => template.name === type.name);
  return index !== -1 && typeArguments[index] ? typeArguments[index] : type;
}

/** `new Post()` — the expression's type is simply the resolved class itself. */
export function inferNewExpressionType(fileIndex: FileIndex, className: string, containerClassName?: string): PhpType {
  return { kind: "class", name: resolveReferenceFqn(fileIndex, className, containerClassName) };
}

/**
 * A call to a declared function — its own declared/docblock return type.
 * Checks the namespace-relative resolution first (a function this project
 * declared in the same/imported namespace); a *completely unqualified* call
 * (no `\` at all — e.g. `array_map(...)`) that doesn't match anything there
 * falls back to the global namespace, same as PHP itself does for function
 * calls (unlike class references, which get no such fallback). That fallback
 * is what makes native functions resolvable once Fase 3.10's stubs are loaded
 * into the same `SymbolIndex` — they're declared with no namespace, i.e. global.
 */
export function inferFunctionCallType(
  symbolIndex: SymbolIndex,
  fileIndex: FileIndex,
  functionName: string,
  containerClassName?: string,
): PhpType | undefined {
  const fqn = resolveReferenceFqn(fileIndex, functionName, containerClassName);
  const found =
    findSymbolByFqn(symbolIndex, fqn) ??
    (fileIndex.namespace && !functionName.includes("\\") ? findSymbolByFqn(symbolIndex, functionName) : undefined);
  return found?.symbol.kind === "function" ? found.symbol.returnType : undefined;
}

/**
 * Fase 10: when the core's own resolution (a real declared member, or a
 * docblock `@method`/`@property` magic tag) finds nothing, ask each
 * registered plugin's `provideVirtualMembers` — e.g. how an Eloquent
 * relation method (`hasMany`/`belongsTo`) or a common query-builder method
 * ends up resolvable, without this module knowing either exists. A
 * `self`/`static` virtual type is resolved against `fqn` the same way a
 * declared/docblock one already is.
 */
function resolveVirtualMemberType(
  plugins: readonly FrameworkPlugin[],
  pluginContext: PluginContext | undefined,
  fqn: string,
  memberName: string,
  memberKind: "method" | "property",
): PhpType | undefined {
  if (!pluginContext) return undefined;
  for (const plugin of plugins) {
    const member = (plugin.provideVirtualMembers?.(fqn, pluginContext) ?? []).find(
      (candidate) => candidate.kind === memberKind && candidate.name === memberName,
    );
    if (member?.type) return resolveSelfStatic(stripLeadingBackslashes(parseType(member.type)), fqn);
  }
  return undefined;
}

/**
 * Bug fix: lets a plugin redirect a static-access receiver to the class whose
 * real members should actually be resolved instead — e.g. a Laravel Facade
 * (`Inertia::render()`) forwards to whatever `getFacadeAccessor()` names
 * (`Inertia\ResponseFactory`), not the Facade class itself, which typically
 * declares no real members of its own at all. Applied unconditionally inside
 * `findMethodReturnType`/`findPropertyType` (shared by both static-call and
 * instance-call resolution) since an ordinary class colliding with this exact
 * convention (a plugin recognizing it as "redirect-worthy") is never expected.
 */
export function redirectStaticReceiverFqn(fqn: string, plugins: readonly FrameworkPlugin[], pluginContext: PluginContext | undefined): string {
  if (!pluginContext) return fqn;
  for (const plugin of plugins) {
    const redirected = plugin.redirectStaticReceiverFqn?.(fqn, pluginContext);
    if (redirected) return redirected;
  }
  return fqn;
}

function targetFileAndContainer(
  symbolIndex: SymbolIndex,
  crossFileIndex: CrossFileIndex,
  fqn: string,
): { targetFile: FileIndex | undefined; containerShortName: string | undefined } {
  const targetUri = crossFileIndex.findDeclarationUri(fqn);
  return {
    targetFile: targetUri ? symbolIndex.getFileIndex(targetUri) : undefined,
    containerShortName: classNameOf(fqn),
  };
}

/**
 * A method declared on the class named by `fqn` — its own declared/docblock
 * return type (`self`/`static` resolved to `fqn` itself), a real method
 * inherited via `extends`/traits/`@mixin` (Bug fix: this used to only ever
 * check `fqn`'s own file, missing e.g. `AuthManager`'s `@mixin \Guard` — a
 * Facade like `Auth::user()` resolved fine for Definition/SignatureHelp,
 * which already went through `getAllMembers`, but never for *type
 * propagation*, so `$user = Auth::user();` never got a type at all), or —
 * only once neither of those match — the class's own IDE-helper style
 * `@method` docblock tags (Eloquent/Laravel magic statics/instance calls,
 * e.g. `Post::find()`). Shared by both the static-call case here and
 * instance-call propagation (3.8).
 */
export function findMethodReturnType(
  symbolIndex: SymbolIndex,
  crossFileIndex: CrossFileIndex,
  fqn: string,
  methodName: string,
  plugins: readonly FrameworkPlugin[] = [],
  pluginContext?: PluginContext,
  receiverTypeArguments: readonly PhpType[] = [],
): PhpType | undefined {
  const effectiveFqn = redirectStaticReceiverFqn(fqn, plugins, pluginContext);
  const { targetFile, containerShortName } = targetFileAndContainer(symbolIndex, crossFileIndex, effectiveFqn);
  if (!targetFile) return resolveVirtualMemberType(plugins, pluginContext, effectiveFqn, methodName, "method");

  const containerSymbol = targetFile.symbols.find(
    (symbol) => !symbol.containerName && symbol.name === containerShortName,
  );
  const templates = containerSymbol?.docBlock?.templates;

  const method = getAllMembers(symbolIndex, crossFileIndex, effectiveFqn).find(
    (candidate) => candidate.symbol.kind === "method" && candidate.symbol.name === methodName,
  )?.symbol;
  if (method?.returnType) return resolveSelfStatic(substituteTemplate(method.returnType, templates, receiverTypeArguments), effectiveFqn);

  const magicMethod = containerSymbol?.docBlock?.methods.find((m) => m.name === methodName);
  if (magicMethod) return resolveSelfStatic(substituteTemplate(stripLeadingBackslashes(parseType(magicMethod.returnType)), templates, receiverTypeArguments), effectiveFqn);

  return resolveVirtualMemberType(plugins, pluginContext, effectiveFqn, methodName, "method");
}

/**
 * A property declared on the class named by `fqn` — its own native/`@var`
 * type, one inherited via `extends`/traits/`@mixin` (Bug fix: previously
 * only ever checked `fqn`'s own file), or — only once neither of those
 * match — the class's own `@property`/`@property-read` docblock tags
 * (Eloquent/Laravel magic accessors). Used by 3.8's instance property-access
 * propagation.
 */
export function findPropertyType(
  symbolIndex: SymbolIndex,
  crossFileIndex: CrossFileIndex,
  fqn: string,
  propertyName: string,
  plugins: readonly FrameworkPlugin[] = [],
  pluginContext?: PluginContext,
  receiverTypeArguments: readonly PhpType[] = [],
): PhpType | undefined {
  const effectiveFqn = redirectStaticReceiverFqn(fqn, plugins, pluginContext);
  const { targetFile, containerShortName } = targetFileAndContainer(symbolIndex, crossFileIndex, effectiveFqn);
  if (!targetFile) return resolveVirtualMemberType(plugins, pluginContext, effectiveFqn, propertyName, "property");

  const containerSymbol = targetFile.symbols.find(
    (symbol) => !symbol.containerName && symbol.name === containerShortName,
  );
  const templates = containerSymbol?.docBlock?.templates;

  const property = getAllMembers(symbolIndex, crossFileIndex, effectiveFqn).find(
    (candidate) => candidate.symbol.kind === "property" && candidate.symbol.name === propertyName,
  )?.symbol;
  if (property?.propertyType) return substituteTemplate(property.propertyType, templates, receiverTypeArguments);

  const magicProperty = containerSymbol?.docBlock?.properties.find((p) => p.name === `$${propertyName}`);
  if (magicProperty) return substituteTemplate(stripLeadingBackslashes(parseType(magicProperty.type)), templates, receiverTypeArguments);

  return resolveVirtualMemberType(plugins, pluginContext, effectiveFqn, propertyName, "property");
}

/**
 * A static call on a directly-named class (`Post::find(1)`, `self::make()`,
 * `parent::__construct()`) — see `findMethodReturnType` for how it's resolved.
 */
export function inferStaticMethodCallType(
  symbolIndex: SymbolIndex,
  crossFileIndex: CrossFileIndex,
  fileIndex: FileIndex,
  className: string,
  methodName: string,
  containerClassName?: string,
  plugins: readonly FrameworkPlugin[] = [],
  pluginContext?: PluginContext,
): PhpType | undefined {
  const fqn = resolveReferenceFqn(fileIndex, className, containerClassName);
  return findMethodReturnType(symbolIndex, crossFileIndex, fqn, methodName, plugins, pluginContext);
}
