import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { CrossFileIndex, findSymbolByFqn, resolveReferenceFqn } from "./crossFileIndex";
import { loadComposerAutoload } from "./composerAutoload";
import { SymbolIndex } from "./symbolIndex";
import { indexWorkspace } from "./workspaceIndexer";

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

  it("resolves an interface, trait, or enum reference, not just classes", () => {
    const symbolIndex = new SymbolIndex();
    symbolIndex.indexDocument(parseDocument("file:///shape.php", "<?php\nnamespace App;\ninterface Shape {}\n"));
    symbolIndex.indexDocument(parseDocument("file:///log.php", "<?php\nnamespace App;\ntrait Loggable {}\n"));
    symbolIndex.indexDocument(parseDocument("file:///status.php", "<?php\nnamespace App;\nenum Status {}\n"));

    const crossFileIndex = new CrossFileIndex("/workspace", symbolIndex, {});

    expect(crossFileIndex.findDeclarationUri("App\\Shape")).toBe("file:///shape.php");
    expect(crossFileIndex.findDeclarationUri("App\\Loggable")).toBe("file:///log.php");
    expect(crossFileIndex.findDeclarationUri("App\\Status")).toBe("file:///status.php");
  });
});

describe("findSymbolByFqn", () => {
  it("finds a top-level symbol of any kind by its FQN", () => {
    const symbolIndex = new SymbolIndex();
    symbolIndex.indexDocument(parseDocument("file:///a.php", "<?php\nnamespace App\\Models;\nclass Post {}\n"));
    symbolIndex.indexDocument(
      parseDocument("file:///b.php", "<?php\nnamespace App\\Models;\nenum PostStatus: string {\n    case Draft = 'draft';\n}\n"),
    );

    const post = findSymbolByFqn(symbolIndex, "App\\Models\\Post");
    expect(post?.uri).toBe("file:///a.php");
    expect(post?.symbol.kind).toBe("class");

    const status = findSymbolByFqn(symbolIndex, "App\\Models\\PostStatus");
    expect(status?.uri).toBe("file:///b.php");
    expect(status?.symbol.kind).toBe("enum");
  });

  it("does not match a member (method/property/constant) by a bare FQN", () => {
    const symbolIndex = new SymbolIndex();
    symbolIndex.indexDocument(
      parseDocument("file:///a.php", "<?php\nnamespace App\\Models;\nclass Post {\n    public function save(): void {}\n}\n"),
    );

    expect(findSymbolByFqn(symbolIndex, "App\\Models\\Post\\save")).toBeUndefined();
  });

  it("returns undefined for a FQN nothing declares", () => {
    const symbolIndex = new SymbolIndex();
    expect(findSymbolByFqn(symbolIndex, "App\\Models\\DoesNotExist")).toBeUndefined();
  });

  it("finds symbols of different kinds against the real fixture", () => {
    const symbolIndex = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, symbolIndex);

    const post = findSymbolByFqn(symbolIndex, "App\\Models\\Post");
    expect(post?.symbol.kind).toBe("class");

    const status = findSymbolByFqn(symbolIndex, "App\\Models\\PostStatus");
    expect(status?.symbol.kind).toBe("enum");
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

  it("resolves self/static to the enclosing class's own FQN", () => {
    const symbolIndex = new SymbolIndex();
    const fileIndex = symbolIndex.indexDocument(
      parseDocument("file:///a.php", "<?php\nnamespace App\\Models;\nclass Post {}\n"),
    );
    expect(resolveReferenceFqn(fileIndex, "self", "Post")).toBe("App\\Models\\Post");
    expect(resolveReferenceFqn(fileIndex, "static", "Post")).toBe("App\\Models\\Post");
  });

  it("resolves parent to the enclosing class's extends target, re-resolved via imports", () => {
    const symbolIndex = new SymbolIndex();
    const fileIndex = symbolIndex.indexDocument(
      parseDocument(
        "file:///a.php",
        "<?php\nnamespace App\\Support;\nuse App\\Support\\BaseRepository;\nclass PostRepository extends BaseRepository {}\n",
      ),
    );
    expect(resolveReferenceFqn(fileIndex, "parent", "PostRepository")).toBe("App\\Support\\BaseRepository");
  });

  it("leaves self/static/parent unresolved (returned as-is) without a containerClassName", () => {
    const symbolIndex = new SymbolIndex();
    const fileIndex = symbolIndex.indexDocument(parseDocument("file:///a.php", "<?php\nnamespace App;\n"));
    expect(resolveReferenceFqn(fileIndex, "self")).toBe("self");
    expect(resolveReferenceFqn(fileIndex, "parent")).toBe("parent");
  });
});

describe("findSymbolByFqn against a file with multiple namespace blocks (regression guard)", () => {
  it("resolves a class in a global `namespace { }` block correctly even when a later `namespace Sub { }` block follows it", () => {
    const symbolIndex = new SymbolIndex();
    symbolIndex.indexDocument(
      parseDocument(
        "file:///multi.php",
        "<?php\nnamespace {\n    class Global1 {}\n}\n\nnamespace Sub {\n    class Scoped {}\n}\n",
      ),
    );

    expect(findSymbolByFqn(symbolIndex, "Global1")?.symbol.kind).toBe("class");
    expect(findSymbolByFqn(symbolIndex, "Sub\\Scoped")?.symbol.kind).toBe("class");
  });
});

describe("isWithinOwnNamespace (bug fix)", () => {
  it("is true for a FQN under one of the project's own PSR-4 prefixes", () => {
    const symbolIndex = new SymbolIndex();
    const crossFileIndex = new CrossFileIndex("/workspace", symbolIndex, { "App\\": ["app/"] });
    expect(crossFileIndex.isWithinOwnNamespace("App\\Models\\Post")).toBe(true);
  });

  it("is false for a third-party vendor FQN not covered by any of the project's own PSR-4 prefixes", () => {
    const symbolIndex = new SymbolIndex();
    const crossFileIndex = new CrossFileIndex("/workspace", symbolIndex, { "App\\": ["app/"] });
    expect(crossFileIndex.isWithinOwnNamespace("Illuminate\\Auth\\Access\\AuthorizationException")).toBe(false);
  });

  it("is true for everything when the project declares no PSR-4 prefixes at all (no composer.json/psr-4 info)", () => {
    const symbolIndex = new SymbolIndex();
    const crossFileIndex = new CrossFileIndex("/workspace", symbolIndex, {});
    expect(crossFileIndex.isWithinOwnNamespace("Illuminate\\Auth\\Access\\AuthorizationException")).toBe(true);
  });
});
