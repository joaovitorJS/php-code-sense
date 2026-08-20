import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { CrossFileIndex } from "../indexer/crossFileIndex";
import { loadComposerAutoload } from "../indexer/composerAutoload";
import { indexWorkspace } from "../indexer/workspaceIndexer";
import { createDocumentLinkHandler } from "./documentLink";

const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));

describe("createDocumentLinkHandler", () => {
  it("returns [] for a document with no index yet", () => {
    const handler = createDocumentLinkHandler(new SymbolIndex());
    expect(handler({ textDocument: { uri: "file:///test.php" } })).toEqual([]);
  });

  it("links a require/include whose target resolves to a real file on disk, and skips one that doesn't", () => {
    const dir = mkdtempSync(join(tmpdir(), "php-code-sense-doclink-"));
    try {
      writeFileSync(join(dir, "helpers.php"), "<?php\n");
      const uri = pathToFileURL(join(dir, "main.php")).href;
      const index = new SymbolIndex();
      index.indexDocument(parseDocument(uri, "<?php\nrequire 'helpers.php';\ninclude 'missing.php';\n"));

      const links = createDocumentLinkHandler(index)({ textDocument: { uri } });
      expect(links).toHaveLength(1);
      expect(links[0]?.target).toBe(pathToFileURL(join(dir, "helpers.php")).href);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not link a require/include with a dynamic (non-literal) target", () => {
    const uri = "file:///test.php";
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(uri, "<?php\nrequire __DIR__ . '/helpers.php';\n"));
    expect(createDocumentLinkHandler(index)({ textDocument: { uri } })).toEqual([]);
  });

  it("links an @see docblock tag to the class it resolves to", () => {
    const uri = "file:///comment.php";
    const postUri = "file:///post.php";
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(postUri, "<?php\nnamespace App\\Models;\nclass Post {}\n"));
    index.indexDocument(
      parseDocument(uri, "<?php\nnamespace App\\Models;\n\n/**\n * @see Post\n */\nclass Comment {}\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const links = createDocumentLinkHandler(index, crossFileIndex)({ textDocument: { uri } });
    expect(links).toHaveLength(1);
    expect(links[0]?.target).toBe(postUri);
  });

  it("skips an @see tag that doesn't resolve to any indexed class", () => {
    const uri = "file:///comment.php";
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(uri, "<?php\n/**\n * @see NoSuchClass\n */\nclass Comment {}\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    expect(createDocumentLinkHandler(index, crossFileIndex)({ textDocument: { uri } })).toEqual([]);
  });

  it("against the real fixture: bootstrap/app.php's require links to bootstrap/helpers.php", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, loadComposerAutoload(FIXTURE_ROOT));
    const uri = pathToFileURL(`${FIXTURE_ROOT}/bootstrap/app.php`).href;

    const links = createDocumentLinkHandler(index, crossFileIndex)({ textDocument: { uri } });
    const helpersUri = pathToFileURL(`${FIXTURE_ROOT}/bootstrap/helpers.php`).href;
    expect(links.some((l) => l.target === helpersUri)).toBe(true);
    expect(existsSync(fileURLToPath(helpersUri))).toBe(true);
  });

  it("against the real fixture: Comment.php's @see tag links to Post.php", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, loadComposerAutoload(FIXTURE_ROOT));
    const uri = pathToFileURL(`${FIXTURE_ROOT}/app/Models/Comment.php`).href;

    const links = createDocumentLinkHandler(index, crossFileIndex)({ textDocument: { uri } });
    const postUri = pathToFileURL(`${FIXTURE_ROOT}/app/Models/Post.php`).href;
    expect(links.some((l) => l.target === postUri)).toBe(true);
  });
});
