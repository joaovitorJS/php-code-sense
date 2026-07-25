import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseDocument } from "../parser/parseDocument";
import { resolveClassFile, type Psr4AutoloadMap } from "./composerAutoload";
import type { FileIndex, SymbolIndex } from "./symbolIndex";

export function fqnOf(namespace: string | undefined, className: string): string {
  return namespace ? `${namespace}\\${className}` : className;
}

export function classNameOf(fqn: string): string | undefined {
  return fqn.split("\\").pop();
}

/** Scans every already-indexed file for a class declaration matching `fqn`, without any PSR-4 fallback. */
export function findIndexedDeclarationUri(symbolIndex: SymbolIndex, fqn: string): string | undefined {
  for (const fileIndex of symbolIndex.allFileIndexes()) {
    const declared = fileIndex.symbols.some(
      (symbol) => symbol.kind === "class" && fqnOf(fileIndex.namespace, symbol.name) === fqn,
    );
    if (declared) return fileIndex.uri;
  }
  return undefined;
}

/**
 * Resolves a reference name (as captured by `walk.ts` — possibly bare, like
 * "Post", or already partially/fully qualified) to a FQN, using the file's
 * own `use` imports (2.3) first and falling back to "same namespace as this
 * file" per PHP's own unqualified-name resolution rule.
 */
export function resolveReferenceFqn(fileIndex: FileIndex, name: string): string {
  if (name.startsWith("\\")) return name.slice(1);

  const separatorIndex = name.indexOf("\\");
  const firstSegment = separatorIndex === -1 ? name : name.slice(0, separatorIndex);
  const rest = separatorIndex === -1 ? "" : name.slice(separatorIndex);

  const imported = fileIndex.imports.find((entry) => entry.alias === firstSegment);
  if (imported) return imported.fqn + rest;

  return fqnOf(fileIndex.namespace, name);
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
