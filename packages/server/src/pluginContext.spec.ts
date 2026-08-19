import { fileURLToPath, pathToFileURL } from "node:url";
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

  it("getCallDataKeys reads a matching call's keyed-array data argument", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument("file:///web.php", "<?php\nview('welcome', ['title' => $title]);\n"));
    const context = createPluginContext(index, new CrossFileIndex("/workspace", index, {}));

    expect(context.getCallDataKeys("view", "welcome")).toEqual(["title"]);
    expect(context.getCallDataKeys("view", "missing")).toEqual([]);
  });

  it("getDocumentText defaults to reading the file straight from disk", () => {
    const index = new SymbolIndex();
    const context = createPluginContext(index, new CrossFileIndex(FIXTURE_ROOT, index, {}));

    const uri = pathToFileURL(`${FIXTURE_ROOT}/resources/views/welcome.blade.php`).href;
    expect(context.getDocumentText(uri)).toContain("@extends");
    expect(context.getDocumentText("file:///does/not/exist.php")).toBeUndefined();
  });

  it("getDocumentText prefers a supplied live-buffer accessor over disk", () => {
    const index = new SymbolIndex();
    const context = createPluginContext(index, new CrossFileIndex(FIXTURE_ROOT, index, {}), (uri) =>
      uri === "file:///open-buffer.blade.php" ? "live content" : undefined,
    );

    expect(context.getDocumentText("file:///open-buffer.blade.php")).toBe("live content");
  });

  it("relativePathOf returns a POSIX-style path relative to the workspace root", () => {
    const index = new SymbolIndex();
    const context = createPluginContext(index, new CrossFileIndex(FIXTURE_ROOT, index, {}));

    const uri = pathToFileURL(`${FIXTURE_ROOT}/resources/views/welcome.blade.php`).href;
    expect(context.relativePathOf(uri)).toBe("resources/views/welcome.blade.php");
    expect(context.relativePathOf("file:///outside/workspace.php")).toBeUndefined();
  });
});
