import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseDocument } from "../parser/parseDocument";
import { resolveClassFile, type Psr4AutoloadMap } from "./composerAutoload";
import { fqnOf, resolveBareNameFqn } from "./nameResolution";
import type { FileIndex, SymbolIndex } from "./symbolIndex";
import type { IndexedSymbol } from "./walk";

export { fqnOf };

export function classNameOf(fqn: string): string | undefined {
  return fqn.split("\\").pop();
}

export const CLASSLIKE_KINDS = ["class", "interface", "trait", "enum"];

// A symbol's *own* namespace (set per-block, since one file can hold several
// `namespace { ... }` blocks — rare in application code, but real in PHP core
// stub files) always wins over the file's, which is only a fallback for the
// common case of a single namespace per file.
function symbolFqn(fileIndex: FileIndex, symbol: IndexedSymbol): string {
  return fqnOf(symbol.namespace ?? fileIndex.namespace, symbol.name);
}

/** Scans every already-indexed file for a class/interface/trait/enum declaration matching `fqn`, without any PSR-4 fallback. */
export function findIndexedDeclarationUri(symbolIndex: SymbolIndex, fqn: string): string | undefined {
  for (const fileIndex of symbolIndex.allFileIndexes()) {
    const declared = fileIndex.symbols.some(
      (symbol) => CLASSLIKE_KINDS.includes(symbol.kind) && symbolFqn(fileIndex, symbol) === fqn,
    );
    if (declared) return fileIndex.uri;
  }
  return undefined;
}

/**
 * Fase 3.1: the general "look up any top-level symbol by its FQN" query the
 * Symbol Index is meant to answer — any kind (class/interface/trait/enum/
 * function/global constant), not just classlike ones. Members (methods,
 * properties, class constants) aren't addressed by a bare FQN here; that's
 * `containerName`-qualified lookup, left for when hierarchy resolution (3.9)
 * needs it.
 */
export function findSymbolByFqn(
  symbolIndex: SymbolIndex,
  fqn: string,
): { symbol: IndexedSymbol; uri: string } | undefined {
  const trimmedFqn = fqn.replace(/^\\/, "");
  for (const fileIndex of symbolIndex.allFileIndexes()) {
    const symbol = fileIndex.symbols.find(
      (candidate) => !candidate.containerName && symbolFqn(fileIndex, candidate) === trimmedFqn,
    );
    if (symbol) return { symbol, uri: fileIndex.uri };
  }
  return undefined;
}

/**
 * Resolves a reference name (as captured by `walk.ts` — possibly bare, like
 * "Post", or already partially/fully qualified) to a FQN, using the file's
 * own `use` imports (2.3) first and falling back to "same namespace as this
 * file" per PHP's own unqualified-name resolution rule.
 *
 * `self`/`static`/`parent` (Fase 3.2) need `containerClassName` — the class
 * lexically enclosing the reference — to mean anything; without it they're
 * left unresolved (returned as-is), same as any other name nothing declares.
 * `static` resolves the same as `self`: true late static binding depends on
 * the runtime call site, which static analysis can't determine — the same
 * simplification other PHP tooling makes.
 */
export function resolveReferenceFqn(fileIndex: FileIndex, name: string, containerClassName?: string): string {
  const container = containerClassName
    ? fileIndex.symbols.find(
        (symbol) => (symbol.kind === "class" || CLASSLIKE_KINDS.includes(symbol.kind)) && symbol.name === containerClassName,
      )
    : undefined;

  if (name === "self" || name === "static") {
    if (!containerClassName) return name;
    return container ? symbolFqn(fileIndex, container) : fqnOf(fileIndex.namespace, containerClassName);
  }
  if (name === "parent") {
    if (container?.extends) {
      return resolveBareNameFqn({ namespace: container.namespace ?? fileIndex.namespace, imports: fileIndex.imports }, container.extends);
    }
    return name;
  }
  return resolveBareNameFqn(fileIndex, name);
}

/**
 * Fase 2.4: the cross-file "seam" — resolves a fully-qualified class name to
 * the URI of the file that declares it. Checks what's already indexed first
 * (2.1's workspace scan + 2.3's namespace/class data); if nothing matches,
 * falls back to PSR-4 (2.2) to compute where the class *should* live and
 * indexes that file on demand, covering anything the eager scan missed.
 */
export class CrossFileIndex {
  constructor(
    private readonly rootPath: string,
    private readonly symbolIndex: SymbolIndex,
    private readonly autoload: Psr4AutoloadMap,
  ) {}

  getRootPath(): string {
    return this.rootPath;
  }

  findDeclarationUri(fqn: string): string | undefined {
    const trimmedFqn = fqn.replace(/^\\/, "");
    return findIndexedDeclarationUri(this.symbolIndex, trimmedFqn) ?? this.resolveViaAutoload(trimmedFqn);
  }

  private resolveViaAutoload(fqn: string): string | undefined {
    const filePath = resolveClassFile(this.rootPath, this.autoload, fqn);
    if (!filePath) return undefined;

    const uri = pathToFileURL(filePath).href;
    if (!this.symbolIndex.getFileIndex(uri)) {
      this.symbolIndex.indexDocument(parseDocument(uri, readFileSync(filePath, "utf8")));
    }
    return uri;
  }
}
