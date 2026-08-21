import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { CrossFileIndex } from "../indexer/crossFileIndex";
import { loadComposerAutoload } from "../indexer/composerAutoload";
import { indexWorkspace } from "../indexer/workspaceIndexer";
import { createPrepareRenameHandler, createRenameHandler } from "./rename";

// CLAUDE.md rule 4: every new language feature needs a test running against
// at least one fixture in fixtures/.
const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));

describe("createPrepareRenameHandler / createRenameHandler", () => {
  it("renames a class declaration and every cross-file reference to it", () => {
    const index = new SymbolIndex();
    const modelUri = "file:///models/post.php";
    const controllerUri = "file:///controllers/post_controller.php";

    index.indexDocument(parseDocument(modelUri, "<?php\nnamespace App\\Models;\nclass Post {}\n"));
    index.indexDocument(
      parseDocument(
        controllerUri,
        "<?php\nnamespace App\\Http\\Controllers;\nuse App\\Models\\Post;\nclass C {\n  public function f() {\n    return new Post();\n  }\n}\n",
      ),
    );

    // line 2 (0-based): "class Post {}" — cursor on "Post"
    const prepare = createPrepareRenameHandler(index)({ textDocument: { uri: modelUri }, position: { line: 2, character: 8 } });
    expect(prepare?.placeholder).toBe("Post");

    const edit = createRenameHandler(index)({
      textDocument: { uri: modelUri },
      position: { line: 2, character: 8 },
      newName: "Article",
    });

    expect(edit?.changes?.[modelUri]).toEqual([{ range: prepare!.range, newText: "Article" }]);
    // both the `use App\Models\Post;` import line and `new Post()` are edited.
    expect(edit?.changes?.[controllerUri]).toHaveLength(2);
    expect(edit?.changes?.[controllerUri]?.every((e) => e.newText === "Article")).toBe(true);
    // line 2 (0-based): `use App\Models\Post;` — only the "Post" segment is replaced, not the whole path.
    const importEdit = edit?.changes?.[controllerUri]?.find((e) => e.range.start.line === 2);
    expect(importEdit).toEqual({ range: { start: { line: 2, character: 15 }, end: { line: 2, character: 19 } }, newText: "Article" });
  });

  it("renames from a reference site too, not just the declaration", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    index.indexDocument(parseDocument(uri, "<?php\nclass Foo {}\nnew Foo();\n"));

    // line 2 (0-based): "new Foo();" — cursor on "Foo"
    const edit = createRenameHandler(index)({ textDocument: { uri }, position: { line: 2, character: 5 }, newName: "Bar" });
    expect(edit?.changes?.[uri]).toHaveLength(2);
  });

  it("Fase 9.4: renames a global function's declaration and every call site", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    index.indexDocument(parseDocument(uri, "<?php\nfunction bar() {}\nbar();\nbar();\n"));

    // line 1 (0-based): "function bar() {}" — cursor on "bar"
    const prepare = createPrepareRenameHandler(index)({ textDocument: { uri }, position: { line: 1, character: 10 } });
    expect(prepare?.placeholder).toBe("bar");

    const edit = createRenameHandler(index)({ textDocument: { uri }, position: { line: 1, character: 10 }, newName: "baz" });
    expect(edit?.changes?.[uri]).toHaveLength(3); // declaration + 2 call sites
    expect(edit?.changes?.[uri]?.every((e) => e.newText === "baz")).toBe(true);
  });

  it("Fase 9.4: renames a function starting from a call site too, not just the declaration", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    index.indexDocument(parseDocument(uri, "<?php\nfunction bar() {}\nbar();\n"));

    // line 2 (0-based): "bar();" — cursor on the call, not the declaration
    const edit = createRenameHandler(index)({ textDocument: { uri }, position: { line: 2, character: 0 }, newName: "baz" });
    expect(edit?.changes?.[uri]).toHaveLength(2);
  });

  it("Fase 9.4: renames a method's declaration and only the call-sites resolving to that exact class (not a same-named method elsewhere)", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    index.indexDocument(
      parseDocument(
        uri,
        "<?php\nclass Post {\n  public function save() {}\n}\nclass Invoice {\n  public function save() {}\n}\n$post = new Post();\n$post->save();\n$invoice = new Invoice();\n$invoice->save();\n",
      ),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    // line 2 (0-based): "  public function save() {}" — "save" starts at character 18
    const edit = createRenameHandler(index, crossFileIndex)({ textDocument: { uri }, position: { line: 2, character: 20 }, newName: "persist" });
    const postFileEdits = edit?.changes?.[uri] ?? [];

    // exactly 2 edits: Post's own declaration + $post->save() — never Invoice's save()
    expect(postFileEdits).toHaveLength(2);
    expect(postFileEdits.every((e) => e.newText === "persist")).toBe(true);
    // line 5 (Invoice::save's own declaration) must be untouched
    expect(postFileEdits.some((e) => e.range.start.line === 5)).toBe(false);
    // line 9 ($invoice->save()) must be untouched
    expect(postFileEdits.some((e) => e.range.start.line === 9)).toBe(false);
  });

  it("Fase 9.4: renaming a method skips a call-site whose receiver type can't be resolved (a chained call)", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    index.indexDocument(
      parseDocument(
        uri,
        "<?php\nclass Post {\n  public function author() { return $this; }\n  public function save() {}\n}\nfunction f() {\n  $x = new Post();\n  $x->author()->save();\n}\n",
      ),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    // line 3 (0-based): "  public function save() {}" — "save" starts at character 18
    const edit = createRenameHandler(index, crossFileIndex)({ textDocument: { uri }, position: { line: 3, character: 20 }, newName: "persist" });
    // only the declaration itself — the chained call's receiver isn't resolved, so it's skipped, not guessed at
    expect(edit?.changes?.[uri]).toHaveLength(1);
  });

  it("reports 'not renameable' for a magic-string call argument", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    index.indexDocument(parseDocument(uri, "<?php\nroute('posts.show');\n"));

    // cursor inside the string literal
    expect(createPrepareRenameHandler(index)({ textDocument: { uri }, position: { line: 1, character: 10 } })).toBeUndefined();
  });

  it("reports 'not renameable' when nothing is under the cursor", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    index.indexDocument(parseDocument(uri, "<?php\n// just a comment\n"));

    expect(createPrepareRenameHandler(index)({ textDocument: { uri }, position: { line: 1, character: 0 } })).toBeUndefined();
  });

  it("renames an interface's own declaration too, not just its usages", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    index.indexDocument(parseDocument(uri, "<?php\ninterface Shape {}\nclass Circle implements Shape {}\n"));

    // line 1 (0-based): "interface Shape {}" — cursor on "Shape"
    const edit = createRenameHandler(index)({ textDocument: { uri }, position: { line: 1, character: 12 }, newName: "Polygon" });
    const declEdit = edit?.changes?.[uri]?.find((e) => e.range.start.line === 1);
    expect(declEdit?.newText).toBe("Polygon");
  });

  it("against the real fixture: renames App\\Models\\Post and updates every cross-file usage", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    new CrossFileIndex(FIXTURE_ROOT, index, autoload); // not used by rename directly, but mirrors real server wiring

    const modelUri = pathToFileURL(`${FIXTURE_ROOT}/app/Models/Post.php`).href;
    // line 12 (0-based): "class Post extends Model" — cursor on "Post"
    const prepare = createPrepareRenameHandler(index)({ textDocument: { uri: modelUri }, position: { line: 12, character: 8 } });
    expect(prepare?.placeholder).toBe("Post");

    const edit = createRenameHandler(index)({ textDocument: { uri: modelUri }, position: { line: 12, character: 8 }, newName: "Article" });
    const touchedUris = Object.keys(edit?.changes ?? {});
    expect(touchedUris).toContain(modelUri);

    const controllerUri = pathToFileURL(`${FIXTURE_ROOT}/app/Http/Controllers/PostController.php`).href;
    expect(touchedUris).toContain(controllerUri);
    expect(edit?.changes?.[controllerUri]?.every((e) => e.newText === "Article")).toBe(true);
  });

  it("Fase 9.4, against the real fixture: renames App\\Models\\Post::publish and updates its cross-file call site", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, autoload);

    const modelUri = pathToFileURL(`${FIXTURE_ROOT}/app/Models/Post.php`).href;
    // line 20 (0-based): "    public function publish(): void" — "publish" starts at column 20
    const prepare = createPrepareRenameHandler(index, crossFileIndex)({ textDocument: { uri: modelUri }, position: { line: 20, character: 22 } });
    expect(prepare?.placeholder).toBe("publish");

    const edit = createRenameHandler(index, crossFileIndex)({
      textDocument: { uri: modelUri },
      position: { line: 20, character: 22 },
      newName: "release",
    });
    expect(edit?.changes?.[modelUri]?.[0]?.newText).toBe("release");

    const controllerUri = pathToFileURL(`${FIXTURE_ROOT}/app/Http/Controllers/PostController.php`).href;
    // line 16 (0-based): "        $post->publish();"
    expect(edit?.changes?.[controllerUri]).toEqual([
      { range: { start: { line: 16, character: 15 }, end: { line: 16, character: 22 } }, newText: "release" },
    ]);
  });

  it("Fase 9.5: renames every occurrence of a variable within its enclosing function, not a same-named variable in another function", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    index.indexDocument(
      parseDocument(
        uri,
        "<?php\nfunction f() {\n  $x = 1;\n  echo $x;\n  $y = $x + 1;\n}\nfunction g() {\n  $x = 2;\n  echo $x;\n}\n",
      ),
    );

    // line 2 (0-based): "  $x = 1;" inside f()
    const prepare = createPrepareRenameHandler(index)({ textDocument: { uri }, position: { line: 2, character: 3 } });
    expect(prepare?.placeholder).toBe("x");

    const edit = createRenameHandler(index)({ textDocument: { uri }, position: { line: 2, character: 3 }, newName: "count" });
    const edits = edit?.changes?.[uri] ?? [];

    expect(edits).toHaveLength(3); // f()'s assignment, echo, and the $x on the right of "$y = $x + 1"
    expect(edits.every((e) => e.newText === "count")).toBe(true);
    expect(edits.every((e) => e.range.start.line <= 4)).toBe(true); // never touches g()'s own $x (lines 7-8)
  });

  it("Fase 9.5: renames a variable starting from a read, not just its first assignment", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    index.indexDocument(parseDocument(uri, "<?php\nfunction f() {\n  $x = 1;\n  echo $x;\n}\n"));

    // line 3 (0-based): "  echo $x;" — cursor on the read, not the assignment
    const edit = createRenameHandler(index)({ textDocument: { uri }, position: { line: 3, character: 8 }, newName: "count" });
    expect(edit?.changes?.[uri]).toHaveLength(2);
  });

  it("Fase 9.5: at the top level (no enclosing function), a variable rename spans the whole file", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    index.indexDocument(parseDocument(uri, "<?php\n$x = 1;\necho $x;\n"));

    const edit = createRenameHandler(index)({ textDocument: { uri }, position: { line: 1, character: 1 }, newName: "count" });
    expect(edit?.changes?.[uri]).toHaveLength(2);
  });
});

