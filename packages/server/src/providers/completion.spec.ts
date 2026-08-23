import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { indexWorkspace } from "../indexer/workspaceIndexer";
import { CrossFileIndex } from "../indexer/crossFileIndex";
import { loadComposerAutoload } from "../indexer/composerAutoload";
import { inferVariableTypeAtPosition } from "../types/propagation";
import { createCompletionHandler } from "./completion";

// CLAUDE.md rule 4: every new language feature needs a test running against
// at least one fixture in fixtures/.
const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));

const URI = "file:///test.php";

function buildIndex(): SymbolIndex {
  const index = new SymbolIndex();
  index.indexDocument(
    parseDocument(URI, "<?php\nnamespace App\\Models;\nclass Post {}\nclass Comment {}\n"),
  );
  index.indexDocument(
    parseDocument(
      "file:///b.php",
      "<?php\nnamespace App;\ninterface Shape {}\ninterface Nameable {}\n",
    ),
  );
  index.indexDocument(parseDocument("file:///c.php", "<?php\nnamespace App;\ntrait Loggable {}\ntrait Sortable {}\n"));
  index.indexDocument(parseDocument("file:///d.php", "<?php\nnamespace App;\nenum Status {}\n"));
  index.indexDocument(
    parseDocument("file:///e.php", "<?php\nnamespace App\\Support;\nfunction helper(): int {}\nconst MAX_ITEMS = 10;\n"),
  );
  return index;
}

function lineTextOf(source: string) {
  const lines = source.split("\n");
  return (uri: string, line: number) => (uri === URI ? lines[line] : undefined);
}

