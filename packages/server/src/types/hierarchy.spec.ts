import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { CrossFileIndex } from "../indexer/crossFileIndex";
import { loadComposerAutoload } from "../indexer/composerAutoload";
import { indexWorkspace } from "../indexer/workspaceIndexer";
import { getAllMembers, hasUnresolvedAncestor, isSameOrDescendantOf } from "./hierarchy";

// CLAUDE.md rule 4: every new language feature needs a test running against
// at least one fixture in fixtures/.
const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));

function names(members: ReturnType<typeof getAllMembers>): string[] {
  return members.map((m) => m.symbol.name).sort();
}

describe("getAllMembers", () => {
  it("includes a class's own members plus its parent's, via extends", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument("file:///base.php", "<?php\nnamespace App;\nclass Base {\n    public function save(): void {}\n}\n"),
    );
    index.indexDocument(
      parseDocument("file:///child.php", "<?php\nnamespace App;\nclass Child extends Base {\n    public function extra(): void {}\n}\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const members = getAllMembers(index, crossFileIndex, "App\\Child");
    expect(names(members)).toEqual(["extra", "save"]);
  });

  it("Bug fix: caches its result per FQN on the SymbolIndex, invalidated when a file reindexes", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument("file:///base.php", "<?php\nnamespace App;\nclass Base {\n    public function save(): void {}\n}\n"),
    );
    const childUri = "file:///child.php";
    index.indexDocument(parseDocument(childUri, "<?php\nnamespace App;\nclass Child extends Base {\n}\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const first = getAllMembers(index, crossFileIndex, "App\\Child");
    const second = getAllMembers(index, crossFileIndex, "App\\Child");
    expect(second).toBe(first); // same array reference — served from cache, not recomputed

    // reindexing Child's own file invalidates its cache entry — a fresh call reflects the new method
    index.indexDocument(parseDocument(childUri, "<?php\nnamespace App;\nclass Child extends Base {\n    public function extra(): void {}\n}\n"));
    const third = getAllMembers(index, crossFileIndex, "App\\Child");
    expect(third).not.toBe(first);
    expect(names(third)).toEqual(["extra", "save"]);
  });

  it("resolves a multi-level extends chain", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument("file:///a.php", "<?php\nnamespace App;\nclass A {\n    public function m1(): void {}\n}\n"));
    index.indexDocument(parseDocument("file:///b.php", "<?php\nnamespace App;\nclass B extends A {\n    public function m2(): void {}\n}\n"));
    index.indexDocument(parseDocument("file:///c.php", "<?php\nnamespace App;\nclass C extends B {\n    public function m3(): void {}\n}\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    expect(names(getAllMembers(index, crossFileIndex, "App\\C"))).toEqual(["m1", "m2", "m3"]);
  });

  it("prefers the subclass's own override over the parent's same-named method", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument("file:///base.php", "<?php\nnamespace App;\nclass Base {\n    public function save(): int { return 1; }\n}\n"),
    );
    index.indexDocument(
      parseDocument("file:///child.php", "<?php\nnamespace App;\nclass Child extends Base {\n    public function save(): string { return 'x'; }\n}\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const members = getAllMembers(index, crossFileIndex, "App\\Child");
    const save = members.filter((m) => m.symbol.name === "save");
    expect(save).toHaveLength(1);
    expect(save[0].declaringFqn).toBe("App\\Child");
    expect(save[0].symbol.returnType).toEqual({ kind: "scalar", name: "string" });
  });

  it("includes members from implemented interfaces, including transitively via interface extends", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument("file:///grandparent.php", "<?php\nnamespace App;\ninterface Named {\n    public function name(): string;\n}\n"),
    );
    index.indexDocument(
      parseDocument("file:///parent.php", "<?php\nnamespace App;\ninterface HasName extends Named {\n}\n"),
    );
    index.indexDocument(
      parseDocument("file:///post.php", "<?php\nnamespace App;\nclass Post implements HasName {\n    public function name(): string { return ''; }\n}\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    expect(names(getAllMembers(index, crossFileIndex, "App\\Post"))).toEqual(["name"]);
  });

  it("merges trait members in, with the using class's own member winning on collision", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument("file:///loggable.php", "<?php\nnamespace App;\ntrait Loggable {\n    public function log(): void {}\n}\n"),
    );
    index.indexDocument(
      parseDocument(
        "file:///post.php",
        "<?php\nnamespace App;\nclass Post {\n    use Loggable;\n\n    public function log(): int { return 1; }\n}\n",
      ),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const members = getAllMembers(index, crossFileIndex, "App\\Post");
    const log = members.filter((m) => m.symbol.name === "log");
    expect(log).toHaveLength(1);
    expect(log[0].declaringFqn).toBe("App\\Post");
  });

  it("respects trait `insteadof` exclusion and `as` aliasing", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument("file:///loggable.php", "<?php\nnamespace App;\ntrait Loggable {\n    public function log(): void {}\n}\n"),
    );
    index.indexDocument(
      parseDocument("file:///sortable.php", "<?php\nnamespace App;\ntrait Sortable {\n    public function log(): void {}\n    public function sort(): void {}\n}\n"),
    );
    index.indexDocument(
      parseDocument(
        "file:///post.php",
        "<?php\nnamespace App;\nclass Post {\n    use Loggable, Sortable {\n        Loggable::log insteadof Sortable;\n        Sortable::sort as sortItems;\n    }\n}\n",
      ),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const members = getAllMembers(index, crossFileIndex, "App\\Post");
    const log = members.filter((m) => m.symbol.name === "log");
    expect(log).toHaveLength(1);
    expect(log[0].declaringFqn).toBe("App\\Loggable"); // Sortable's log was excluded via insteadof

    expect(members.some((m) => m.symbol.name === "sortItems")).toBe(true); // the alias
    expect(members.some((m) => m.symbol.name === "sort")).toBe(true); // the original stays available too
  });

  it("returns just the class's own members when there's no ancestor to resolve", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument("file:///a.php", "<?php\nnamespace App;\nclass Standalone {\n    public function m(): void {}\n}\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    expect(names(getAllMembers(index, crossFileIndex, "App\\Standalone"))).toEqual(["m"]);
  });

  it("resolves the real fixture's PostRepository/BaseRepository extends chain", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, autoload);

    const members = getAllMembers(index, crossFileIndex, "App\\Support\\PostRepository");
    const memberNames = names(members);

    // PostRepository's own members...
    expect(memberNames).toEqual(expect.arrayContaining(["__construct", "all", "make"]));
    // ...but __construct is PostRepository's own override, not BaseRepository's
    const constructor = members.find((m) => m.symbol.name === "__construct");
    expect(constructor?.declaringFqn).toBe("App\\Support\\PostRepository");
  });
});

