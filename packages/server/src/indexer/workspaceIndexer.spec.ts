import { mkdtempSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { CacheEntry } from "../cache/diskCache";
import type { FileIndex } from "./symbolIndex";
import { findPhpFiles, indexWorkspace, indexWorkspaceInBackground } from "./workspaceIndexer";
import { SymbolIndex } from "./symbolIndex";

// CLAUDE.md rule 4: every new language feature needs a test running against
// at least one fixture in fixtures/.
const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));

function uriFor(relativePath: string): string {
  return pathToFileURL(`${FIXTURE_ROOT}/${relativePath}`).href;
}

describe("indexWorkspace against fixtures/minimal-laravel-app", () => {
  it("indexes every .php file in the workspace without needing them opened first", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);

    expect(index.getFileIndex(uriFor("app/Models/Post.php"))).toBeDefined();
    expect(index.getFileIndex(uriFor("config/app.php"))).toBeDefined();
    expect(index.getFileIndex(uriFor("routes/web.php"))).toBeDefined();
  });

  it("respects the root .gitignore, excluding vendor/", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);

    expect(index.getFileIndex(uriFor("vendor/some-package/src/Ignored.php"))).toBeUndefined();
  });

  it("only indexes .php files, skipping composer.json and .blade.php", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);

    expect(index.getFileIndex(uriFor("composer.json"))).toBeUndefined();
    expect(index.getFileIndex(uriFor("resources/views/welcome.blade.php"))).toBeUndefined();
  });

  it("Bug fix: includeVendor opts back into vendor/, without disturbing the rest of .gitignore", () => {
    const withVendor = findPhpFiles(FIXTURE_ROOT, { includeVendor: true });
    expect(withVendor).toContain(`${FIXTURE_ROOT}/vendor/some-package/src/Ignored.php`);
    // still respects .gitignore for anything else it might list (unaffected by this option)
    expect(withVendor).toContain(`${FIXTURE_ROOT}/app/Models/Post.php`);
  });

  it("Bug fix: findPhpFiles still excludes vendor/ by default", () => {
    const withoutVendor = findPhpFiles(FIXTURE_ROOT);
    expect(withoutVendor).not.toContain(`${FIXTURE_ROOT}/vendor/some-package/src/Ignored.php`);
  });

  it("Bug fix: indexWorkspace's includeVendor option indexes vendor/ too", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index, { includeVendor: true });
    expect(index.getFileIndex(uriFor("vendor/some-package/src/Ignored.php"))).toBeDefined();
  });
});

function fakeFileIndex(uri: string): FileIndex {
  // Deliberately distinguishable from anything a real parse would produce —
  // its presence in the final index is the proof a cache entry was trusted
  // instead of being silently re-parsed underneath the test.
  return { uri, symbols: [], references: [], errors: [], imports: [], assignments: [], callSites: [], namespace: "__from_cache__" };
}