describe("createCompletionHandler", () => {
  it("suggests classes after `new`", () => {
    const source = "<?php\n$p = new Po";
    const handler = createCompletionHandler(buildIndex(), lineTextOf(source));
    const items = handler({ textDocument: { uri: URI }, position: { line: 1, character: 11 } });

    expect(items.map((i) => i.label)).toEqual(["Post"]);
    expect(items[0].detail).toBe("App\\Models\\Post");
  });

  it("suggests classes after `extends` (not interfaces)", () => {
    const source = "<?php\nclass Foo extends ";
    const handler = createCompletionHandler(buildIndex(), lineTextOf(source));
    const items = handler({ textDocument: { uri: URI }, position: { line: 1, character: source.split("\n")[1].length } });

    expect(items.map((i) => i.label).sort()).toEqual(["Comment", "Post"]);
  });

  it("suggests interfaces after `extends` when the line declares an interface", () => {
    const source = "<?php\ninterface Foo extends ";
    const handler = createCompletionHandler(buildIndex(), lineTextOf(source));
    const items = handler({ textDocument: { uri: URI }, position: { line: 1, character: source.split("\n")[1].length } });

    expect(items.map((i) => i.label).sort()).toEqual(["Nameable", "Shape"]);
  });

  it("suggests interfaces after `implements`", () => {
    const source = "<?php\nclass Foo implements Sh";
    const handler = createCompletionHandler(buildIndex(), lineTextOf(source));
    const items = handler({ textDocument: { uri: URI }, position: { line: 1, character: source.split("\n")[1].length } });

    expect(items.map((i) => i.label)).toEqual(["Shape"]);
  });

  it("suggests traits after an indented (in-class) `use`", () => {
    const source = "<?php\nclass Foo {\n    use Log";
    const handler = createCompletionHandler(buildIndex(), lineTextOf(source));
    const items = handler({ textDocument: { uri: URI }, position: { line: 2, character: source.split("\n")[2].length } });

    expect(items.map((i) => i.label)).toEqual(["Loggable"]);
  });

  it("suggests any classlike (by FQN) after a column-0 import `use`", () => {
    const source = "<?php\nuse App\\Models\\P";
    const handler = createCompletionHandler(buildIndex(), lineTextOf(source));
    const items = handler({ textDocument: { uri: URI }, position: { line: 1, character: source.split("\n")[1].length } });

    expect(items.map((i) => i.label)).toEqual(["Post"]);
    expect(items[0].insertText).toBe("App\\Models\\Post");
  });

  it("suggests global functions and constants elsewhere (bare context)", () => {
    const source = "<?php\n$x = MAX";
    const handler = createCompletionHandler(buildIndex(), lineTextOf(source));
    const items = handler({ textDocument: { uri: URI }, position: { line: 1, character: source.split("\n")[1].length } });

    expect(items.map((i) => i.label)).toEqual(["MAX_ITEMS"]);
  });

  it("suggests against the real fixture", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    // "Post" alone also prefix-matches PostController/PostRepository/PostStatus in
    // this fixture — assert the exact model is offered, not that it's the only hit.
    const source = "<?php\n$p = new Pos";
    const handler = createCompletionHandler(index, lineTextOf(source));
    const items = handler({ textDocument: { uri: URI }, position: { line: 1, character: source.split("\n")[1].length } });

    const post = items.find((i) => i.label === "Post");
    expect(post?.detail).toBe("App\\Models\\Post");
  });

  it("suggests static methods, constants, and static properties after `Foo::`", () => {
    const index = new SymbolIndex();
    const source = [
      "<?php",
      "class User {",
      "    public const ROLE_ADMIN = 'admin';",
      "    protected static int $count = 0;",
      "    protected string $name;",
      "    public static function find(int $id): self {}",
      "    public function save(): void {}",
      "}",
      "User::",
    ].join("\n");
    index.indexDocument(parseDocument(URI, source));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const lines = source.split("\n");
    const handler = createCompletionHandler(index, () => lines[8], crossFileIndex);
    const items = handler({ textDocument: { uri: URI }, position: { line: 8, character: lines[8].length } });

    expect(items.map((i) => i.label).sort()).toEqual(["ROLE_ADMIN", "count", "find"]);
  });

  it("Bug fix: a Facade-like class's `Foo::` completion redirects through a plugin's redirectStaticReceiverFqn to the real target's static members", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument("file:///inertia.php", "<?php\nnamespace Inertia;\nclass Inertia {\n}\n"));
    index.indexDocument(
      parseDocument(
        "file:///responseFactory.php",
        "<?php\nnamespace Inertia;\nclass ResponseFactory {\n  public static function render(): void {}\n}\n",
      ),
    );
    const source = ["<?php", "namespace App;", "use Inertia\\Inertia;", "Inertia::"].join("\n");
    index.indexDocument(parseDocument(URI, source));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const facadeRedirectPlugin = {
      name: "fake-facade",
      redirectStaticReceiverFqn: (fqn: string) => (fqn === "Inertia\\Inertia" ? "Inertia\\ResponseFactory" : undefined),
    };

    const lines = source.split("\n");
    const handler = createCompletionHandler(index, () => lines[3], crossFileIndex, [facadeRedirectPlugin], {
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
    const items = handler({ textDocument: { uri: URI }, position: { line: 3, character: lines[3].length } });

    expect(items.map((i) => i.label)).toEqual(["render"]);
  });

  it("suggests static members via `self::` from inside the declaring class itself", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument(
        "file:///user.php",
        "<?php\nclass User {\n    const ROLE_ADMIN = 'admin';\n\n    public static function make() {\n        return self::\n    }\n}\n",
      ),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const lineText = "        return self::";
    const handler = createCompletionHandler(
      index,
      (uri) => (uri === "file:///user.php" ? lineText : undefined),
      crossFileIndex,
    );

    // line 5 (0-based): "        return self::" — cursor right after "::"
    // "make" is itself a static method of User, so `self::` legitimately offers it too.
    const items = handler({ textDocument: { uri: "file:///user.php" }, position: { line: 5, character: lineText.length } });
    expect(items.map((i) => i.label).sort()).toEqual(["ROLE_ADMIN", "make"]);
  });

  it("marks enum cases as EnumMember, not a generic constant", () => {
    const index = new SymbolIndex();
    const source = "<?php\nenum Status {\n    case Active;\n    case Inactive;\n}\n";
    index.indexDocument(parseDocument(URI, source));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const handler = createCompletionHandler(index, () => "Status::", crossFileIndex);
    const items = handler({ textDocument: { uri: URI }, position: { line: 0, character: "Status::".length } });

    expect(items.map((i) => i.label).sort()).toEqual(["Active", "Inactive"]);
    expect(items[0].kind).toBe(20); // CompletionItemKind.EnumMember
  });

  it("suggests static members against the real fixture (an enum's cases)", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, autoload);

    // Post.php shares the "App\Models" namespace with PostStatus, so the bare
    // reference resolves via the same-namespace fallback without needing a `use`.
    const postUri = pathToFileURL(`${FIXTURE_ROOT}/app/Models/Post.php`).href;
    const handler = createCompletionHandler(index, () => "PostStatus::", crossFileIndex);
    const items = handler({ textDocument: { uri: postUri }, position: { line: 0, character: "PostStatus::".length } });

    expect(items.map((i) => i.label).sort()).toEqual(["Draft", "Published"]);
  });

  it("suggests own and inherited instance methods/properties after `$var->`, excluding static members", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument(
        "file:///base.php",
        "<?php\nnamespace App;\nclass Base {\n    public function baseMethod(): void {}\n}\n",
      ),
    );
    index.indexDocument(
      parseDocument(
        "file:///user.php",
        [
          "<?php",
          "namespace App;",
          "class User extends Base {",
          "    public string $name;",
          "    public static function make(): self {}",
          "    public function greet(): string { return ''; }",
          "}",
        ].join("\n"),
      ),
    );
    const outerFile = index.indexDocument(
      parseDocument("file:///caller.php", "<?php\nnamespace App;\n$user = new User();\n$user->\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const handler = createCompletionHandler(index, () => "$user->", crossFileIndex);
    const items = handler({
      textDocument: { uri: outerFile.uri },
      position: { line: 3, character: "$user->".length },
    });

    expect(items.map((i) => i.label).sort()).toEqual(["baseMethod", "greet", "name"]);
  });

  it("respects visibility: protected is visible from a subclass, private is not", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument(
        "file:///base.php",
        "<?php\nnamespace App;\nclass Base {\n    protected function guarded(): void {}\n    private function secret(): void {}\n    public function open(): void {}\n}\n",
      ),
    );
    const childFile = index.indexDocument(
      parseDocument(
        "file:///child.php",
        [
          "<?php",
          "namespace App;",
          "class Child extends Base {",
          "    public function useIt() {",
          "        $x = new Child();",
          "        $x->",
          "    }",
          "}",
        ].join("\n"),
      ),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const handler = createCompletionHandler(index, () => "        $x->", crossFileIndex);
    const items = handler({
      textDocument: { uri: childFile.uri },
      position: { line: 5, character: "        $x->".length },
    });

    expect(items.map((i) => i.label).sort()).toEqual(["guarded", "open", "useIt"]);
  });

  it("hides protected/private members from unrelated code (no enclosing class)", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument(
        "file:///base.php",
        "<?php\nnamespace App;\nclass Base {\n    protected function guarded(): void {}\n    private function secret(): void {}\n    public function open(): void {}\n}\n",
      ),
    );
    const outerFile = index.indexDocument(
      parseDocument("file:///caller.php", "<?php\nnamespace App;\n$x = new Base();\n$x->\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const handler = createCompletionHandler(index, () => "$x->", crossFileIndex);
    const items = handler({ textDocument: { uri: outerFile.uri }, position: { line: 3, character: "$x->".length } });

    expect(items.map((i) => i.label)).toEqual(["open"]);
  });

  it("suggests trait methods merged into the class", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument("file:///loggable.php", "<?php\nnamespace App;\ntrait Loggable {\n    public function log(): void {}\n}\n"),
    );
    index.indexDocument(
      parseDocument("file:///post.php", "<?php\nnamespace App;\nclass Post {\n    use Loggable;\n}\n"),
    );
    const outerFile = index.indexDocument(
      parseDocument("file:///caller.php", "<?php\nnamespace App;\n$post = new Post();\n$post->\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const handler = createCompletionHandler(index, () => "$post->", crossFileIndex);
    const items = handler({ textDocument: { uri: outerFile.uri }, position: { line: 3, character: "$post->".length } });

    expect(items.map((i) => i.label)).toEqual(["log"]);
  });

  it("suggests instance members against the real fixture, via propagation through Post::find()", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, autoload);

    const controllerUri = pathToFileURL(`${FIXTURE_ROOT}/app/Http/Controllers/PostController.php`).href;

    // findAndReturn(): `$post = Post::find($id);` on line 16 (1-based) / line 17
    // is `return $post;` — line 16 (0-based). Confirm propagation itself really
    // did resolve $post before checking what completion does with that result.
    const controllerFile = index.getFileIndex(controllerUri)!;
    const receiverType = inferVariableTypeAtPosition(index, crossFileIndex, controllerFile, "post", { line: 16, character: 0 });
    expect(receiverType).toEqual({ kind: "class", name: "App\\Models\\Post" });

    const handler = createCompletionHandler(index, () => "        $post->", crossFileIndex);
    const items = handler({
      textDocument: { uri: controllerUri },
      position: { line: 16, character: "        $post->".length },
    });

    // Post's only own member is `protected $fillable` — correctly propagated
    // as $post's type (a real `Post::find()`/`static` chain), but hidden here
    // since PostController isn't Post nor a subclass: 3.11's "respeitar
    // visibilidade" holding even for a real cross-file, docblock-driven type.
    expect(items.map((i) => i.label)).not.toContain("fillable");
  });

  it("Fase 4: merges a plugin's virtual instance members into `$var->` completion", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument("file:///post.php", "<?php\nnamespace App\\Models;\nclass Post {\n    public function save(): void {}\n}\n"));
    const outerFile = index.indexDocument(
      parseDocument("file:///caller.php", "<?php\nnamespace App;\nuse App\\Models\\Post;\n$post = new Post();\n$post->\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const fakeEloquentPlugin = {
      name: "fake-eloquent",
      provideVirtualMembers: (fqn: string) => (fqn === "App\\Models\\Post" ? [{ name: "title", kind: "property" as const, type: "string" }] : []),
    };

    const handler = createCompletionHandler(index, () => "$post->", crossFileIndex, [fakeEloquentPlugin], {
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
    const items = handler({ textDocument: { uri: outerFile.uri }, position: { line: 4, character: "$post->".length } });

    expect(items.map((i) => i.label).sort()).toEqual(["save", "title"]);
  });

  it("Fase 4: merges a plugin's virtual static members into `Foo::` completion", () => {
    const index = new SymbolIndex();
    const source = ["<?php", "namespace App;", "class Post {}", "Post::"].join("\n");
    index.indexDocument(parseDocument(URI, source));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const fakePlugin = {
      name: "fake",
      provideVirtualMembers: () => [{ name: "STATUS_DRAFT", kind: "property" as const, isStatic: true, type: "string" }],
    };

    const lines = source.split("\n");
    const handler = createCompletionHandler(index, () => lines[3], crossFileIndex, [fakePlugin], {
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
    const items = handler({ textDocument: { uri: URI }, position: { line: 3, character: lines[3].length } });

    expect(items.map((i) => i.label)).toEqual(["STATUS_DRAFT"]);
  });

  it("Fase 4: a plugin's provideCompletionItems is appended regardless of context", () => {
    const index = new SymbolIndex();
    const fakePlugin = { name: "fake", provideCompletionItems: () => [{ label: "route-name", kind: 1 }] };

    const handler = createCompletionHandler(index, () => "$x = 1;", undefined, [fakePlugin], {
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
    const items = handler({ textDocument: { uri: URI }, position: { line: 0, character: 0 } });

    expect(items.map((i) => i.label)).toContain("route-name");
  });
});
