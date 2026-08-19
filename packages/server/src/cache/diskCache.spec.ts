import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FileIndex } from "../indexer/symbolIndex";
import { CACHE_FORMAT_VERSION, type CacheEntry, computeFileHash, isCacheEntryFresh, loadCache, saveCache } from "./diskCache";

const EMPTY_FILE_INDEX: FileIndex = { uri: "file:///a.php", symbols: [], references: [], errors: [], imports: [], assignments: [], callSites: [] };

function entry(overrides: Partial<CacheEntry> = {}): CacheEntry {
  return { size: 10, mtimeMs: 1000, hash: "abc", fileIndex: EMPTY_FILE_INDEX, ...overrides };
}

describe("diskCache", () => {
  let dir: string;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("round-trips entries through save/load", () => {
    dir = mkdtempSync(join(tmpdir(), "disk-cache-"));
    const cacheFile = join(dir, "index-cache.json");
    const entries = new Map([["file:///a.php", entry()]]);

    saveCache(cacheFile, entries);

    expect(loadCache(cacheFile)).toEqual(entries);
  });

  it("creates the cache directory if it doesn't exist yet", () => {
    dir = mkdtempSync(join(tmpdir(), "disk-cache-"));
    const cacheFile = join(dir, "nested", "index-cache.json");

    saveCache(cacheFile, new Map([["file:///a.php", entry()]]));

    expect(loadCache(cacheFile).size).toBe(1);
  });

  it("returns an empty cache when the file doesn't exist", () => {
    dir = mkdtempSync(join(tmpdir(), "disk-cache-"));
    expect(loadCache(join(dir, "missing.json"))).toEqual(new Map());
  });

  it("discards everything when the JSON is corrupt", () => {
    dir = mkdtempSync(join(tmpdir(), "disk-cache-"));
    const cacheFile = join(dir, "index-cache.json");
    writeFileSync(cacheFile, "{ not valid json");

    expect(loadCache(cacheFile)).toEqual(new Map());
  });

  it("discards everything when the stored format version doesn't match", () => {
    dir = mkdtempSync(join(tmpdir(), "disk-cache-"));
    const cacheFile = join(dir, "index-cache.json");
    writeFileSync(cacheFile, JSON.stringify({ version: CACHE_FORMAT_VERSION + 1, entries: { "file:///a.php": entry() } }));

    expect(loadCache(cacheFile)).toEqual(new Map());
  });

  it("computeFileHash is deterministic for identical content and differs otherwise", () => {
    expect(computeFileHash("<?php\nclass A {}\n")).toBe(computeFileHash("<?php\nclass A {}\n"));
    expect(computeFileHash("<?php\nclass A {}\n")).not.toBe(computeFileHash("<?php\nclass B {}\n"));
  });

  it("isCacheEntryFresh: true only when size and mtimeMs both match", () => {
    const stat = { size: 10, mtimeMs: 1000 };
    expect(isCacheEntryFresh(entry(), stat)).toBe(true);
    expect(isCacheEntryFresh(entry({ size: 11 }), stat)).toBe(false);
    expect(isCacheEntryFresh(entry({ mtimeMs: 1001 }), stat)).toBe(false);
    expect(isCacheEntryFresh(undefined, stat)).toBe(false);
  });
});
