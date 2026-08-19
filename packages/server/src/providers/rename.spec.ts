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

  it("prepareRename reports 'not renameable' for a function reference", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    index.indexDocument(parseDocument(uri, "<?php\nfunction bar() {}\nbar();\n"));

    expect(createPrepareRenameHandler(index)({ textDocument: { uri }, position: { line: 2, character: 0 } })).toBeUndefined();
    expect(createRenameHandler(index)({ textDocument: { uri }, position: { line: 2, character: 0 }, newName: "baz" })).toBeUndefined();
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
});
