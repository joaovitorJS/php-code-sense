import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { CrossFileIndex } from "../indexer/crossFileIndex";
import { loadComposerAutoload } from "../indexer/composerAutoload";
import { indexWorkspace } from "../indexer/workspaceIndexer";
import { abstractMethodDiagnostics, CLASS_NOT_FOUND_CODE, computeDiagnostics, MISSING_ABSTRACT_METHODS_CODE, referenceDiagnostics, syntaxDiagnostics } from "./diagnostics";

// CLAUDE.md rule 4: every new language feature needs a test running against
// at least one fixture in fixtures/.
const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));

const URI = "file:///test.php";

function buildIndex(source: string): { index: SymbolIndex; crossFileIndex: CrossFileIndex } {
  const index = new SymbolIndex();
  index.indexDocument(parseDocument(URI, source));
  return { index, crossFileIndex: new CrossFileIndex("/workspace", index, {}) };
}

describe("syntaxDiagnostics", () => {
  it("maps a php-parser recovered error to an LSP diagnostic", () => {
    const { index } = buildIndex("<?php\nclass Foo {\n  public function bar( {\n}\n");
    const diagnostics = syntaxDiagnostics(index.getFileIndex(URI)!);

    expect(diagnostics.length).toBeGreaterThan(0);
    expect(diagnostics[0]?.severity).toBe(1); // DiagnosticSeverity.Error
    expect(diagnostics[0]?.range.start.line).toBe(2);
  });

  it("returns nothing for syntactically valid PHP", () => {
    const { index } = buildIndex("<?php\nfunction foo(): void {}\n");
    expect(syntaxDiagnostics(index.getFileIndex(URI)!)).toEqual([]);
  });
});