describe("indexWorkspaceInBackground", () => {
  let dir: string;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("indexes the same set of files as the synchronous indexWorkspace, with no cache", async () => {
    const syncIndex = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, syncIndex);

    const asyncIndex = new SymbolIndex();
    await indexWorkspaceInBackground(FIXTURE_ROOT, asyncIndex);

    const syncUris = syncIndex.allFileIndexes().map((f) => f.uri).sort();
    const asyncUris = asyncIndex.allFileIndexes().map((f) => f.uri).sort();
    expect(asyncUris).toEqual(syncUris);
  });

  it("Bug fix: includeVendor also opts indexWorkspaceInBackground into vendor/", async () => {
    const index = new SymbolIndex();
    await indexWorkspaceInBackground(FIXTURE_ROOT, index, { includeVendor: true });
    expect(index.getFileIndex(uriFor("vendor/some-package/src/Ignored.php"))).toBeDefined();
  });

  it("reports fileCount and reindexes everything as a cache miss when no cache is given", async () => {
    const index = new SymbolIndex();
    const result = await indexWorkspaceInBackground(FIXTURE_ROOT, index);

    expect(result.fileCount).toBeGreaterThan(0);
    expect(result.cacheHits).toBe(0);
  });

  it("layer 1: a cache entry whose size+mtime match the file on disk is trusted without re-parsing", async () => {
    dir = mkdtempSync(join(tmpdir(), "index-bg-"));
    const filePath = join(dir, "Foo.php");
    writeFileSync(filePath, "<?php\nclass Foo {}\n");
    const uri = pathToFileURL(filePath).href;
    const stat = statSync(filePath);

    const cache = new Map<string, CacheEntry>([[uri, { size: stat.size, mtimeMs: stat.mtimeMs, hash: "irrelevant", fileIndex: fakeFileIndex(uri) }]]);
    const index = new SymbolIndex();
    const result = await indexWorkspaceInBackground(dir, index, { cache });

    expect(index.getFileIndex(uri)?.namespace).toBe("__from_cache__");
    expect(result.cacheHits).toBe(1);
  });

  it("layer 2: a stale mtime but matching content hash is still reused (e.g. after a git checkout)", async () => {
    dir = mkdtempSync(join(tmpdir(), "index-bg-"));
    const filePath = join(dir, "Foo.php");
    const contents = "<?php\nclass Foo {}\n";
    writeFileSync(filePath, contents);
    const uri = pathToFileURL(filePath).href;

    const { computeFileHash } = await import("../cache/diskCache");
    const cache = new Map<string, CacheEntry>([
      [uri, { size: -1, mtimeMs: -1, hash: computeFileHash(contents), fileIndex: fakeFileIndex(uri) }],
    ]);
    const index = new SymbolIndex();
    const result = await indexWorkspaceInBackground(dir, index, { cache });

    expect(index.getFileIndex(uri)?.namespace).toBe("__from_cache__");
    expect(result.cacheHits).toBe(1);
  });

  it("a cache entry with a mismatched hash is not reused — the file is freshly parsed", async () => {
    dir = mkdtempSync(join(tmpdir(), "index-bg-"));
    const filePath = join(dir, "Foo.php");
    writeFileSync(filePath, "<?php\nclass Foo {}\n");
    const uri = pathToFileURL(filePath).href;

    const cache = new Map<string, CacheEntry>([[uri, { size: -1, mtimeMs: -1, hash: "stale-hash", fileIndex: fakeFileIndex(uri) }]]);
    const index = new SymbolIndex();
    const result = await indexWorkspaceInBackground(dir, index, { cache });

    expect(index.getFileIndex(uri)?.namespace).toBeUndefined();
    expect(index.getFileIndex(uri)?.symbols.some((s) => s.name === "Foo")).toBe(true);
    expect(result.cacheHits).toBe(0);
  });

  it("onCacheEntry is called with a fresh entry (correct hash) for a freshly-parsed file", async () => {
    dir = mkdtempSync(join(tmpdir(), "index-bg-"));
    const filePath = join(dir, "Foo.php");
    const contents = "<?php\nclass Foo {}\n";
    writeFileSync(filePath, contents);
    const uri = pathToFileURL(filePath).href;

    const { computeFileHash } = await import("../cache/diskCache");
    const seen = new Map<string, CacheEntry>();
    const index = new SymbolIndex();
    await indexWorkspaceInBackground(dir, index, { onCacheEntry: (u, entry) => seen.set(u, entry) });

    expect(seen.get(uri)?.hash).toBe(computeFileHash(contents));
  });

  it("yields the event loop every batchSize files, reporting progress along the way", async () => {
    dir = mkdtempSync(join(tmpdir(), "index-bg-"));
    for (let i = 0; i < 5; i++) writeFileSync(join(dir, `File${i}.php`), `<?php\nclass File${i} {}\n`);

    const progressCalls: Array<[number, number]> = [];
    const index = new SymbolIndex();
    const result = await indexWorkspaceInBackground(dir, index, {
      batchSize: 1,
      onProgress: (done, total) => progressCalls.push([done, total]),
    });

    expect(result.fileCount).toBe(5);
    expect(progressCalls).toEqual([
      [1, 5],
      [2, 5],
      [3, 5],
      [4, 5],
      [5, 5],
    ]);
  });

  it("skips a file that disappears mid-scan instead of aborting the whole workspace", async () => {
    dir = mkdtempSync(join(tmpdir(), "index-bg-"));
    const survivorPath = join(dir, "Survivor.php");
    const vanishingPath = join(dir, "Vanishing.php");
    writeFileSync(survivorPath, "<?php\nclass Survivor {}\n");
    writeFileSync(vanishingPath, "<?php\nclass Vanishing {}\n");

    const index = new SymbolIndex();
    await indexWorkspaceInBackground(dir, index, {
      batchSize: 1,
      onProgress: (done) => {
        // Delete the second file before the loop gets to read it (files are
        // processed in directory-read order, alphabetical on most filesystems).
        if (done === 1) {
          try {
            unlinkSync(vanishingPath);
          } catch {
            // already gone / race lost — fine either way for this test
          }
        }
      },
    });

    expect(index.getFileIndex(pathToFileURL(survivorPath).href)).toBeDefined();
    expect(index.getFileIndex(pathToFileURL(vanishingPath).href)).toBeUndefined();
  });
});
