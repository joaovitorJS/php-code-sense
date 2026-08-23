import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { CrossFileIndex } from "../indexer/crossFileIndex";
import { loadComposerAutoload } from "../indexer/composerAutoload";
import { indexWorkspace } from "../indexer/workspaceIndexer";
import { createDocumentHighlightHandler } from "./documentHighlight";

const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));

describe("createDocumentHighlightHandler", () => {
  it("highlights every reference to a class within this file only, not its declaration in another file nor a match in a third file", () => {
    const index = new SymbolIndex();
    const declUri = "file:///base.php";
    const aUri = "file:///a.php";
    const bUri = "file:///b.php";
    index.indexDocument(parseDocument(declUri, "<?php\nnamespace App;\nclass Base {}\n"));
    index.indexDocument(parseDocument(aUri, "<?php\nnamespace App;\nclass A extends Base {}\n"));
    index.indexDocument(parseDocument(bUri, "<?php\nnamespace App;\nclass B extends Base {}\n"));

    // line 2 (0-based): "class A extends Base {}" — cursor on "Base"
    const result = createDocumentHighlightHandler(index)({ textDocument: { uri: aUri }, position: { line: 2, character: 18 } });
    expect(result).toEqual([{ range: { start: { line: 2, character: 16 }, end: { line: 2, character: 20 } } }]);
  });

  it("includes the class's own declaration when the cursor is on it, alongside in-file references", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    index.indexDocument(parseDocument(uri, "<?php\nnamespace App;\nclass Base {}\nclass A extends Base {}\n"));

    // line 2 (0-based): "class Base {}" — cursor on "Base"'s own declaration
    const result = createDocumentHighlightHandler(index)({ textDocument: { uri }, position: { line: 2, character: 8 } });
    expect(result).toHaveLength(2);
    expect(result).toContainEqual({ range: { start: { line: 2, character: 6 }, end: { line: 2, character: 10 } } }); // the declaration itself
    expect(result).toContainEqual({ range: { start: { line: 3, character: 16 }, end: { line: 3, character: 20 } } }); // the extends reference
  });

  it("highlights every call to a function within this file, plus its declaration", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    index.indexDocument(parseDocument(uri, "<?php\nfunction helper() {}\nhelper();\nhelper();\n"));

    // line 2: "helper();" — cursor on the call
    const result = createDocumentHighlightHandler(index)({ textDocument: { uri }, position: { line: 2, character: 2 } });
    expect(result).toHaveLength(3); // declaration + 2 calls
  });

  it("highlights every call to the same method (resolved via the class hierarchy, not just by name), plus its declaration when in-file", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    index.indexDocument(
      parseDocument(
        uri,
        [
          "<?php",
          "namespace App;",
          "class Base { public function save(): void {} }",
          "class Child extends Base {}",
          "class Unrelated { public function save(): void {} }",
          "function run() {",
          "  $c = new Child();",
          "  $u = new Unrelated();",
          "  $c->save();",
          "  $u->save();",
          "}",
        ].join("\n"),
      ),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    // line 8 (0-based): "  $c->save();" — cursor on "save"
    const result = createDocumentHighlightHandler(index, crossFileIndex)({ textDocument: { uri }, position: { line: 8, character: 8 } });

    expect(result).toHaveLength(2); // Base::save's own declaration + $c->save() — not $u->save() (Unrelated is a different, unrelated method)
    expect(result).toContainEqual({ range: { start: { line: 8, character: 6 }, end: { line: 8, character: 10 } } });
    expect(result).toContainEqual({ range: { start: { line: 2, character: 29 }, end: { line: 2, character: 33 } } });
  });

  it("Bug fix: highlights $this->service->method() via the promoted property's real type, not a same-named method on the current class", () => {
    const index = new SymbolIndex();
    const serviceUri = "file:///AddressService.php";
    const controllerUri = "file:///AddressController.php";

    index.indexDocument(
      parseDocument(serviceUri, "<?php\nnamespace App\\Services;\nclass AddressService {\n  public function destroy() {}\n}\n"),
    );
    index.indexDocument(
      parseDocument(
        controllerUri,
        [
          "<?php",
          "namespace App\\Http\\Controllers;",
          "use App\\Services\\AddressService;",
          "class AddressController {",
          "  public function __construct(public readonly AddressService $service) {}",
          "  public function update() {",
          "    $this->service->destroy();", // line 6 (0-based)
          "  }",
          "  public function destroy() {}", // an unrelated same-named method on THIS class
          "}",
        ].join("\n"),
      ),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    // "    $this->service->destroy();" — cursor on "destroy" (column 20)
    const result = createDocumentHighlightHandler(index, crossFileIndex)({
      textDocument: { uri: controllerUri },
      position: { line: 6, character: 22 },
    });

    // only the call site itself (in this file) — AddressService::destroy's own
    // declaration lives in a different file, so it's not part of this result
    expect(result).toEqual([{ range: { start: { line: 6, character: 20 }, end: { line: 6, character: 27 } } }]);
  });

  it("scopes a variable's occurrences to its own enclosing function, marking the assignment as Write and every other occurrence as Read", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    index.indexDocument(
      parseDocument(
        uri,
        ["<?php", "function a() {", "  $x = 1;", "  echo $x;", "}", "function b() {", "  $x = 2;", "  echo $x;", "}"].join("\n"),
      ),
    );

    // line 3 (0-based): "  echo $x;" inside a() — cursor on "$x"
    const result = createDocumentHighlightHandler(index)({ textDocument: { uri }, position: { line: 3, character: 8 } });

    expect(result).toHaveLength(2); // only a()'s own $x — not b()'s
    expect(result).toContainEqual({ range: { start: { line: 2, character: 2 }, end: { line: 2, character: 4 } }, kind: 3 }); // Write
    expect(result).toContainEqual({ range: { start: { line: 3, character: 7 }, end: { line: 3, character: 9 } }, kind: 2 }); // Read
  });

  it("returns undefined when the cursor isn't on a recognized symbol", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    index.indexDocument(parseDocument(uri, "<?php\n// just a comment\n"));
    expect(createDocumentHighlightHandler(index)({ textDocument: { uri }, position: { line: 1, character: 5 } })).toBeUndefined();
  });

  it("against the real fixture: highlights Post's own in-file occurrences in PostController.php, without reaching into Post.php", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, loadComposerAutoload(FIXTURE_ROOT));
    const controllerUri = pathToFileURL(`${FIXTURE_ROOT}/app/Http/Controllers/PostController.php`).href;

    // line 10 (0-based): "        return Post::find($id);" — cursor on "Post"
    const result = createDocumentHighlightHandler(index, crossFileIndex)({ textDocument: { uri: controllerUri }, position: { line: 10, character: 17 } });

    // the `use App\Models\Post;` import (line 4) + both `Post::find(...)` call sites (lines 10, 15) —
    // NOT Post's own class declaration, which lives in a different file (Post.php).
    expect(result).toHaveLength(3);
    expect(result?.every((h) => h.range.start.line !== 12)).toBe(true); // sanity: nothing from Post.php's own line range leaked in
  });

  it("against the real fixture: highlights publish()'s own call site in PostController.php, not its declaration in Post.php", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, loadComposerAutoload(FIXTURE_ROOT));
    const controllerUri = pathToFileURL(`${FIXTURE_ROOT}/app/Http/Controllers/PostController.php`).href;

    // line 16 (0-based): "        $post->publish();" — cursor on "publish"
    const result = createDocumentHighlightHandler(index, crossFileIndex)({ textDocument: { uri: controllerUri }, position: { line: 16, character: 17 } });

    expect(result).toEqual([{ range: { start: { line: 16, character: 15 }, end: { line: 16, character: 22 } } }]);
  });

  it("against the real fixture: scopes $post's highlight to findAndReturn(), marking its own assignment as Write", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, loadComposerAutoload(FIXTURE_ROOT));
    const controllerUri = pathToFileURL(`${FIXTURE_ROOT}/app/Http/Controllers/PostController.php`).href;

    // line 16 (0-based): "        $post->publish();" — cursor on "$post"
    const result = createDocumentHighlightHandler(index, crossFileIndex)({ textDocument: { uri: controllerUri }, position: { line: 16, character: 10 } });

    expect(result).toHaveLength(3); // the assignment (line 15) + the receiver (line 16) + the return (line 17)
    expect(result?.find((h) => h.range.start.line === 15)?.kind).toBe(3); // Write
    expect(result?.filter((h) => h.kind === 2)).toHaveLength(2); // Read
  });
});
