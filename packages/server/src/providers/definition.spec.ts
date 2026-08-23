import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { CrossFileIndex } from "../indexer/crossFileIndex";
import { loadComposerAutoload } from "../indexer/composerAutoload";
import { indexWorkspace } from "../indexer/workspaceIndexer";
import { createPluginContext } from "../pluginContext";
import { createDefinitionHandler } from "./definition";

// CLAUDE.md rule 4: every new language feature needs a test running against
// at least one fixture in fixtures/.
const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));

const URI = "file:///test.php";
const SOURCE = `<?php
function bar(int $x): int {
    return $x + 1;
}

function foo(): int {
    return bar(5);
}
`;

function buildIndex(): SymbolIndex {
  const index = new SymbolIndex();
  index.indexDocument(parseDocument(URI, SOURCE));
  return index;
}

describe("createDefinitionHandler", () => {
  it("resolves a call-site to the same-file function declaration", () => {
    const handler = createDefinitionHandler(buildIndex());
    // "    return bar(5);" on line 6 (0-based), cursor on "bar"
    const result = handler({ textDocument: { uri: URI }, position: { line: 6, character: 12 } });

    expect(result?.uri).toBe(URI);
    // "bar" declaration name token is on line 1
    expect(result?.range.start.line).toBe(1);
  });

  it("returns undefined when nothing is under the cursor", () => {
    const handler = createDefinitionHandler(buildIndex());
    const result = handler({ textDocument: { uri: URI }, position: { line: 3, character: 0 } });
    expect(result).toBeUndefined();
  });

  it("returns undefined for a reference with no declaration in the same file", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument(URI, "<?php\nnamespace App;\nuse Illuminate\\Database\\Eloquent\\Model;\nclass Post extends Model {}\n"),
    );
    const handler = createDefinitionHandler(index);
    // cursor on "Model" in `extends Model` — not declared in this file
    const result = handler({ textDocument: { uri: URI }, position: { line: 3, character: 21 } });
    expect(result).toBeUndefined();
  });

  it("resolves a cross-file reference through a use import", () => {
    const index = new SymbolIndex();
    const modelUri = "file:///models/post.php";
    const controllerUri = "file:///controllers/post_controller.php";

    index.indexDocument(parseDocument(modelUri, "<?php\nnamespace App\\Models;\nclass Post {}\n"));
    index.indexDocument(
      parseDocument(
        controllerUri,
        "<?php\nnamespace App\\Http\\Controllers;\nuse App\\Models\\Post;\nclass C {\n    public function f() {\n        return new Post();\n    }\n}\n",
      ),
    );

    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const handler = createDefinitionHandler(index, crossFileIndex);
    // line 5 (0-based): "        return new Post();" — cursor on "Post"
    const result = handler({ textDocument: { uri: controllerUri }, position: { line: 5, character: 20 } });

    expect(result?.uri).toBe(modelUri);
  });

  it("resolves a cross-file reference against the real fixture", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, autoload);
    const handler = createDefinitionHandler(index, crossFileIndex);

    const controllerUri = pathToFileURL(`${FIXTURE_ROOT}/app/Http/Controllers/PostController.php`).href;
    // line 10 (0-based): "        return Post::find($id);" — cursor on "Post"
    const result = handler({ textDocument: { uri: controllerUri }, position: { line: 10, character: 16 } });

    const postUri = pathToFileURL(`${FIXTURE_ROOT}/app/Models/Post.php`).href;
    expect(result?.uri).toBe(postUri);
  });

  it("resolves `parent::` to the base class declared in a different file", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, autoload);
    const handler = createDefinitionHandler(index, crossFileIndex);

    const postRepositoryUri = pathToFileURL(`${FIXTURE_ROOT}/app/Support/PostRepository.php`).href;
    // line 10 (0-based): "        parent::__construct();" — cursor on "parent"
    const result = handler({ textDocument: { uri: postRepositoryUri }, position: { line: 10, character: 10 } });

    const baseRepositoryUri = pathToFileURL(`${FIXTURE_ROOT}/app/Support/BaseRepository.php`).href;
    expect(result?.uri).toBe(baseRepositoryUri);
  });

  it("resolves `new static()` back to its own declaring class", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, autoload);
    const handler = createDefinitionHandler(index, crossFileIndex);

    const postRepositoryUri = pathToFileURL(`${FIXTURE_ROOT}/app/Support/PostRepository.php`).href;
    // line 20 (0-based): "        return new static();" — cursor on "static"
    const result = handler({ textDocument: { uri: postRepositoryUri }, position: { line: 20, character: 20 } });

    expect(result?.uri).toBe(postRepositoryUri);
  });

  it("Fase 4: lets a registered plugin override resolution (e.g. a Facade pointing past its own class)", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument(URI, "<?php\nnamespace App;\nuse Illuminate\\Support\\Facades\\Route;\nRoute::get('/', fn () => null);\n"),
    );
    const targetLocation = { uri: "file:///router.php", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } };
    const fakePlugin = { name: "fake", resolveSymbol: () => targetLocation };

    const handler = createDefinitionHandler(index, undefined, [fakePlugin], {
      findClassLocation: () => undefined,
      isSameOrDescendantOf: () => false,
      getSuperclassFqn: () => undefined,
      getPropertyStringArrayValues: () => undefined,
      findCallArgumentReferences: () => [],
      resolveWorkspaceFile: () => undefined,
      getCallDataKeys: () => [],
      getDocumentText: () => undefined,
      relativePathOf: () => undefined,
    });

    // line 3 (0-based): `Route::get('/', fn () => null);` — cursor on "Route"
    const result = handler({ textDocument: { uri: URI }, position: { line: 3, character: 2 } });
    expect(result).toBe(targetLocation);
  });

  it("Fase 4: falls through to core resolution when no plugin resolves the symbol", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, "<?php\nfunction bar() {}\nbar();\n"));
    const passthroughPlugin = { name: "passthrough", resolveSymbol: () => undefined };

    const handler = createDefinitionHandler(index, undefined, [passthroughPlugin], {
      findClassLocation: () => undefined,
      isSameOrDescendantOf: () => false,
      getSuperclassFqn: () => undefined,
      getPropertyStringArrayValues: () => undefined,
      findCallArgumentReferences: () => [],
      resolveWorkspaceFile: () => undefined,
      getCallDataKeys: () => [],
      getDocumentText: () => undefined,
      relativePathOf: () => undefined,
    });

    const result = handler({ textDocument: { uri: URI }, position: { line: 2, character: 0 } });
    expect(result?.uri).toBe(URI);
  });

  it("Fase 5: dispatches a string-literal call argument to a plugin's resolveMagicString, across the real fixture", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, autoload);
    const pluginContext = createPluginContext(index, crossFileIndex);

    const fakePlugin = {
      name: "fake-magic",
      resolveMagicString: (reference: { functionName: string; value: string }, _from: unknown, context: typeof pluginContext) =>
        reference.functionName === "name" ? context.findCallArgumentReferences("name", reference.value)[0] : undefined,
    };
    const handler = createDefinitionHandler(index, crossFileIndex, [fakePlugin], pluginContext);

    const webUri = pathToFileURL(`${FIXTURE_ROOT}/routes/web.php`).href;
    // "    ->name('posts.show');" — cursor inside the string
    const result = handler({ textDocument: { uri: webUri }, position: { line: 10, character: 15 } });

    expect(result?.uri).toBe(webUri);
  });

  it("Fase 5: a magic-string hit with no recognizing plugin resolves to undefined, skipping core fallback entirely", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, "<?php\nroute('posts.show');\n"));
    const passthroughPlugin = { name: "passthrough", resolveMagicString: () => undefined };

    const handler = createDefinitionHandler(index, undefined, [passthroughPlugin], {
      findClassLocation: () => undefined,
      isSameOrDescendantOf: () => false,
      getSuperclassFqn: () => undefined,
      getPropertyStringArrayValues: () => undefined,
      findCallArgumentReferences: () => [],
      resolveWorkspaceFile: () => undefined,
      getCallDataKeys: () => [],
      getDocumentText: () => undefined,
      relativePathOf: () => undefined,
    });

    // line 1 (0-based), cursor inside 'posts.show'
    const result = handler({ textDocument: { uri: URI }, position: { line: 1, character: 10 } });
    expect(result).toBeUndefined();
  });

  it("Fase 6: a plugin's provideDefinition still runs when there's no core hit at all (e.g. a .blade.php file)", () => {
    const index = new SymbolIndex();
    const bladeUri = "file:///welcome.blade.php";
    // never indexed as PHP — no symbols/references exist for this uri at all
    const targetLocation = { uri: "file:///layouts/app.blade.php", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } };
    const fakeBladePlugin = { name: "fake-blade", provideDefinition: () => targetLocation };

    const handler = createDefinitionHandler(index, undefined, [fakeBladePlugin], {
      findClassLocation: () => undefined,
      isSameOrDescendantOf: () => false,
      getSuperclassFqn: () => undefined,
      getPropertyStringArrayValues: () => undefined,
      findCallArgumentReferences: () => [],
      resolveWorkspaceFile: () => undefined,
      getCallDataKeys: () => [],
      getDocumentText: () => undefined,
      relativePathOf: () => undefined,
    });

    const result = handler({ textDocument: { uri: bladeUri }, position: { line: 0, character: 10 } });
    expect(result).toBe(targetLocation);
  });

  it("Fase 6: a fake Blade-like plugin resolves @include('name') against the real fixture, reading its text via PluginContext", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, autoload);
    const pluginContext = createPluginContext(index, crossFileIndex);

    const fakeBladePlugin = {
      name: "fake-blade",
      provideDefinition: (uri: string, _position: unknown, context: typeof pluginContext) => {
        const text = context.getDocumentText(uri) ?? "";
        const match = /@include\('([^']+)'\)/.exec(text);
        if (!match) return undefined;
        const found = context.resolveWorkspaceFile(`resources/views/${match[1].replace(/\./g, "/")}.blade.php`);
        return found ? { uri: found.uri, range: { start: { line: found.line, character: found.character }, end: { line: found.line, character: found.character } } } : undefined;
      },
    };
    const handler = createDefinitionHandler(index, crossFileIndex, [fakeBladePlugin], pluginContext);

    const welcomeUri = pathToFileURL(`${FIXTURE_ROOT}/resources/views/welcome.blade.php`).href;
    // line 8 (0-based): "    @include('partials.footer')" — never PHP-indexed
    // (`.blade.php` is excluded from the startup scan), so hit is undefined
    const result = handler({ textDocument: { uri: welcomeUri }, position: { line: 8, character: 20 } });

    const footerUri = pathToFileURL(`${FIXTURE_ROOT}/resources/views/partials/footer.blade.php`).href;
    expect(result?.uri).toBe(footerUri);
  });

  it("Bug fix: $this->service->method() jumps to the SERVICE's method, not a same-named method on the current class", () => {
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
          // a same-named method on the CONTROLLER itself — this is exactly what the
          // old (buggy) same-file-bare-name fallback incorrectly jumped to
          "  public function destroy() {",
          "    $this->service->destroy();",
          "  }",
          "}",
        ].join("\n"),
      ),
    );

    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const handler = createDefinitionHandler(index, crossFileIndex);

    // "    $this->service->destroy();" on line 6 — cursor on "destroy" (starts at column 20)
    const result = handler({ textDocument: { uri: controllerUri }, position: { line: 6, character: 22 } });

    expect(result?.uri).toBe(serviceUri);
  });

  it("Bug fix: Foo::bar() jumps to bar()'s real declaration — static calls previously had no clickable reference at all", () => {
    const index = new SymbolIndex();
    const targetUri = "file:///Target.php";
    const callerUri = "file:///Caller.php";

    index.indexDocument(parseDocument(targetUri, "<?php\nnamespace App;\nclass Target {\n  public static function bar() {}\n}\n"));
    index.indexDocument(
      parseDocument(
        callerUri,
        ["<?php", "namespace App;", "class Caller {", "  public function f() {", "    Target::bar();", "  }", "}"].join("\n"),
      ),
    );

    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const handler = createDefinitionHandler(index, crossFileIndex);

    // "    Target::bar();" on line 4 — cursor on "bar"
    const result = handler({ textDocument: { uri: callerUri }, position: { line: 4, character: 14 } });

    expect(result?.uri).toBe(targetUri);
  });

  it("Bug fix: a Facade-like static call redirects through a plugin's redirectStaticReceiverFqn to the real target class's method", () => {
    const index = new SymbolIndex();
    const facadeUri = "file:///Inertia.php";
    const responseFactoryUri = "file:///ResponseFactory.php";
    const controllerUri = "file:///Controller.php";

    index.indexDocument(parseDocument(facadeUri, "<?php\nnamespace Inertia;\nclass Inertia {\n}\n"));
    index.indexDocument(parseDocument(responseFactoryUri, "<?php\nnamespace Inertia;\nclass ResponseFactory {\n  public function render() {}\n}\n"));
    index.indexDocument(
      parseDocument(
        controllerUri,
        ["<?php", "namespace App;", "use Inertia\\Inertia;", "class Controller {", "  public function create() {", "    Inertia::render();", "  }", "}"].join("\n"),
      ),
    );

    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const pluginContext = createPluginContext(index, crossFileIndex);
    const facadeRedirectPlugin = {
      name: "fake-facade",
      redirectStaticReceiverFqn: (fqn: string) => (fqn === "Inertia\\Inertia" ? "Inertia\\ResponseFactory" : undefined),
    };
    const handler = createDefinitionHandler(index, crossFileIndex, [facadeRedirectPlugin], pluginContext);

    // "    Inertia::render();" on line 5 — cursor on "render"
    const result = handler({ textDocument: { uri: controllerUri }, position: { line: 5, character: 16 } });

    expect(result?.uri).toBe(responseFactoryUri);
  });
});
