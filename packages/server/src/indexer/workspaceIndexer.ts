import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import ignore from "ignore";
import { type CacheEntry, computeFileHash, isCacheEntryFresh } from "../cache/diskCache";
import { parseDocument } from "../parser/parseDocument";
import type { SymbolIndex } from "./symbolIndex";

function loadRootIgnore(rootPath: string): ReturnType<typeof ignore> {
  const ig = ignore();
  try {
    ig.add(readFileSync(join(rootPath, ".gitignore"), "utf8"));
  } catch {
    // No root .gitignore — nothing beyond `.git` itself gets skipped.
  }
  return ig;
}

function toIgnorePath(rootPath: string, absolutePath: string, isDirectory: boolean): string {
  const relativePath = relative(rootPath, absolutePath).split(sep).join("/");
  return isDirectory ? `${relativePath}/` : relativePath;
}

// `.blade.php` also ends in `.php` — excluded here since it's a mix of PHP and
// template directives, not plain PHP the parser can handle (Blade is laravel-plugin territory).
function isPlainPhpFile(fileName: string): boolean {
  return fileName.endsWith(".php") && !fileName.endsWith(".blade.php");
}

export interface FindPhpFilesOptions {
  /**
   * Bug fix: also walk `vendor/` at the workspace root, even though it's
   * normally `.gitignore`d — opt-in, since a real Composer project's
   * `vendor/` can hold thousands of files. Once inside `vendor/`, every
   * `.gitignore` rule stops applying (nothing under it is treated as
   * "ignored" anymore) — everywhere else in the workspace is unaffected.
   */
  includeVendor?: boolean;
}

/**
 * Walks the workspace tree collecting `.php` files, respecting the root
 * `.gitignore` (Fase 2.1 scope: nested `.gitignore` files are not merged in).
 */
export function findPhpFiles(rootPath: string, options: FindPhpFilesOptions = {}): string[] {
  const ig = loadRootIgnore(rootPath);
  const results: string[] = [];

  function walkDir(dirPath: string, skipIgnore: boolean): void {
    for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
      if (entry.name === ".git") continue;

      const absolutePath = join(dirPath, entry.name);
      const isVendorRoot = Boolean(options.includeVendor) && dirPath === rootPath && entry.name === "vendor" && entry.isDirectory();

      if (!skipIgnore && !isVendorRoot && ig.ignores(toIgnorePath(rootPath, absolutePath, entry.isDirectory()))) continue;

      if (entry.isDirectory()) {
        walkDir(absolutePath, skipIgnore || isVendorRoot);
      } else if (entry.isFile() && isPlainPhpFile(entry.name)) {
        results.push(absolutePath);
      }
    }
  }

  walkDir(rootPath, false);
  return results;
}

/**
 * Fase 2.1: index every `.php` file in the workspace at startup, not just the
 * ones the editor happens to have open. Uses `pathToFileURL` rather than
 * string concatenation so the URI matches what `TextDocuments` produces when
 * the same file is later opened in the editor — same map key, no duplicates.
 */
export function indexWorkspace(rootPath: string, symbolIndex: SymbolIndex, options: FindPhpFilesOptions = {}): void {
  for (const filePath of findPhpFiles(rootPath, options)) {
    const uri = pathToFileURL(filePath).href;
    const text = readFileSync(filePath, "utf8");
    symbolIndex.indexDocument(parseDocument(uri, text));
  }
}

export interface IndexWorkspaceOptions extends FindPhpFilesOptions {
  /** A previously-persisted cache (Fase 8) — reused per file when still fresh, instead of reparsing. */
  cache?: Map<string, CacheEntry>;
  /** Called once per file that ends up indexed (cache-hit or freshly parsed), with the entry that should be persisted for next time. */
  onCacheEntry?: (uri: string, entry: CacheEntry) => void;
  onProgress?: (done: number, total: number) => void;
  /** How many files to process before yielding the event loop. */
  batchSize?: number;
}

const DEFAULT_BATCH_SIZE = 25;

/**
 * Fase 8: same building blocks as `indexWorkspace` (`findPhpFiles`, `parseDocument`,
 * `symbolIndex.indexDocument`) — just async and batched, so a large workspace's
 * initial scan doesn't block the single-threaded server from answering any LSP
 * request until it's 100% done. Kept as a separate function rather than making
 * `indexWorkspace` itself async: that function is called synchronously from ~20
 * existing test call-sites, and this stays purely additive for production boot.
 *
 * Each file is resolved independently (own try/catch) — one unreadable/removed
 * file (a real possibility once a scan spans real wall-clock time) doesn't abort
 * the whole scan, it's just skipped.
 */
export async function indexWorkspaceInBackground(
  rootPath: string,
  symbolIndex: SymbolIndex,
  options: IndexWorkspaceOptions = {},
): Promise<{ fileCount: number; cacheHits: number }> {
  const { cache, onCacheEntry, onProgress, batchSize = DEFAULT_BATCH_SIZE, includeVendor } = options;
  const filePaths = findPhpFiles(rootPath, { includeVendor });
  let cacheHits = 0;

  for (let i = 0; i < filePaths.length; i++) {
    const filePath = filePaths[i]!;
    const uri = pathToFileURL(filePath).href;

    try {
      const stat = statSync(filePath);
      const cached = cache?.get(uri);

      if (isCacheEntryFresh(cached, stat)) {
        // Layer 1: size + mtime already match — trust it without even reading the file.
        symbolIndex.restoreFileIndex(cached!.fileIndex);
        onCacheEntry?.(uri, cached!);
        cacheHits++;
      } else {
        const text = readFileSync(filePath, "utf8");
        const hash = computeFileHash(text);

        if (cached && cached.hash === hash) {
          // Layer 2: mtime changed (e.g. `git checkout`) but the content didn't — still a cache hit.
          symbolIndex.restoreFileIndex(cached.fileIndex);
          onCacheEntry?.(uri, { ...cached, size: stat.size, mtimeMs: stat.mtimeMs });
          cacheHits++;
        } else {
          const fileIndex = symbolIndex.indexDocument(parseDocument(uri, text));
          onCacheEntry?.(uri, { size: stat.size, mtimeMs: stat.mtimeMs, hash, fileIndex });
        }
      }
    } catch {
      // File vanished/became unreadable mid-scan — skip it, don't abort the whole workspace.
    }

    onProgress?.(i + 1, filePaths.length);

    if ((i + 1) % batchSize === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }

  return { fileCount: filePaths.length, cacheHits };
}