describe("referenceDiagnostics", () => {
  it("flags a reference to a class that doesn't exist anywhere", () => {
    const { index, crossFileIndex } = buildIndex("<?php\nnew DoesNotExist();\n");
    const diagnostics = referenceDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!);

    expect(diagnostics.some((d) => d.message.includes("DoesNotExist"))).toBe(true);
  });

  it("Fase 13: a class-not-found diagnostic carries code+data for the Auto-import quick fix", () => {
    const { index, crossFileIndex } = buildIndex("<?php\nnew DoesNotExist();\n");
    const [diagnostic] = referenceDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!);

    expect(diagnostic?.code).toBe(CLASS_NOT_FOUND_CODE);
    expect(diagnostic?.data).toEqual({ shortName: "DoesNotExist" });
  });

  it("doesn't flag a class that IS declared, same-file or cross-file", () => {
    const { index, crossFileIndex } = buildIndex("<?php\nclass Real {}\nnew Real();\n");
    expect(referenceDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!)).toEqual([]);
  });

  it("doesn't flag scalar/pseudo-type hints (int, string, self, static, ...)", () => {
    const { index, crossFileIndex } = buildIndex(
      "<?php\nclass C {\n  public function f(int $a, ?string $b): self {\n    return $this;\n  }\n  public static function g(): static { return new static(); }\n}\n",
    );
    expect(referenceDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!)).toEqual([]);
  });

  it("doesn't flag a bare identifier that happens to name a real function (constant-lookup position, e.g. an unquoted callback)", () => {
    const { index, crossFileIndex } = buildIndex("<?php\nfunction walk() {}\nfunction bar() {}\nwalk($x, bar);\n");
    expect(referenceDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!)).toEqual([]);
  });

  it("Bug fix: doesn't flag a reference a plugin recognizes (e.g. a Laravel Facade), even when unindexed", () => {
    const { index, crossFileIndex } = buildIndex("<?php\nuse Illuminate\\Support\\Facades\\Auth;\nAuth::id();\n");
    const fakeFacadePlugin = { name: "fake-facade", recognizesReference: (reference: string) => reference === "Auth" };

    expect(referenceDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!, [fakeFacadePlugin], {} as never)).toEqual([]);
  });

  it("Bug fix: still flags a genuinely unknown class even with plugins registered, when none of them recognize it", () => {
    const { index, crossFileIndex } = buildIndex("<?php\nnew TotallyUnknown();\n");
    const passthroughPlugin = { name: "passthrough", recognizesReference: () => false };

    const diagnostics = referenceDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!, [passthroughPlugin], {} as never);
    expect(diagnostics.some((d) => d.message.includes("TotallyUnknown"))).toBe(true);
  });

  it("Bug fix: doesn't flag a third-party vendor class outside the project's own PSR-4 namespace (e.g. an Illuminate exception)", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument(URI, "<?php\nuse Illuminate\\Auth\\Access\\AuthorizationException;\nthrow new AuthorizationException('nope');\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, { "App\\": ["app/"] });

    expect(referenceDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!)).toEqual([]);
  });

  it("Bug fix: still flags a missing class under the project's OWN PSR-4 namespace", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, "<?php\nnamespace App\\Services;\nnew \\App\\Models\\Typo();\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, { "App\\": ["app/"] });

    const diagnostics = referenceDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!);
    expect(diagnostics.some((d) => d.message.includes("Typo"))).toBe(true);
  });

  it("against the real fixture: a reference to an unindexed Illuminate class doesn't misfire, given the fixture's own App\\ autoload prefix", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, autoload);

    const uri = "file:///scratch-vendor-class.php";
    index.indexDocument(
      parseDocument(
        uri,
        "<?php\nnamespace App\\Http\\Controllers;\nuse Illuminate\\Auth\\Access\\AuthorizationException;\nfunction f() {\n  throw new AuthorizationException('nope');\n}\n",
      ),
    );

    expect(referenceDiagnostics(index, crossFileIndex, index.getFileIndex(uri)!)).toEqual([]);
  });

  it("flags a bare function call that doesn't resolve to any declared function", () => {
    const { index, crossFileIndex } = buildIndex("<?php\nnotAFunction();\n");
    const diagnostics = referenceDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!);
    expect(diagnostics.some((d) => d.message.includes("notAFunction"))).toBe(true);
  });

  it("doesn't flag a function that IS declared in the same file", () => {
    const { index, crossFileIndex } = buildIndex("<?php\nfunction bar() {}\nbar();\n");
    expect(referenceDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!)).toEqual([]);
  });

  it("Bug fix: doesn't flag a call a plugin recognizes (e.g. a Laravel global helper), even when unindexed", () => {
    const { index, crossFileIndex } = buildIndex("<?php\nredirect()->route('home');\n");
    const fakeHelperPlugin = { name: "fake-helper", recognizesReference: (reference: string) => reference === "redirect" };

    expect(referenceDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!, [fakeHelperPlugin], {} as never)).toEqual([]);
  });

  it("Bug fix: still flags a genuinely unknown function even with plugins registered, when none of them recognize it", () => {
    const { index, crossFileIndex } = buildIndex("<?php\ntotallyMadeUp();\n");
    const passthroughPlugin = { name: "passthrough", recognizesReference: () => false };

    const diagnostics = referenceDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!, [passthroughPlugin], {} as never);
    expect(diagnostics.some((d) => d.message.includes("totallyMadeUp"))).toBe(true);
  });

  it("flags $x->method() when $x's type is known and the method doesn't exist", () => {
    const { index, crossFileIndex } = buildIndex(
      "<?php\nclass Post {}\n$post = new Post();\n$post->missing();\n",
    );
    const diagnostics = referenceDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!);
    expect(diagnostics.some((d) => d.message.includes("missing") && d.message.includes("Post"))).toBe(true);
  });

  it("doesn't flag $x->method() when the method IS declared (own or inherited)", () => {
    const { index, crossFileIndex } = buildIndex(
      "<?php\nclass Base { public function save() {} }\nclass Post extends Base {}\n$post = new Post();\n$post->save();\n",
    );
    expect(referenceDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!)).toEqual([]);
  });

  it("doesn't flag a method-call when the receiver's class has __call/__get/__set", () => {
    const { index, crossFileIndex } = buildIndex(
      "<?php\nclass Model { public function __call($n, $a) {} }\nclass Post extends Model {}\n$post = new Post();\n$post->anything();\n",
    );
    expect(referenceDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!)).toEqual([]);
  });

  it("doesn't flag a method-call when a plugin's virtual member covers it", () => {
    const { index, crossFileIndex } = buildIndex("<?php\nclass Post {}\n$post = new Post();\n$post->magic();\n");
    const fakePlugin = { name: "fake", provideVirtualMembers: () => [{ name: "magic", kind: "method" as const }] };
    const pluginContext = {
      findClassLocation: () => undefined,
      isSameOrDescendantOf: () => false,
      getSuperclassFqn: () => undefined,
      getPropertyStringArrayValues: () => undefined,
      findCallArgumentReferences: () => [],
      resolveWorkspaceFile: () => undefined,
      getCallDataKeys: () => [],
      getDocumentText: () => undefined,
      relativePathOf: () => undefined,
    };

    expect(referenceDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!, [fakePlugin], pluginContext)).toEqual([]);
  });

  it("flags $this->method() too, resolved directly to the enclosing class", () => {
    const { index, crossFileIndex } = buildIndex("<?php\nclass Post {\n  public function f() {\n    $this->missing();\n  }\n}\n");
    const diagnostics = referenceDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!);
    expect(diagnostics.some((d) => d.message.includes("missing") && d.message.includes("Post"))).toBe(true);
  });

  it("doesn't flag $this->method() when the method IS declared", () => {
    const { index, crossFileIndex } = buildIndex("<?php\nclass Post {\n  public function save() {}\n  public function f() {\n    $this->save();\n  }\n}\n");
    expect(referenceDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!)).toEqual([]);
  });

  it("skips a method-call whose receiver's type can't be inferred (a chained call)", () => {
    const { index, crossFileIndex } = buildIndex(
      "<?php\nclass Post {\n  public function f() { return $this; }\n}\nfunction g() {\n  $x = new Post();\n  $x->f()->alsoMissing();\n}\n",
    );
    expect(referenceDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!)).toEqual([]);
  });

  it("returns nothing without a crossFileIndex (e.g. single-file mode with no workspace root)", () => {
    const { index } = buildIndex("<?php\nnew DoesNotExist();\n");
    expect(referenceDiagnostics(index, undefined, index.getFileIndex(URI)!)).toEqual([]);
  });

  it("resolves cross-file: doesn't flag a class only declared in another file", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument("file:///a.php", "<?php\nnamespace App;\nclass Real {}\n"));
    index.indexDocument(parseDocument(URI, "<?php\nnamespace App;\nnew Real();\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    expect(referenceDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!)).toEqual([]);
  });

  it("against the real fixture: PostRepository's own valid code produces no reference diagnostics", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, autoload);

    const uri = pathToFileURL(`${FIXTURE_ROOT}/app/Support/PostRepository.php`).href;
    expect(referenceDiagnostics(index, crossFileIndex, index.getFileIndex(uri)!)).toEqual([]);
  });

  it("against the real fixture: flags a call to a repository method that doesn't exist", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, autoload);

    const uri = "file:///scratch.php";
    index.indexDocument(
      parseDocument(
        uri,
        "<?php\nnamespace App\\Http\\Controllers;\nuse App\\Support\\PostRepository;\n$repo = new PostRepository();\n$repo->all();\n$repo->totallyMissing();\n",
      ),
    );

    const diagnostics = referenceDiagnostics(index, crossFileIndex, index.getFileIndex(uri)!);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain("totallyMissing");
  });

  it("Bug fix: doesn't flag a real Eloquent Model method (e.g. save()) just because Illuminate's Model itself isn't indexed", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, autoload);

    const uri = "file:///scratch-model-method.php";
    index.indexDocument(
      parseDocument(
        uri,
        "<?php\nnamespace App\\Http\\Controllers;\nuse App\\Models\\Post;\nfunction f() {\n  $post = new Post();\n  $post->save();\n}\n",
      ),
    );

    expect(referenceDiagnostics(index, crossFileIndex, index.getFileIndex(uri)!)).toEqual([]);
  });
});

