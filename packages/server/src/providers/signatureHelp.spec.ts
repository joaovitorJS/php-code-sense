import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { CrossFileIndex } from "../indexer/crossFileIndex";
import { loadComposerAutoload } from "../indexer/composerAutoload";
import { indexWorkspace } from "../indexer/workspaceIndexer";
import { createSignatureHelpHandler } from "./signatureHelp";

const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));
const URI = "file:///test.php";

function buildIndex(source: string): { index: SymbolIndex; crossFileIndex: CrossFileIndex } {
  const index = new SymbolIndex();
  index.indexDocument(parseDocument(URI, source));
  return { index, crossFileIndex: new CrossFileIndex("/workspace", index, {}) };
}

describe("createSignatureHelpHandler", () => {
  it("resolves a plain function call, formatting each parameter's type", () => {
    const { index, crossFileIndex } = buildIndex("<?php\nfunction greet(string $name) {}\ngreet();\n");
    const help = createSignatureHelpHandler(index, crossFileIndex)({ textDocument: { uri: URI }, position: { line: 2, character: 6 } });

    expect(help?.signatures[0]?.label).toBe("function greet(string $name)");
    expect(help?.signatures[0]?.parameters?.[0]?.label).toBe("string $name");
    expect(help?.activeParameter).toBe(0);
  });

  it("computes activeParameter from the cursor's position among the arguments", () => {
    const { index, crossFileIndex } = buildIndex("<?php\nfunction f(int $a, int $b) {}\nf(1, 2);\n");
    // "f(1, 2);" — cursor on the "2", the second argument
    const help = createSignatureHelpHandler(index, crossFileIndex)({ textDocument: { uri: URI }, position: { line: 2, character: 5 } });

    expect(help?.activeParameter).toBe(1);
  });

  it("resolves a method call via a typed variable", () => {
    const { index, crossFileIndex } = buildIndex(
      "<?php\nclass C {\n  public function method(int $x) {}\n}\n$obj = new C();\n$obj->method();\n",
    );
    const help = createSignatureHelpHandler(index, crossFileIndex)({ textDocument: { uri: URI }, position: { line: 5, character: 13 } });

    expect(help?.signatures[0]?.label).toContain("function method(int $x)");
  });

  it("resolves a method call via $this", () => {
    const { index, crossFileIndex } = buildIndex(
      "<?php\nclass C {\n  public function method(int $x) {}\n  public function f() {\n    $this->method();\n  }\n}\n",
    );
    const help = createSignatureHelpHandler(index, crossFileIndex)({ textDocument: { uri: URI }, position: { line: 4, character: 18 } });

    expect(help?.signatures[0]?.label).toContain("method");
  });

  it("resolves a static call", () => {
    const { index, crossFileIndex } = buildIndex("<?php\nclass Post {\n  public static function find(int $id) {}\n}\nPost::find();\n");
    const help = createSignatureHelpHandler(index, crossFileIndex)({ textDocument: { uri: URI }, position: { line: 4, character: 11 } });

    expect(help?.signatures[0]?.label).toContain("find");
  });

  it("Bug fix: a Facade-like static call's parameters redirect through a plugin's redirectStaticReceiverFqn to the real target's method", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument("file:///inertia.php", "<?php\nnamespace Inertia;\nclass Inertia {\n}\n"));
    index.indexDocument(
      parseDocument(
        "file:///responseFactory.php",
        "<?php\nnamespace Inertia;\nclass ResponseFactory {\n  public function render(string $component) {}\n}\n",
      ),
    );
    index.indexDocument(
      parseDocument(URI, ["<?php", "namespace App;", "use Inertia\\Inertia;", "Inertia::render();"].join("\n")),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const facadeRedirectPlugin = {
      name: "fake-facade",
      redirectStaticReceiverFqn: (fqn: string) => (fqn === "Inertia\\Inertia" ? "Inertia\\ResponseFactory" : undefined),
    };

    // "Inertia::render();" on line 3 — cursor inside the parens
    const help = createSignatureHelpHandler(index, crossFileIndex, [facadeRedirectPlugin], {
      findClassLocation: () => undefined,
      isSameOrDescendantOf: () => false,
      getSuperclassFqn: () => undefined,
      getPropertyStringArrayValues: () => undefined,
      findCallArgumentReferences: () => [],
      resolveWorkspaceFile: () => undefined,
      getCallDataKeys: () => [],
      getDocumentText: () => undefined,
      relativePathOf: () => undefined,
    })({ textDocument: { uri: URI }, position: { line: 3, character: 17 } });

    expect(help?.signatures[0]?.parameters?.[0]?.label).toBe("string $component");
  });

  it("resolves a `new` expression to its constructor's parameters", () => {
    const { index, crossFileIndex } = buildIndex("<?php\nclass Post {\n  public function __construct(string $title) {}\n}\nnew Post();\n");
    const help = createSignatureHelpHandler(index, crossFileIndex)({ textDocument: { uri: URI }, position: { line: 4, character: 9 } });

    expect(help?.signatures[0]?.parameters?.[0]?.label).toBe("string $title");
  });

  it("returns undefined for a class with no declared constructor", () => {
    const { index, crossFileIndex } = buildIndex("<?php\nclass Post {}\nnew Post();\n");
    const help = createSignatureHelpHandler(index, crossFileIndex)({ textDocument: { uri: URI }, position: { line: 2, character: 9 } });

    expect(help).toBeUndefined();
  });

  it("returns undefined for an unknown function", () => {
    const { index, crossFileIndex } = buildIndex("<?php\nnoSuchFunction();\n");
    const help = createSignatureHelpHandler(index, crossFileIndex)({ textDocument: { uri: URI }, position: { line: 1, character: 15 } });

    expect(help).toBeUndefined();
  });

  it("returns undefined without a crossFileIndex", () => {
    const { index } = buildIndex("<?php\nfunction greet(string $name) {}\ngreet();\n");
    const help = createSignatureHelpHandler(index)({ textDocument: { uri: URI }, position: { line: 2, character: 6 } });

    expect(help).toBeUndefined();
  });

  it("picks the innermost call when calls are nested", () => {
    const { index, crossFileIndex } = buildIndex("<?php\nfunction bar(int $x) {}\nfunction foo(int $x) {}\nfoo(bar());\n");
    // "foo(bar());" — cursor inside bar()'s own (empty) argument list
    const help = createSignatureHelpHandler(index, crossFileIndex)({ textDocument: { uri: URI }, position: { line: 3, character: 8 } });

    expect(help?.signatures[0]?.label).toBe("function bar(int $x)");
  });

  it("against fixtures/minimal-laravel-app: resolves App\\Models\\Post::publish() from its call site", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, autoload);
    const uri = pathToFileURL(`${FIXTURE_ROOT}/app/Http/Controllers/PostController.php`).href;

    // line 16 (0-based): "        $post->publish();" — cursor inside the (empty) parens
    const help = createSignatureHelpHandler(index, crossFileIndex)({ textDocument: { uri }, position: { line: 16, character: 23 } });
    expect(help?.signatures[0]?.label).toContain("publish");
  });
});