describe("isSameOrDescendantOf", () => {
  it("is true for the same class", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument("file:///a.php", "<?php\nnamespace App;\nclass Base {}\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    expect(isSameOrDescendantOf(index, crossFileIndex, "App\\Base", "App\\Base")).toBe(true);
  });

  it("is true for a direct subclass, and transitively for a grandchild", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument("file:///a.php", "<?php\nnamespace App;\nclass A {}\n"));
    index.indexDocument(parseDocument("file:///b.php", "<?php\nnamespace App;\nclass B extends A {}\n"));
    index.indexDocument(parseDocument("file:///c.php", "<?php\nnamespace App;\nclass C extends B {}\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    expect(isSameOrDescendantOf(index, crossFileIndex, "App\\B", "App\\A")).toBe(true);
    expect(isSameOrDescendantOf(index, crossFileIndex, "App\\C", "App\\A")).toBe(true);
  });

  it("is false for an unrelated class or the reverse direction", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument("file:///a.php", "<?php\nnamespace App;\nclass A {}\n"));
    index.indexDocument(parseDocument("file:///b.php", "<?php\nnamespace App;\nclass B extends A {}\n"));
    index.indexDocument(parseDocument("file:///u.php", "<?php\nnamespace App;\nclass Unrelated {}\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    expect(isSameOrDescendantOf(index, crossFileIndex, "App\\Unrelated", "App\\A")).toBe(false);
    expect(isSameOrDescendantOf(index, crossFileIndex, "App\\A", "App\\B")).toBe(false); // parent is not a descendant of its child
  });
});

