import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { FileIndex } from "../indexer/symbolIndex";

/** Bumped whenever the shape of `CacheEntry`/`FileIndex` changes — a stored file whose version doesn't match is discarded wholesale, never migrated partially. Fase 14: bumped for `FileIndex.typeGuards`. */
export const CACHE_FORMAT_VERSION = 3;

export interface CacheEntry {
  size: number;
  mtimeMs: number;
  hash: string;
  fileIndex: FileIndex;
}

interface CacheFile {
  version: number;
  entries: Record<string, CacheEntry>;
}

/** `sha1` is plenty for change detection (not a security use), and `node:crypto` avoids a new dependency. */
export function computeFileHash(contents: string): string {
  return createHash("sha1").update(contents).digest("hex");
}

/** Cheap "layer 1" freshness check — a `fs.statSync` result against what's stored, no file read needed. `undefined` (no prior entry) is never fresh. */
export function isCacheEntryFresh(entry: CacheEntry | undefined, stat: { size: number; mtimeMs: number }): boolean {
  return entry !== undefined && entry.size === stat.size && entry.mtimeMs === stat.mtimeMs;
}

/** Missing file, corrupt JSON, or a version mismatch all yield an empty cache — never a partial/best-effort read of stale data. */
export function loadCache(cacheFilePath: string): Map<string, CacheEntry> {
  try {
    const parsed = JSON.parse(readFileSync(cacheFilePath, "utf8")) as CacheFile;
    if (parsed.version !== CACHE_FORMAT_VERSION) return new Map();
    return new Map(Object.entries(parsed.entries));
  } catch {
    return new Map();
  }
}

/** Writes to a sibling `.tmp` file and renames over the target — a process killed mid-write leaves the previous cache (or nothing) intact, never a truncated/corrupt one. */
export function saveCache(cacheFilePath: string, entries: Map<string, CacheEntry>): void {
  const file: CacheFile = { version: CACHE_FORMAT_VERSION, entries: Object.fromEntries(entries) };
  const tmpPath = `${cacheFilePath}.tmp`;

  mkdirSync(dirname(cacheFilePath), { recursive: true });
  writeFileSync(tmpPath, JSON.stringify(file));
  renameSync(tmpPath, cacheFilePath);
}
