import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "./symbolIndex";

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

describe("SymbolIndex", () => {
  it("Bug fix: getCached/setCached round-trip a derived-data cache entry", () => {
    const index = new SymbolIndex();
    expect(index.getCached("x")).toBeUndefined();

    index.setCached("x", [1, 2, 3]);
    expect(index.getCached("x")).toEqual([1, 2, 3]);
  });

  it("Bug fix: reindexing a file only invalidates cache entries keyed by an FQN IT declares, not the whole cache", () => {
    const index = new SymbolIndex();
    const postUri = "file:///Post.php";
    const commentUri = "file:///Comment.php";
    index.indexDocument(parseDocument(postUri, "<?php\nnamespace App;\nclass Post {}\n"));
    index.indexDocument(parseDocument(commentUri, "<?php\nnamespace App;\nclass Comment {}\n"));

    index.setCached("getAllMembers:App\\Post", ["post-members"]);
    index.setCached("getAllMembers:App\\Comment", ["comment-members"]);

    // reindexing Post.php (e.g. the user edited it) must not evict Comment's unrelated cache entry
    index.indexDocument(parseDocument(postUri, "<?php\nnamespace App;\nclass Post {\n  public function extra() {}\n}\n"));

    expect(index.getCached("getAllMembers:App\\Post")).toBeUndefined();
    expect(index.getCached("getAllMembers:App\\Comment")).toEqual(["comment-members"]);
  });

  it("finds a declaration by name and kind", () => {
    const index = buildIndex();
    const decl = index.findDeclaration(URI, "bar", "function");
    expect(decl?.name).toBe("bar");
  });

  it("returns undefined for a declaration that doesn't exist in the file", () => {
    const index = buildIndex();
    expect(index.findDeclaration(URI, "doesNotExist")).toBeUndefined();
  });

  it("finds the symbol at a position landing on a call-site reference", () => {
    const index = buildIndex();
    // line 6 (0-based), the `bar` call inside foo() — "    return bar(5);"
    const hit = index.findSymbolAtPosition(URI, { line: 6, character: 12 });
    expect(hit?.name).toBe("bar");
  });

  it("finds the symbol at a position landing exactly on a declaration's name token", () => {
    const index = buildIndex();
    // line 1 (0-based): "function bar(int $x): int {" — "bar" starts at character 9
    const hit = index.findSymbolAtPosition(URI, { line: 1, character: 10 });
    expect(hit?.name).toBe("bar");
  });

  it("returns undefined just outside a token's range", () => {
    const index = buildIndex();
    // one character past the end of "bar" on the declaration line
    const hit = index.findSymbolAtPosition(URI, { line: 1, character: 30 });
    expect(hit).toBeUndefined();
  });

  it("removeDocument drops the file's index", () => {
    const index = buildIndex();
    index.removeDocument(URI);
    expect(index.getFileIndex(URI)).toBeUndefined();
    expect(index.findDeclaration(URI, "bar")).toBeUndefined();
  });

  it("exposes the file's namespace and use imports", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument(
        "file:///namespaced.php",
        "<?php\nnamespace App\\Models;\nuse Illuminate\\Database\\Eloquent\\Model;\nclass Post extends Model {}\n",
      ),
    );

    const fileIndex = index.getFileIndex("file:///namespaced.php");
    expect(fileIndex?.namespace).toBe("App\\Models");
    expect(fileIndex?.imports).toContainEqual({ alias: "Model", fqn: "Illuminate\\Database\\Eloquent\\Model" });
  });

  it("finds the class enclosing a position, by range not just name token", () => {
    const uri = "file:///class.php";
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument(uri, "<?php\nclass Post {\n    public function save(): void {\n    }\n}\n"),
    );

    // line 2 (0-based) is inside the class body but not on the "Post" name token itself
    expect(index.findEnclosingClassName(uri, { line: 2, character: 10 })).toBe("Post");
    // line 0 (the "<?php" line) is outside any class
    expect(index.findEnclosingClassName(uri, { line: 0, character: 0 })).toBeUndefined();
  });

  it("finds the symbol at a position landing on a magic-string call argument, tagging it with the call's function name", () => {
    const uri = "file:///routes.php";
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(uri, "<?php\n$x = route('posts.show');\n"));

    // line 1 (0-based): "$x = route('posts.show');" — inside the quotes
    const hit = index.findSymbolAtPosition(uri, { line: 1, character: 15 });
    expect(hit?.name).toBe("posts.show");
    expect(hit?.callFunctionName).toBe("route");
    expect(hit?.callArgumentIndex).toBe(0);
  });

  it("findCallArgumentReferences finds a matching string argument across the whole indexed workspace", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument("file:///web.php", "<?php\nRoute::get('/posts/{id}', fn () => 1)->name('posts.show');\n"),
    );
    index.indexDocument(parseDocument("file:///other.php", "<?php\nroute('posts.show');\n"));

    const hits = index.findCallArgumentReferences("name", "posts.show");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.uri).toBe("file:///web.php");

    expect(index.findCallArgumentReferences("name", "no.such.route")).toEqual([]);
  });

  it("getCallDataKeys reads the keyed-array data argument of a matching call, anywhere in the workspace", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument("file:///web.php", "<?php\nreturn view('welcome', ['title' => $title]);\n"));

    expect(index.getCallDataKeys("view", "welcome")).toEqual(["title"]);
    expect(index.getCallDataKeys("view", "missing")).toEqual([]);
  });

  it("Fase 15: findClosureCalls aggregates a migration's Schema::create/table closure calls across the workspace", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument(
        "file:///create_posts.php",
        "<?php\nSchema::create('posts', function (Blueprint $table) {\n    $table->string('title');\n});\n",
      ),
    );
    index.indexDocument(
      parseDocument(
        "file:///add_slug.php",
        "<?php\nSchema::table('posts', function (Blueprint $table) {\n    $table->string('slug')->nullable();\n});\n",
      ),
    );

    const hits = index.findClosureCalls(["create", "table"], "posts");
    expect(hits).toEqual([
      { methodName: "string", firstArgumentValue: "title" },
      { methodName: "string", firstArgumentValue: "slug" },
    ]);

    expect(index.findClosureCalls(["create", "table"], "comments")).toEqual([]);
  });

  it("Fase 16: findCallArgumentValues lists every first-argument string literal for calls to a given short name, across the workspace", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument("file:///theme.php", "<?php\nBlade::directive('datetime', function ($e) {});\nBlade::directive('markdown', function ($e) {});\n"),
    );
    index.indexDocument(parseDocument("file:///view.php", "<?php\nBlade::directive('icon', function ($e) {});\n"));

    expect(index.findCallArgumentValues("directive").sort()).toEqual(["datetime", "icon", "markdown"]);
    expect(index.findCallArgumentValues("no-such-method")).toEqual([]);
  });

  it("Fase 15: findChainedCallArgument finds the earlier chained call's first string argument", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument("file:///web.php", "<?php\nRoute::get('/posts/{id}', fn () => 1)->name('posts.show');\n"),
    );

    expect(index.findChainedCallArgument("name", "posts.show")).toBe("/posts/{id}");
    expect(index.findChainedCallArgument("name", "no.such.route")).toBeUndefined();
  });

  it("restoreFileIndex injects an already-built FileIndex without re-running walk()", () => {
    const index = new SymbolIndex();
    const built = index.indexDocument(parseDocument(URI, SOURCE));

    const restored = new SymbolIndex();
    restored.restoreFileIndex(built);

    expect(restored.getFileIndex(URI)).toEqual(built);
  });
});
