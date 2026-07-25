import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { CrossFileIndex, resolveReferenceFqn } from "./crossFileIndex";
import { loadComposerAutoload } from "./composerAutoload";
import { SymbolIndex } from "./symbolIndex";

// CLAUDE.md rule 4: every new language feature needs a test running against
// at least one fixture in fixtures/.
const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));

describe("CrossFileIndex", () => {
  it("resolves a FQN declared in an already-indexed file", () => {
    const symbolIndex = new SymbolIndex();
    symbolIndex.indexDocument(
      parseDocument("file:///models/post.php", "<?php\nnamespace App\\Models;\nclass Post {}\n"),
    );
    symbolIndex.indexDocument(
      parseDocument("file:///models/comment.php", "<?php\nnamespace App\\Models;\nclass Comment {}\n"),
    );

    const crossFileIndex = new CrossFileIndex("/workspace", symbolIndex, {});

    expect(crossFileIndex.findDeclarationUri("App\\Models\\Post")).toBe("file:///models/post.php");
    expect(crossFileIndex.findDeclarationUri("App\\Models\\Comment")).toBe("file:///models/comment.php");
  });

  it("resolves classes across different namespaces", () => {
    const symbolIndex = new SymbolIndex();
    symbolIndex.indexDocument(parseDocument("file:///a.php", "<?php\nnamespace App\\Models;\nclass Post {}\n"));
    symbolIndex.indexDocument(
      parseDocument("file:///b.php", "<?php\nnamespace App\\Http\\Controllers;\nclass PostController {}\n"),
    );

    const crossFileIndex = new CrossFileIndex("/workspace", symbolIndex, {});

    expect(crossFileIndex.findDeclarationUri("App\\Models\\Post")).toBe("file:///a.php");
    expect(crossFileIndex.findDeclarationUri("App\\Http\\Controllers\\PostController")).toBe("file:///b.php");
  });

  it("trims a leading backslash from a fully-qualified name", () => {
    const symbolIndex = new SymbolIndex();
    symbolIndex.indexDocument(parseDocument("file:///a.php", "<?php\nnamespace App\\Models;\nclass Post {}\n"));

    const crossFileIndex = new CrossFileIndex("/workspace", symbolIndex, {});

    expect(crossFileIndex.findDeclarationUri("\\App\\Models\\Post")).toBe("file:///a.php");
  });

  it("falls back to PSR-4 and lazily indexes a file not yet in the SymbolIndex", () => {
    const symbolIndex = new SymbolIndex();
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, symbolIndex, autoload);

    const expectedUri = pathToFileURL(`${FIXTURE_ROOT}/app/Models/Post.php`).href;
    expect(symbolIndex.getFileIndex(expectedUri)).toBeUndefined();

    expect(crossFileIndex.findDeclarationUri("App\\Models\\Post")).toBe(expectedUri);
    expect(symbolIndex.getFileIndex(expectedUri)).toBeDefined();
  });

  it("returns undefined for a FQN with no indexed declaration and no autoload match", () => {
    const symbolIndex = new SymbolIndex();
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, symbolIndex, autoload);

    expect(crossFileIndex.findDeclarationUri("App\\Models\\DoesNotExist")).toBeUndefined();
  });
});

describe("resolveReferenceFqn", () => {
  it("resolves a bare name via a matching use import", () => {
    const symbolIndex = new SymbolIndex();
    const fileIndex = symbolIndex.indexDocument(
      parseDocument("file:///a.php", "<?php\nnamespace App\\Http\\Controllers;\nuse App\\Models\\Post;\n"),
    );
    expect(resolveReferenceFqn(fileIndex, "Post")).toBe("App\\Models\\Post");
  });

  it("falls back to the file's own namespace when no import matches", () => {
    const symbolIndex = new SymbolIndex();
    const fileIndex = symbolIndex.indexDocument(parseDocument("file:///a.php", "<?php\nnamespace App\\Models;\n"));
    expect(resolveReferenceFqn(fileIndex, "Comment")).toBe("App\\Models\\Comment");
  });

  it("uses the name as-is when there's no namespace and no import", () => {
    const symbolIndex = new SymbolIndex();
    const fileIndex = symbolIndex.indexDocument(parseDocument("file:///a.php", "<?php\n"));
    expect(resolveReferenceFqn(fileIndex, "SomeGlobalClass")).toBe("SomeGlobalClass");
  });

  it("strips a leading backslash from an already fully-qualified name", () => {
    const symbolIndex = new SymbolIndex();
    const fileIndex = symbolIndex.indexDocument(parseDocument("file:///a.php", "<?php\nnamespace App;\n"));
    expect(resolveReferenceFqn(fileIndex, "\\Illuminate\\Support\\Str")).toBe("Illuminate\\Support\\Str");
  });
});
