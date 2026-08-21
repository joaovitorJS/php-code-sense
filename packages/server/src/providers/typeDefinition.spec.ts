import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { CrossFileIndex } from "../indexer/crossFileIndex";
import { loadComposerAutoload } from "../indexer/composerAutoload";
import { indexWorkspace } from "../indexer/workspaceIndexer";
import { classFqnOfType, createTypeDefinitionHandler } from "./typeDefinition";

// CLAUDE.md rule 4: every new language feature needs a test running against
// at least one fixture in fixtures/.
const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));
const URI = "file:///test.php";

describe("classFqnOfType", () => {
  it("returns undefined for undefined", () => {
    expect(classFqnOfType(undefined)).toBeUndefined();
  });

  it("unwraps a plain class type", () => {
    expect(classFqnOfType({ kind: "class", name: "App\\Models\\Post" })).toBe("App\\Models\\Post");
  });

  it("unwraps a generic's own base (Collection<Post> -> Post)", () => {
    expect(classFqnOfType({ kind: "generic", base: "App\\Models\\Post", typeArguments: [] })).toBe("App\\Models\\Post");
  });

  it("unwraps a nullable's inner type (Post|null -> Post)", () => {
    expect(classFqnOfType({ kind: "nullable", inner: { kind: "class", name: "App\\Models\\Post" } })).toBe("App\\Models\\Post");
  });

  it("unwraps an array's item type (Comment[] -> Comment)", () => {
    expect(classFqnOfType({ kind: "array", itemType: { kind: "class", name: "App\\Models\\Comment" } })).toBe("App\\Models\\Comment");
  });

  it("returns undefined for an array with no item type, or a union/scalar type", () => {
    expect(classFqnOfType({ kind: "array" })).toBeUndefined();
    expect(classFqnOfType({ kind: "union", types: [{ kind: "class", name: "A" }, { kind: "class", name: "B" }] })).toBeUndefined();
    expect(classFqnOfType({ kind: "scalar", name: "string" })).toBeUndefined();
  });
});

describe("createTypeDefinitionHandler", () => {
  it("jumps from a variable assigned via `new Foo()` to Foo's own declaration", () => {
    const text = "<?php\nclass Foo {}\nfunction run() {\n  $x = new Foo();\n  echo $x;\n}\n";
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, text));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const handler = createTypeDefinitionHandler(index, crossFileIndex);

    // line 4 (0-based): "  echo $x;" — cursor on "$x"
    const result = handler({ textDocument: { uri: URI }, position: { line: 4, character: 8 } });
    expect(result).toEqual({ uri: URI, range: { start: { line: 1, character: 6 }, end: { line: 1, character: 9 } } });
  });

  it("jumps from a variable assigned via a self-returning static call to the class itself", () => {
    const text = [
      "<?php",
      "namespace App;",
      "class Post {",
      "  public static function make(): self { return new self(); }",
      "}",
      "function run() {",
      "  $post = Post::make();",
      "  echo $post;",
      "}",
    ].join("\n");
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, text));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const handler = createTypeDefinitionHandler(index, crossFileIndex);

    // line 7 (0-based): "  echo $post;" — cursor on "$post"
    const result = handler({ textDocument: { uri: URI }, position: { line: 7, character: 9 } });
    expect(result?.uri).toBe(URI);
    expect(result?.range).toEqual({ start: { line: 2, character: 6 }, end: { line: 2, character: 10 } });
  });

  it("resolves $this to the enclosing class itself", () => {
    const text = "<?php\nnamespace App;\nclass Post {\n  public function selfCheck() {\n    return $this;\n  }\n}\n";
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, text));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const handler = createTypeDefinitionHandler(index, crossFileIndex);

    // line 4 (0-based): "    return $this;" — cursor on "$this"
    const result = handler({ textDocument: { uri: URI }, position: { line: 4, character: 13 } });
    expect(result?.range).toEqual({ start: { line: 2, character: 6 }, end: { line: 2, character: 10 } });
  });

  it("returns undefined when there's no crossFileIndex", () => {
    const text = "<?php\n$x = 1;\necho $x;\n";
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, text));
    const handler = createTypeDefinitionHandler(index, undefined);
    expect(handler({ textDocument: { uri: URI }, position: { line: 2, character: 6 } })).toBeUndefined();
  });

  it("returns undefined when the cursor isn't on a variable reference", () => {
    const text = "<?php\nclass Foo {}\n";
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, text));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const handler = createTypeDefinitionHandler(index, crossFileIndex);

    // line 1: "class Foo {}" — cursor on "Foo", not a variable
    expect(handler({ textDocument: { uri: URI }, position: { line: 1, character: 7 } })).toBeUndefined();
  });

  it("returns undefined when the variable's type can't be resolved (never assigned)", () => {
    const text = "<?php\nfunction run($x) {\n  echo $x;\n}\n";
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, text));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const handler = createTypeDefinitionHandler(index, crossFileIndex);

    // line 2: "  echo $x;" — $x is only ever a parameter, never assigned
    expect(handler({ textDocument: { uri: URI }, position: { line: 2, character: 8 } })).toBeUndefined();
  });

  it("against the real fixture: jumps from $post in PostController.php's findAndReturn() to App\\Models\\Post in Post.php", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, loadComposerAutoload(FIXTURE_ROOT));
    const handler = createTypeDefinitionHandler(index, crossFileIndex);

    const controllerUri = pathToFileURL(`${FIXTURE_ROOT}/app/Http/Controllers/PostController.php`).href;
    const modelUri = pathToFileURL(`${FIXTURE_ROOT}/app/Models/Post.php`).href;

    // line 16 (0-based): "        $post->publish();" — cursor on "$post"
    const result = handler({ textDocument: { uri: controllerUri }, position: { line: 16, character: 10 } });
    expect(result?.uri).toBe(modelUri);
  });
});