describe("getAllMembers — @mixin (Fase 15)", () => {
  it("includes a mixin target's own members, same as any other ancestor", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument("file:///router.php", "<?php\nnamespace Illuminate\\Routing;\nclass Router {\n  public function get() {}\n}\n"));
    index.indexDocument(
      parseDocument(
        "file:///route.php",
        "<?php\nnamespace Illuminate\\Support\\Facades;\nuse Illuminate\\Routing\\Router;\n/**\n * @mixin Router\n */\nclass Route {}\n",
      ),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const members = getAllMembers(index, crossFileIndex, "Illuminate\\Support\\Facades\\Route");
    expect(members.some((m) => m.symbol.kind === "method" && m.symbol.name === "get")).toBe(true);
  });

  it("a class's own member of the same name wins over a mixin's (nearest-wins, same as any other ancestor)", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument("file:///base.php", "<?php\nclass Base {\n  public function run() {}\n}\n"));
    index.indexDocument(
      parseDocument("file:///c.php", "<?php\n/**\n * @mixin Base\n */\nclass C {\n  public function run() {}\n}\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const members = getAllMembers(index, crossFileIndex, "C");
    const run = members.filter((m) => m.symbol.kind === "method" && m.symbol.name === "run");
    expect(run).toHaveLength(1);
    expect(run[0]?.declaringFqn).toBe("C");
  });

  it("does nothing when the class has no @mixin tag", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument("file:///a.php", "<?php\nclass A {\n  public function f() {}\n}\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    expect(getAllMembers(index, crossFileIndex, "A").map((m) => m.symbol.name)).toEqual(["f"]);
  });
});

describe("hasUnresolvedAncestor (bug fix)", () => {
  it("is false for a class with no ancestors at all", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument("file:///a.php", "<?php\nclass A {}\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    expect(hasUnresolvedAncestor(index, crossFileIndex, "A")).toBe(false);
  });

  it("is false when every ancestor in the chain is indexed", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument("file:///base.php", "<?php\nclass Base {}\n"));
    index.indexDocument(parseDocument("file:///child.php", "<?php\nclass Child extends Base {}\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    expect(hasUnresolvedAncestor(index, crossFileIndex, "Child")).toBe(false);
  });

  it("is true when `extends` reaches an unindexed (vendor) class — e.g. Eloquent's Model", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument("file:///address.php", "<?php\nnamespace App\\Models;\nuse Illuminate\\Database\\Eloquent\\Model;\nclass Address extends Model {}\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    expect(hasUnresolvedAncestor(index, crossFileIndex, "App\\Models\\Address")).toBe(true);
  });

  it("is true when a used trait is unindexed (vendor) — e.g. Eloquent's SoftDeletes", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument(
        "file:///address.php",
        "<?php\nnamespace App\\Models;\nuse Illuminate\\Database\\Eloquent\\SoftDeletes;\nclass Address {\n  use SoftDeletes;\n}\n",
      ),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    expect(hasUnresolvedAncestor(index, crossFileIndex, "App\\Models\\Address")).toBe(true);
  });

  it("is false (a different failure mode) when `fqn` ITSELF doesn't resolve, rather than one of its ancestors", () => {
    const index = new SymbolIndex();
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    expect(hasUnresolvedAncestor(index, crossFileIndex, "App\\Models\\DoesNotExist")).toBe(false);
  });

  it("is true through a mixin, same as extends/traits", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument("file:///c.php", "<?php\nnamespace App;\n/**\n * @mixin \\Vendor\\Unindexed\n */\nclass C {}\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    expect(hasUnresolvedAncestor(index, crossFileIndex, "App\\C")).toBe(true);
  });
});
