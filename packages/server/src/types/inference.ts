import { classNameOf, findSymbolByFqn, resolveReferenceFqn, type CrossFileIndex } from "../indexer/crossFileIndex";
import type { FileIndex, SymbolIndex } from "../indexer/symbolIndex";
import { parseType, type PhpType } from "./phpType";

/**
 * `self`/`static` in a *declared* return type mean "the type actually being
 * asked about here", which at a concrete call site (`Post::find()`) is simply
 * the resolved class itself — this is what makes `find()`'s `static` return
 * type usable by a caller instead of staying abstract.
 */
function resolveSelfStatic(type: PhpType, concreteClassName: string): PhpType {
  if (type.kind === "self" || type.kind === "static") return { kind: "class", name: concreteClassName };
  return type;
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
 * return type (`self`/`static` resolved to `fqn` itself), or, if no real
 * method matches, the class's own IDE-helper style `@method` docblock tags
 * (Eloquent/Laravel magic statics/instance calls, e.g. `Post::find()`).
 * Shared by both the static-call case here and instance-call propagation (3.8).
 */
export function findMethodReturnType(symbolIndex: SymbolIndex, crossFileIndex: CrossFileIndex, fqn: string, methodName: string): PhpType | undefined {
  const { targetFile, containerShortName } = targetFileAndContainer(symbolIndex, crossFileIndex, fqn);
  if (!targetFile) return undefined;

  const method = targetFile.symbols.find(
    (symbol) => symbol.kind === "method" && symbol.containerName === containerShortName && symbol.name === methodName,
  );
  if (method?.returnType) return resolveSelfStatic(method.returnType, fqn);

  const containerSymbol = targetFile.symbols.find(
    (symbol) => !symbol.containerName && symbol.name === containerShortName,
  );
  const magicMethod = containerSymbol?.docBlock?.methods.find((m) => m.name === methodName);
  return magicMethod ? resolveSelfStatic(parseType(magicMethod.returnType), fqn) : undefined;
}

/**
 * A property declared on the class named by `fqn` — its own native/`@var`
 * type, or, if nothing matches, the class's own `@property`/`@property-read`
 * docblock tags (Eloquent/Laravel magic accessors). Used by 3.8's instance
 * property-access propagation.
 */
export function findPropertyType(symbolIndex: SymbolIndex, crossFileIndex: CrossFileIndex, fqn: string, propertyName: string): PhpType | undefined {
  const { targetFile, containerShortName } = targetFileAndContainer(symbolIndex, crossFileIndex, fqn);
  if (!targetFile) return undefined;

  const property = targetFile.symbols.find(
    (symbol) => symbol.kind === "property" && symbol.containerName === containerShortName && symbol.name === propertyName,
  );
  if (property?.propertyType) return property.propertyType;

  const containerSymbol = targetFile.symbols.find(
    (symbol) => !symbol.containerName && symbol.name === containerShortName,
  );
  const magicProperty = containerSymbol?.docBlock?.properties.find((p) => p.name === `$${propertyName}`);
  return magicProperty ? parseType(magicProperty.type) : undefined;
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
): PhpType | undefined {
  const fqn = resolveReferenceFqn(fileIndex, className, containerClassName);
  return findMethodReturnType(symbolIndex, crossFileIndex, fqn, methodName);
}
