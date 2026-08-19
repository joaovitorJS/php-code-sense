import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "./parser/parseDocument";
import { SymbolIndex } from "./indexer/symbolIndex";
import { CrossFileIndex } from "./indexer/crossFileIndex";
import { createPluginContext } from "./pluginContext";

const FIXTURE_ROOT = fileURLToPath(new URL("../../../fixtures/minimal-laravel-app", import.meta.url));

describe("createPluginContext", () => {
  it("findClassLocation resolves an indexed class to its declaration site", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument("file:///post.php", "<?php\nnamespace App\\Models;\nclass Post {}\n"));
    const context = createPluginContext(index, new CrossFileIndex("/workspace", index, {}));

    expect(context.findClassLocation("App\\Models\\Post")?.uri).toBe("file:///post.php");
    expect(context.findClassLocation("App\\Models\\DoesNotExist")).toBeUndefined();
  });

  it("isSameOrDescendantOf delegates to the hierarchy check", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument("file:///a.php", "<?php\nnamespace App;\nclass A {}\n"));
    index.indexDocument(parseDocument("file:///b.php", "<?php\nnamespace App;\nclass B extends A {}\n"));
    const context = createPluginContext(index, new CrossFileIndex("/workspace", index, {}));

    expect(context.isSameOrDescendantOf("App\\B", "App\\A")).toBe(true);
    expect(context.isSameOrDescendantOf("App\\A", "App\\B")).toBe(false);
  });

  it("getSuperclassFqn resolves the extends target to a FQN", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument("file:///a.php", "<?php\nnamespace App;\nclass A {}\n"));
    index.indexDocument(parseDocument("file:///b.php", "<?php\nnamespace App;\nclass B extends A {}\n"));
    const context = createPluginContext(index, new CrossFileIndex("/workspace", index, {}));

    expect(context.getSuperclassFqn("App\\B")).toBe("App\\A");
    expect(context.getSuperclassFqn("App\\A")).toBeUndefined();
  });

  it("getPropertyStringArrayValues reads a plain string-array property initializer", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument("file:///post.php", "<?php\nnamespace App\\Models;\nclass Post {\n    protected $fillable = ['title', 'body'];\n}\n"),
    );
    const context = createPluginContext(index, new CrossFileIndex("/workspace", index, {}));

    expect(context.getPropertyStringArrayValues("App\\Models\\Post", "fillable")).toEqual(["title", "body"]);
    expect(context.getPropertyStringArrayValues("App\\Models\\Post", "missing")).toBeUndefined();
  });

  it("findCallArgumentReferences finds a string argument to a call by its short name, across every indexed file", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument("file:///web.php", "<?php\nRoute::get('/x', fn () => 1)->name('posts.show');\n"));
    const context = createPluginContext(index, new CrossFileIndex("/workspace", index, {}));

    expect(context.findCallArgumentReferences("name", "posts.show")).toEqual([
      { uri: "file:///web.php", line: 1, character: expect.any(Number) },
    ]);
    expect(context.findCallArgumentReferences("name", "no.such.route")).toEqual([]);
  });

  it("resolveWorkspaceFile resolves a path relative to the workspace root when it exists on disk", () => {
    const index = new SymbolIndex();
    const context = createPluginContext(index, new CrossFileIndex(FIXTURE_ROOT, index, {}));

    const found = context.resolveWorkspaceFile("resources/views/welcome.blade.php");
    expect(found?.uri.endsWith("welcome.blade.php")).toBe(true);
    expect(found?.line).toBe(0);

    expect(context.resolveWorkspaceFile("resources/views/does-not-exist.blade.php")).toBeUndefined();
  });
});