describe("abstractMethodDiagnostics (Fase 13)", () => {
  it("flags a concrete class that doesn't implement an interface method", () => {
    const { index, crossFileIndex } = buildIndex(
      "<?php\ninterface Shape {\n  public function area(): float;\n}\nclass Circle implements Shape {\n}\n",
    );
    const diagnostics = abstractMethodDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!);

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.code).toBe(MISSING_ABSTRACT_METHODS_CODE);
    expect(diagnostics[0]?.data).toEqual({ classFqn: "Circle", methodNames: ["area"] });
    expect(diagnostics[0]?.message).toContain("area");
  });

  it("flags a concrete class that doesn't override an abstract class's abstract method", () => {
    const { index, crossFileIndex } = buildIndex(
      "<?php\nabstract class Base {\n  abstract public function run(): void;\n}\nclass Impl extends Base {\n}\n",
    );
    const diagnostics = abstractMethodDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!);
    expect(diagnostics[0]?.data).toEqual({ classFqn: "Impl", methodNames: ["run"] });
  });

  it("doesn't flag a class that implements every abstract/interface method", () => {
    const { index, crossFileIndex } = buildIndex(
      "<?php\ninterface Shape {\n  public function area(): float;\n}\nclass Circle implements Shape {\n  public function area(): float { return 1.0; }\n}\n",
    );
    expect(abstractMethodDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!)).toEqual([]);
  });

  it("doesn't flag an abstract class itself, even with unimplemented abstract methods", () => {
    const { index, crossFileIndex } = buildIndex("<?php\ninterface Shape {\n  public function area(): float;\n}\nabstract class BaseShape implements Shape {\n}\n");
    expect(abstractMethodDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!)).toEqual([]);
  });

  it("doesn't flag a method satisfied via a used trait", () => {
    const { index, crossFileIndex } = buildIndex(
      "<?php\ninterface Shape {\n  public function area(): float;\n}\ntrait HasArea {\n  public function area(): float { return 1.0; }\n}\nclass Circle implements Shape {\n  use HasArea;\n}\n",
    );
    expect(abstractMethodDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!)).toEqual([]);
  });

  it("against the real fixture: PostRepository already implements BaseRepository::all(), no diagnostic", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, loadComposerAutoload(FIXTURE_ROOT));
    const uri = pathToFileURL(`${FIXTURE_ROOT}/app/Support/PostRepository.php`).href;

    expect(abstractMethodDiagnostics(index, crossFileIndex, index.getFileIndex(uri)!)).toEqual([]);
  });
});

describe("computeDiagnostics", () => {
  it("combines syntax and reference diagnostics", () => {
    const { index, crossFileIndex } = buildIndex("<?php\nnew DoesNotExist(\n");
    const diagnostics = computeDiagnostics(index, crossFileIndex, index.getFileIndex(URI)!);

    expect(diagnostics.some((d) => d.source === "php-code-sense" && d.severity === 1)).toBe(true);
  });
});
