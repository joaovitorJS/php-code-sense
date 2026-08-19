import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { CrossFileIndex } from "../indexer/crossFileIndex";
import { loadComposerAutoload } from "../indexer/composerAutoload";
import { indexWorkspace } from "../indexer/workspaceIndexer";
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