describe("createRenameHandler — Fase 13: rename-with-file-move", () => {
  it("without the client capability, stays text-only (changes, not documentChanges) — same as before Fase 13", () => {
    const index = new SymbolIndex();
    const uri = "file:///Post.php";
    index.indexDocument(parseDocument(uri, "<?php\nclass Post {}\n"));

    const edit = createRenameHandler(index, undefined, [], undefined, false)({ textDocument: { uri }, position: { line: 1, character: 6 }, newName: "Article" });
    expect(edit?.changes).toBeDefined();
    expect(edit?.documentChanges).toBeUndefined();
  });

  it("with the client capability, renaming a class moves its file to match, alongside the text edits", () => {
    const index = new SymbolIndex();
    const uri = "file:///app/Models/Post.php";
    index.indexDocument(parseDocument(uri, "<?php\nnamespace App\\Models;\nclass Post {}\n"));

    const edit = createRenameHandler(index, undefined, [], undefined, true)({ textDocument: { uri }, position: { line: 2, character: 6 }, newName: "Article" });
    expect(edit?.changes).toBeUndefined();
    const renameOp = edit?.documentChanges?.find((change): change is { kind: "rename"; oldUri: string; newUri: string } => "kind" in change && change.kind === "rename");
    expect(renameOp?.oldUri).toBe(uri);
    expect(renameOp?.newUri).toBe("file:///app/Models/Article.php");

    const textEdit = edit?.documentChanges?.find((change): change is { textDocument: { uri: string }; edits: unknown[] } => "textDocument" in change);
    expect(textEdit?.textDocument.uri).toBe(uri);
  });

  it("with the client capability, a method rename is still text-only — no file is moved", () => {
    const index = new SymbolIndex();
    const uri = "file:///Post.php";
    index.indexDocument(parseDocument(uri, "<?php\nclass Post {\n  public function save() {}\n}\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    // line 2 (0-based): "  public function save() {}" — cursor on "save"
    const edit = createRenameHandler(index, crossFileIndex, [], undefined, true)({ textDocument: { uri }, position: { line: 2, character: 20 }, newName: "persist" });
    expect(edit?.documentChanges).toBeUndefined();
    expect(edit?.changes).toBeDefined();
  });

  it("against the real fixture: renaming Post with the capability produces a RenameFile to Article.php in the same directory", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);

    const modelUri = pathToFileURL(`${FIXTURE_ROOT}/app/Models/Post.php`).href;
    const edit = createRenameHandler(index, undefined, [], undefined, true)({ textDocument: { uri: modelUri }, position: { line: 12, character: 8 }, newName: "Article" });

    const renameOp = edit?.documentChanges?.find((change): change is { kind: "rename"; oldUri: string; newUri: string } => "kind" in change && change.kind === "rename");
    expect(renameOp?.oldUri).toBe(modelUri);
    expect(renameOp?.newUri).toBe(pathToFileURL(`${FIXTURE_ROOT}/app/Models/Article.php`).href);
  });
});
