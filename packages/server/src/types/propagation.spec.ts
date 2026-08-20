import type { FrameworkPlugin, PluginContext } from "@php-code-sense/shared";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { CrossFileIndex } from "../indexer/crossFileIndex";
import { loadComposerAutoload } from "../indexer/composerAutoload";
import { indexWorkspace } from "../indexer/workspaceIndexer";
import { createPluginContext } from "../pluginContext";
import { inferVariableTypeAtPosition, receiverClassFqn } from "./propagation";

// CLAUDE.md rule 4: every new language feature needs a test running against
// at least one fixture in fixtures/.
const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));

const URI = "file:///test.php";
const END = { line: 999, character: 0 }; // "after everything" — the file's whole assignment history is in scope

describe("inferVariableTypeAtPosition", () => {
  it("propagates a `new` assignment through a variable-to-variable assignment", () => {
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(
      parseDocument(URI, "<?php\nnamespace App\\Models;\n$x = new Post();\n$y = $x;\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    expect(inferVariableTypeAtPosition(index, crossFileIndex, fileIndex, "y", END)).toEqual({
      kind: "class",
      name: "App\\Models\\Post",
    });
  });

  it("propagates a function call's declared return type", () => {
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(
      parseDocument(URI, "<?php\nfunction helper(): string {}\n$x = helper();\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    expect(inferVariableTypeAtPosition(index, crossFileIndex, fileIndex, "x", END)).toEqual({
      kind: "scalar",
      name: "string",
    });
  });

  it("propagates a literal's scalar type", () => {
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(parseDocument(URI, "<?php\n$x = 5;\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    expect(inferVariableTypeAtPosition(index, crossFileIndex, fileIndex, "x", END)).toEqual({
      kind: "scalar",
      name: "int",
    });
  });

  it("uses the most recent prior assignment (last-write-wins, textual order)", () => {
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(
      parseDocument(URI, "<?php\nnamespace App;\n$x = new Post();\n$x = new Comment();\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    expect(inferVariableTypeAtPosition(index, crossFileIndex, fileIndex, "x", END)).toEqual({
      kind: "class",
      name: "App\\Comment",
    });
  });

  it("ignores an assignment that happens after the query position", () => {
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(
      parseDocument(URI, "<?php\nnamespace App;\n$x = new Post();\n$x = new Comment();\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    // query right after line 2 (0-based) — before the second assignment on line 3
    expect(inferVariableTypeAtPosition(index, crossFileIndex, fileIndex, "x", { line: 2, character: 999 })).toEqual({
      kind: "class",
      name: "App\\Post",
    });
  });

  it("propagates through a method-call chain across files (`$post->author()->name`)", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument(
        "file:///author.php",
        "<?php\nnamespace App\\Models;\nclass Author {\n    public string $name;\n}\n",
      ),
    );
    index.indexDocument(
      parseDocument(
        "file:///post.php",
        "<?php\nnamespace App\\Models;\nclass Post {\n    public function author(): Author {}\n}\n",
      ),
    );
    const controllerFile = index.indexDocument(
      parseDocument(
        "file:///controller.php",
        "<?php\nnamespace App;\nuse App\\Models\\Post;\n$post = new Post();\n$name = $post->author()->name;\n",
      ),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    expect(inferVariableTypeAtPosition(index, crossFileIndex, controllerFile, "name", END)).toEqual({
      kind: "scalar",
      name: "string",
    });
  });

  it("returns undefined for a variable that's never assigned", () => {
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(parseDocument(URI, "<?php\necho $undeclared;\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    expect(inferVariableTypeAtPosition(index, crossFileIndex, fileIndex, "undeclared", END)).toBeUndefined();
  });

  it("propagates against the real fixture: $post from Post::find(), a magic docblock static", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, autoload);

    const controllerUri = pathToFileURL(`${FIXTURE_ROOT}/app/Http/Controllers/PostController.php`).href;
    const controllerFile = index.getFileIndex(controllerUri);
    expect(controllerFile).toBeDefined();

    const type = inferVariableTypeAtPosition(index, crossFileIndex, controllerFile!, "post", END);
    expect(type).toEqual({ kind: "class", name: "App\\Models\\Post" });
  });
});

describe("receiverClassFqn", () => {
  it("resolves `this` to the enclosing class, even though `this` is never assigned", () => {
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(parseDocument(URI, "<?php\nnamespace App;\nclass Post {\n  public function f() {}\n}\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    expect(receiverClassFqn(index, crossFileIndex, fileIndex, "this", END, "Post")).toBe("App\\Post");
  });

  it("returns undefined for `this` with no enclosing class", () => {
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(parseDocument(URI, "<?php\necho 1;\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    expect(receiverClassFqn(index, crossFileIndex, fileIndex, "this", END, undefined)).toBeUndefined();
  });

  it("resolves a plain variable via inferVariableTypeAtPosition, only when it's a class type", () => {
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(parseDocument(URI, "<?php\nclass Post {}\n$post = new Post();\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    expect(receiverClassFqn(index, crossFileIndex, fileIndex, "post", END, undefined)).toBe("Post");
  });

  it("returns undefined for an unresolvable receiver (e.g. an undeclared variable)", () => {
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(parseDocument(URI, "<?php\necho $undeclared;\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    expect(receiverClassFqn(index, crossFileIndex, fileIndex, "undeclared", END, undefined)).toBeUndefined();
  });
});

describe("Fase 10: falls back to a plugin's provideVirtualMembers when the core resolves nothing", () => {
  const fakeContext = {} as PluginContext; // the fake plugins below never actually read it

  it("resolves a property access through a virtual member with a real class type", () => {
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(
      parseDocument(URI, "<?php\nclass User {}\nclass Post {}\n$post = new Post();\n$author = $post->author;\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const plugins: FrameworkPlugin[] = [
      { name: "fake", provideVirtualMembers: (fqn) => (fqn === "Post" ? [{ name: "author", kind: "property", type: "User" }] : []) },
    ];

    const type = inferVariableTypeAtPosition(index, crossFileIndex, fileIndex, "author", END, undefined, 0, plugins, fakeContext);
    expect(type).toEqual({ kind: "class", name: "User" });
  });

  it('resolves a virtual method typed "static" back to the receiver\'s own class', () => {
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(parseDocument(URI, "<?php\nclass Post {}\n$post = new Post();\n$found = $post->firstOrFail();\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const plugins: FrameworkPlugin[] = [
      { name: "fake", provideVirtualMembers: (fqn) => (fqn === "Post" ? [{ name: "firstOrFail", kind: "method", type: "static" }] : []) },
    ];

    const type = inferVariableTypeAtPosition(index, crossFileIndex, fileIndex, "found", END, undefined, 0, plugins, fakeContext);
    expect(type).toEqual({ kind: "class", name: "Post" });
  });

  it("without plugins/pluginContext passed, the same code resolves to nothing (opt-in, not automatic)", () => {
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(
      parseDocument(URI, "<?php\nclass User {}\nclass Post {}\n$post = new Post();\n$author = $post->author;\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    expect(inferVariableTypeAtPosition(index, crossFileIndex, fileIndex, "author", END)).toBeUndefined();
  });

  it("a real declared property/method still wins over a plugin's virtual member of the same name", () => {
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(
      parseDocument(URI, "<?php\nclass Comment {}\nclass Post {\n  public Comment $author;\n}\n$post = new Post();\n$author = $post->author;\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const plugins: FrameworkPlugin[] = [
      { name: "fake", provideVirtualMembers: () => [{ name: "author", kind: "property" as const, type: "SomeOtherClass" }] },
    ];

    const type = inferVariableTypeAtPosition(index, crossFileIndex, fileIndex, "author", END, undefined, 0, plugins, fakeContext);
    expect(type).toEqual({ kind: "class", name: "Comment" });
  });
});

describe("Fase 11: collection chaining — array itemType, arrayAccess, and isCollectionElementAccessor", () => {
  const fakeContext = {} as PluginContext;

  it("chains a method call recognized as a collection-element-accessor into the array's itemType", () => {
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(
      parseDocument(URI, "<?php\nclass Comment {}\nclass Post {}\n$post = new Post();\n$title = $post->comments->first();\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const plugins: FrameworkPlugin[] = [
      {
        name: "fake",
        provideVirtualMembers: (fqn) => (fqn === "Post" ? [{ name: "comments", kind: "property", type: "Comment[]" }] : []),
        isCollectionElementAccessor: (methodName) => methodName === "first",
      },
    ];

    const type = inferVariableTypeAtPosition(index, crossFileIndex, fileIndex, "title", END, undefined, 0, plugins, fakeContext);
    expect(type).toEqual({ kind: "class", name: "Comment" });
  });

  it("a method not recognized as a collection-element-accessor doesn't resolve on an array receiver", () => {
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(
      parseDocument(URI, "<?php\nclass Comment {}\nclass Post {}\n$post = new Post();\n$title = $post->comments->somethingElse();\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const plugins: FrameworkPlugin[] = [
      {
        name: "fake",
        provideVirtualMembers: (fqn) => (fqn === "Post" ? [{ name: "comments", kind: "property", type: "Comment[]" }] : []),
        isCollectionElementAccessor: (methodName) => methodName === "first",
      },
    ];

    expect(inferVariableTypeAtPosition(index, crossFileIndex, fileIndex, "title", END, undefined, 0, plugins, fakeContext)).toBeUndefined();
  });

  it("resolves array-index access ($post->comments[0]) to the array's itemType", () => {
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(
      parseDocument(URI, "<?php\nclass Comment {}\nclass Post {}\n$post = new Post();\n$first = $post->comments[0];\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const plugins: FrameworkPlugin[] = [
      { name: "fake", provideVirtualMembers: (fqn) => (fqn === "Post" ? [{ name: "comments", kind: "property", type: "Comment[]" }] : []) },
    ];

    const type = inferVariableTypeAtPosition(index, crossFileIndex, fileIndex, "first", END, undefined, 0, plugins, fakeContext);
    expect(type).toEqual({ kind: "class", name: "Comment" });
  });

  it('resolves a virtual method typed "static[]" (e.g. Eloquent\'s get()/all()) to an array of the receiver\'s own class', () => {
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(parseDocument(URI, "<?php\nclass Post {}\n$post = new Post();\n$one = $post->get()->first();\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const plugins: FrameworkPlugin[] = [
      {
        name: "fake",
        provideVirtualMembers: (fqn) => (fqn === "Post" ? [{ name: "get", kind: "method", type: "static[]" }] : []),
        isCollectionElementAccessor: (methodName) => methodName === "first",
      },
    ];

    const type = inferVariableTypeAtPosition(index, crossFileIndex, fileIndex, "one", END, undefined, 0, plugins, fakeContext);
    expect(type).toEqual({ kind: "class", name: "Post" });
  });

  it("against the real fixture: Post->comments->first()->id resolves through the real hasMany relation and Comment's @property docblock", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, autoload);
    const pluginContext = createPluginContext(index, crossFileIndex);

    const uri = pathToFileURL(`${FIXTURE_ROOT}/app/Models/__fase11_test.php`).href;
    const fileIndex = index.indexDocument(
      parseDocument(uri, "<?php\nnamespace App\\Models;\n$post = new Post();\n$id = $post->comments->first()->id;\n"),
    );

    // Mirrors eloquent.ts's own "many" relation mapping (Fase 11), without
    // importing packages/laravel-plugin from packages/server (CLAUDE.md §1) —
    // real indexing/parsing/cross-file resolution against the real fixture,
    // just the plugin's method-name→relation-arity table stays test-local.
    const plugins: FrameworkPlugin[] = [
      {
        name: "fake-eloquent",
        provideVirtualMembers: (fqn, ctx) => {
          const call = ctx.getMethodReturnCall(fqn, "comments");
          return call?.calleeMethodName === "hasMany" && call.firstArgumentClassName
            ? [{ name: "comments", kind: "property" as const, type: `${call.firstArgumentClassName}[]` }]
            : [];
        },
        isCollectionElementAccessor: (methodName) => methodName === "first",
      },
    ];

    const type = inferVariableTypeAtPosition(index, crossFileIndex, fileIndex, "id", END, undefined, 0, plugins, pluginContext);
    expect(type).toEqual({ kind: "scalar", name: "int" });
  });
});
