import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { walk } from "./walk";

const SOURCE = `<?php
function bar(int $x): int {
    return $x + 1;
}

function foo(): int {
    return bar(5);
}

class Greeter {
    public function greet(string $name): string {
        return "hi " . $name;
    }
}
`;

describe("walk", () => {
  it("indexes function declarations with signatures", () => {
    const { ast } = parseDocument("file:///test.php", SOURCE);
    const { symbols } = walk(ast);

    const bar = symbols.find((s) => s.name === "bar" && s.kind === "function");
    expect(bar?.signature).toBe("function bar(int $x): int");

    const foo = symbols.find((s) => s.name === "foo" && s.kind === "function");
    expect(foo?.signature).toBe("function foo(): int");
  });

  it("Bug fix: an untyped parameter's signature falls back to its matching @param docblock type", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nclass ResponseFactory {\n  /**\n   * @param array<array-key, mixed>|Arrayable $props\n   */\n  public function render(string $component, $props = []) {}\n}\n",
    );
    const { symbols } = walk(ast);

    const render = symbols.find((s) => s.name === "render");
    expect(render?.signature).toBe("public function render(string $component, array<array-key, mixed>|Arrayable $props)");
  });

  it("a native type hint wins over a matching @param docblock type when both exist", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nclass C {\n  /**\n   * @param string $name\n   */\n  public function greet(int $name) {}\n}\n",
    );
    const { symbols } = walk(ast);

    const greet = symbols.find((s) => s.name === "greet");
    expect(greet?.signature).toBe("public function greet(int $name)");
  });

  it("indexes a method with its containing class and visibility", () => {
    const { ast } = parseDocument("file:///test.php", SOURCE);
    const { symbols } = walk(ast);

    const greet = symbols.find((s) => s.name === "greet" && s.kind === "method");
    expect(greet?.containerName).toBe("Greeter");
    expect(greet?.signature).toBe("public function greet(string $name): string");
  });

  it("captures a call-site reference for a forward-declared function", () => {
    const { ast } = parseDocument("file:///test.php", SOURCE);
    const { references } = walk(ast);

    const callRef = references.find((r) => r.kind === "call" && r.name === "bar");
    expect(callRef).toBeDefined();
    // the call to bar(5) is on line 6 (0-based) inside foo()
    expect(callRef?.range.start.line).toBe(6);
  });

  it("captures variable usage references", () => {
    const { ast } = parseDocument("file:///test.php", SOURCE);
    const { references } = walk(ast);

    const variableRefs = references.filter((r) => r.kind === "variable" && r.name === "name");
    expect(variableRefs.length).toBeGreaterThan(0);
  });

  it("captures a class-extends reference", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nnamespace App;\nuse Illuminate\\Database\\Eloquent\\Model;\nclass Post extends Model {}\n",
    );
    const { references, symbols } = walk(ast);

    const classSymbol = symbols.find((s) => s.kind === "class");
    expect(classSymbol?.name).toBe("Post");
    expect(classSymbol?.signature).toBe("class Post extends Model");

    const extendsRef = references.find((r) => r.kind === "name" && r.name === "Model");
    expect(extendsRef).toBeDefined();
  });

  it("captures the declared namespace", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nnamespace App\\Models;\nclass Post {}\n");
    const { namespace } = walk(ast);
    expect(namespace).toBe("App\\Models");
  });

  it("leaves namespace undefined for a file with no namespace declaration", () => {
    const { ast } = parseDocument("file:///test.php", SOURCE);
    const { namespace } = walk(ast);
    expect(namespace).toBeUndefined();
  });

  it("captures a plain use import, aliased by its last segment", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nnamespace App;\nuse Illuminate\\Database\\Eloquent\\Model;\nclass Post extends Model {}\n",
    );
    const { imports } = walk(ast);
    expect(imports).toContainEqual({ alias: "Model", fqn: "Illuminate\\Database\\Eloquent\\Model" });
  });

  it("captures an explicitly aliased use import", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nuse App\\Support\\Helpers as H;\n");
    const { imports } = walk(ast);
    expect(imports).toContainEqual({ alias: "H", fqn: "App\\Support\\Helpers" });
  });

  it("captures grouped use imports, combining the group prefix with each item", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nuse App\\{Foo, Bar as Baz};\n");
    const { imports } = walk(ast);
    expect(imports).toContainEqual({ alias: "Foo", fqn: "App\\Foo" });
    expect(imports).toContainEqual({ alias: "Baz", fqn: "App\\Bar" });
  });

  it("also records a `use` import's class-name segment as its own reference, for rename/find-references", () => {
    // line 1 (0-based): "use App\Models\Post;" — "Post" starts at column 15, ends at 19.
    const { ast } = parseDocument("file:///test.php", "<?php\nuse App\\Models\\Post;\n");
    const { references } = walk(ast);
    const ref = references.find((r) => r.kind === "use-import");
    expect(ref).toEqual({
      name: "\\App\\Models\\Post",
      kind: "use-import",
      range: { start: { line: 1, character: 15 }, end: { line: 1, character: 19 } },
    });
  });

  it("only the class name (not the alias) is the `use-import` reference for an aliased import", () => {
    // line 1 (0-based): "use App\Support\Helpers as H;" — "Helpers" starts at column 16, ends at 23.
    const { ast } = parseDocument("file:///test.php", "<?php\nuse App\\Support\\Helpers as H;\n");
    const { references } = walk(ast);
    const ref = references.find((r) => r.kind === "use-import");
    expect(ref).toEqual({
      name: "\\App\\Support\\Helpers",
      kind: "use-import",
      range: { start: { line: 1, character: 16 }, end: { line: 1, character: 23 } },
    });
  });

  it("captures a require/include with a plain string-literal target as an include-path reference (Fase 12)", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nrequire 'bootstrap.php';\ninclude_once 'helpers.php';\n",
    );
    const { references } = walk(ast);
    const includePaths = references.filter((r) => r.kind === "include-path");
    expect(includePaths.map((r) => r.name)).toEqual(["bootstrap.php", "helpers.php"]);
  });

  it("does not capture a require/include whose target is a dynamic expression, not a plain string literal", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nrequire __DIR__ . '/bootstrap.php';\n");
    const { references } = walk(ast);
    expect(references.some((r) => r.kind === "include-path")).toBe(false);
  });

  it("records one `use-import` reference per item in a grouped use, each scoped to just its own name", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nuse App\\{Foo, Bar as Baz};\n");
    const { references } = walk(ast);
    const useImports = references.filter((r) => r.kind === "use-import");
    expect(useImports.map((r) => r.name).sort()).toEqual(["\\App\\Bar", "\\App\\Foo"]);
  });

  it("captures a `new` expression's class name as a reference", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nuse App\\Models\\Post;\n$p = new Post();\n");
    const { references } = walk(ast);
    const ref = references.find((r) => r.kind === "name" && r.name === "Post");
    expect(ref).toBeDefined();
  });

  it("captures a static call's class name as a reference (Post::find())", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nuse App\\Models\\Post;\nPost::find(1);\n");
    const { references } = walk(ast);
    const ref = references.find((r) => r.kind === "name" && r.name === "Post");
    expect(ref).toBeDefined();
  });

  it("captures a `::class` reference's class name (Post::class)", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nuse App\\Models\\Post;\n$x = Post::class;\n");
    const { references } = walk(ast);
    const ref = references.find((r) => r.kind === "name" && r.name === "Post");
    expect(ref).toBeDefined();
  });

  it("captures a parameter type-hint as a reference", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nuse App\\Models\\Post;\nfunction show(Post $post) {}\n");
    const { references } = walk(ast);
    const ref = references.find((r) => r.kind === "name" && r.name === "Post");
    expect(ref).toBeDefined();
  });

  it("still records a plain function call as kind \"call\", not \"name\"", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nfunction bar() {}\nbar();\n");
    const { references } = walk(ast);
    const callRef = references.find((r) => r.name === "bar");
    expect(callRef?.kind).toBe("call");
  });

  it("indexes an interface declaration", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\ninterface Shape {\n    public function area(): float;\n}\n");
    const { symbols } = walk(ast);
    const iface = symbols.find((s) => s.kind === "interface" && s.name === "Shape");
    expect(iface?.signature).toBe("interface Shape");

    const method = symbols.find((s) => s.kind === "method" && s.name === "area");
    expect(method?.containerName).toBe("Shape");
  });

  it("indexes a trait declaration", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\ntrait Loggable {\n    public function log(): void {}\n}\n");
    const { symbols } = walk(ast);
    const trait = symbols.find((s) => s.kind === "trait" && s.name === "Loggable");
    expect(trait?.signature).toBe("trait Loggable");
  });

  it("indexes an enum declaration and its cases as constants", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nenum Status: string {\n    case Active = 'active';\n    case Inactive = 'inactive';\n}\n",
    );
    const { symbols } = walk(ast);
    const status = symbols.find((s) => s.kind === "enum" && s.name === "Status");
    expect(status?.signature).toBe("enum Status");

    const active = symbols.find((s) => s.kind === "constant" && s.name === "Active");
    expect(active?.containerName).toBe("Status");
    const inactive = symbols.find((s) => s.kind === "constant" && s.name === "Inactive");
    expect(inactive?.containerName).toBe("Status");
  });

  it("marks an abstract, final, or readonly class in its modifiers", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nabstract class Base {}\n");
    const { symbols } = walk(ast);
    const base = symbols.find((s) => s.kind === "class" && s.name === "Base");
    expect(base?.modifiers).toEqual({ isAbstract: true });
  });

  it("captures visibility and staticness on a method", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nclass C {\n    protected static function run(): void {}\n}\n",
    );
    const { symbols } = walk(ast);
    const method = symbols.find((s) => s.kind === "method" && s.name === "run");
    expect(method?.modifiers).toEqual({ visibility: "protected", isStatic: true });
  });

  it("captures a class constant's visibility and final modifier", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nclass C {\n    final public const MAX = 100;\n}\n");
    const { symbols } = walk(ast);
    const constant = symbols.find((s) => s.kind === "constant" && s.name === "MAX");
    expect(constant?.containerName).toBe("C");
    expect(constant?.modifiers).toEqual({ visibility: "public", isFinal: true });
  });

  it("merges property-statement modifiers (visibility/static) with the property's own readonly flag", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nclass C {\n    protected static int $count = 0;\n    private readonly string $name;\n}\n",
    );
    const { symbols } = walk(ast);

    const count = symbols.find((s) => s.kind === "property" && s.name === "count");
    expect(count?.modifiers).toEqual({ visibility: "protected", isStatic: true });

    const name = symbols.find((s) => s.kind === "property" && s.name === "name");
    expect(name?.modifiers).toEqual({ visibility: "private", isReadonly: true });
  });

  it("stores a class's bare extends name on its own symbol", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nclass Post extends Model {}\n");
    const { symbols } = walk(ast);
    const post = symbols.find((s) => s.kind === "class" && s.name === "Post");
    expect(post?.extends).toBe("Model");
  });

  it("captures self/parent/static references with their enclosing class name", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nclass Post extends Model {\n    public function save() {\n        self::validate();\n        parent::save();\n        return new static();\n    }\n}\n",
    );
    const { references } = walk(ast);

    const self = references.find((r) => r.name === "self");
    expect(self?.containerClassName).toBe("Post");

    const parent = references.find((r) => r.name === "parent");
    expect(parent?.containerClassName).toBe("Post");

    const staticRef = references.find((r) => r.name === "static");
    expect(staticRef?.containerClassName).toBe("Post");
  });

  it("does not leak a method's own name as containerClassName for references inside it", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nclass Greeter {\n    public function greet() {\n        return self::class;\n    }\n}\n",
    );
    const { references } = walk(ast);
    const self = references.find((r) => r.name === "self");
    // regression guard: containerClassName must be the class ("Greeter"), never the method ("greet")
    expect(self?.containerClassName).toBe("Greeter");
  });

  it("indexes a top-level (global) constant, not just class constants", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nconst MAX_ITEMS = 10;\n");
    const { symbols } = walk(ast);
    const constant = symbols.find((s) => s.kind === "constant" && s.name === "MAX_ITEMS");
    expect(constant?.containerName).toBeUndefined();
  });

  it("attaches a function's @param/@return docblock", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\n/**\n * @param int $x\n * @return string|null\n */\nfunction format(int $x) {}\n",
    );
    const { symbols } = walk(ast);
    const format = symbols.find((s) => s.kind === "function" && s.name === "format");
    expect(format?.docBlock?.params).toEqual([{ name: "$x", type: "int" }]);
    expect(format?.docBlock?.returnType).toBe("string|null");
  });

  it("attaches a property's @var docblock (from the statement, not the property itself)", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nclass C {\n    /** @var string[] */\n    public $tags;\n}\n",
    );
    const { symbols } = walk(ast);
    const tags = symbols.find((s) => s.kind === "property" && s.name === "tags");
    expect(tags?.docBlock?.varType).toBe("string[]");
  });

  it("attaches a class's IDE-helper style @property/@method docblock", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\n/**\n * @property int $id\n * @property-read string $name\n * @method static self make(int $x)\n */\nclass Post {}\n",
    );
    const { symbols } = walk(ast);
    const post = symbols.find((s) => s.kind === "class" && s.name === "Post");
    expect(post?.docBlock?.properties).toEqual([
      { variant: "property", type: "int", name: "$id" },
      { variant: "property-read", type: "string", name: "$name" },
    ]);
    expect(post?.docBlock?.methods).toEqual([{ isStatic: true, returnType: "self", name: "make", params: "int $x" }]);
  });

  it("leaves docBlock undefined when there's no leading comment", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nfunction bare() {}\n");
    const { symbols } = walk(ast);
    const bare = symbols.find((s) => s.kind === "function" && s.name === "bare");
    expect(bare?.docBlock).toBeUndefined();
  });

  it("infers parameter and return types from native type-hints", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nfunction make(int $x, ?string $name): App\\Models\\Post {}\n",
    );
    const { symbols } = walk(ast);
    const make = symbols.find((s) => s.kind === "function" && s.name === "make");

    expect(make?.parameters).toEqual([
      { name: "x", type: { kind: "scalar", name: "int" } },
      { name: "name", type: { kind: "nullable", inner: { kind: "scalar", name: "string" } } },
    ]);
    expect(make?.returnType).toEqual({ kind: "class", name: "App\\Models\\Post" });
  });

  it("falls back to @param/@return docblock types when there's no native hint", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\n/**\n * @param int $x\n * @return string|null\n */\nfunction legacy($x) {}\n",
    );
    const { symbols } = walk(ast);
    const legacy = symbols.find((s) => s.kind === "function" && s.name === "legacy");

    expect(legacy?.parameters).toEqual([{ name: "x", type: { kind: "scalar", name: "int" } }]);
    expect(legacy?.returnType).toEqual({
      kind: "union",
      types: [{ kind: "scalar", name: "string" }, { kind: "scalar", name: "null" }],
    });
  });

  it("prefers a native return type over a conflicting @return docblock", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\n/**\n * @return string\n */\nfunction make(): int {}\n",
    );
    const { symbols } = walk(ast);
    const make = symbols.find((s) => s.kind === "function" && s.name === "make");
    expect(make?.returnType).toEqual({ kind: "scalar", name: "int" });
  });

  it("infers a native union type hint", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nfunction f(int|string $x) {}\n");
    const { symbols } = walk(ast);
    const f = symbols.find((s) => s.kind === "function" && s.name === "f");
    expect(f?.parameters).toEqual([
      { name: "x", type: { kind: "union", types: [{ kind: "scalar", name: "int" }, { kind: "scalar", name: "string" }] } },
    ]);
  });

  it("infers self/static/parent return types", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nclass C {\n    public function withSelf(): self {}\n    public static function withStatic(): static {}\n}\n",
    );
    const { symbols } = walk(ast);
    expect(symbols.find((s) => s.name === "withSelf")?.returnType).toEqual({ kind: "self" });
    expect(symbols.find((s) => s.name === "withStatic")?.returnType).toEqual({ kind: "static" });
  });

  it("infers a typed property's native type, falling back to @var", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nclass C {\n    public ?int $count = 0;\n\n    /** @var string[] */\n    public $tags;\n}\n",
    );
    const { symbols } = walk(ast);
    const count = symbols.find((s) => s.name === "count");
    expect(count?.propertyType).toEqual({ kind: "nullable", inner: { kind: "scalar", name: "int" } });

    const tags = symbols.find((s) => s.name === "tags");
    expect(tags?.propertyType).toEqual({ kind: "array", itemType: { kind: "scalar", name: "string" } });
  });

  it("captures a `new` assignment's source", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\n$post = new Post();\n");
    const { assignments } = walk(ast);
    expect(assignments).toEqual([
      { variableName: "post", range: expect.anything(), variableRange: expect.anything(), source: { kind: "new", className: "Post" } },
    ]);
  });

  it("captures a function-call and static-method-call assignment source", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\n$a = helper();\n$b = Post::find(1);\n");
    const { assignments } = walk(ast);
    expect(assignments[0]?.source).toEqual({ kind: "functionCall", functionName: "helper" });
    expect(assignments[1]?.source).toEqual({ kind: "staticMethodCall", className: "Post", methodName: "find" });
  });

  it("captures a variable-to-variable assignment and a literal assignment", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\n$a = $post;\n$b = 5;\n$c = 'hi';\n$d = true;\n");
    const { assignments } = walk(ast);
    expect(assignments[0]?.source).toEqual({ kind: "variable", variableName: "post" });
    expect(assignments[1]?.source).toEqual({ kind: "literal", type: { kind: "scalar", name: "int" } });
    expect(assignments[2]?.source).toEqual({ kind: "literal", type: { kind: "scalar", name: "string" } });
    expect(assignments[3]?.source).toEqual({ kind: "literal", type: { kind: "scalar", name: "bool" } });
  });

  it("captures a property-access and a method-call-chain assignment source", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\n$title = $post->title;\n$name = $post->author()->name;\n",
    );
    const { assignments } = walk(ast);
    expect(assignments[0]?.source).toEqual({
      kind: "propertyAccess",
      on: { kind: "variable", variableName: "post" },
      propertyName: "title",
    });
    expect(assignments[1]?.source).toEqual({
      kind: "propertyAccess",
      on: { kind: "methodCall", on: { kind: "variable", variableName: "post" }, methodName: "author" },
      propertyName: "name",
    });
  });

  it("captures an array-index-access assignment source (Fase 11)", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\n$first = $comments[0];\n$title = $post->comments[0]->title;\n",
    );
    const { assignments } = walk(ast);
    expect(assignments[0]?.source).toEqual({
      kind: "arrayAccess",
      on: { kind: "variable", variableName: "comments" },
    });
    expect(assignments[1]?.source).toEqual({
      kind: "propertyAccess",
      on: {
        kind: "arrayAccess",
        on: { kind: "propertyAccess", on: { kind: "variable", variableName: "post" }, propertyName: "comments" },
      },
      propertyName: "title",
    });
  });

  it("records the enclosing class for an assignment inside a method", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nclass C {\n    public function f() {\n        $x = new Post();\n    }\n}\n",
    );
    const { assignments } = walk(ast);
    expect(assignments[0]?.containerClassName).toBe("C");
  });

  it("still captures references inside an assignment's right-hand side", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nuse App\\Models\\Post;\n$x = new Post();\n");
    const { references } = walk(ast);
    expect(references.some((r) => r.kind === "name" && r.name === "Post")).toBe(true);
  });

  it("captures a class's implements clause", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nclass Post implements Countable, ArrayAccess {}\n");
    const { symbols } = walk(ast);
    const post = symbols.find((s) => s.kind === "class" && s.name === "Post");
    expect(post?.implementsNames).toEqual(["Countable", "ArrayAccess"]);
  });

  it("captures an interface's multi-extends clause", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\ninterface HasName extends Named, Countable {}\n");
    const { symbols } = walk(ast);
    const iface = symbols.find((s) => s.kind === "interface" && s.name === "HasName");
    expect(iface?.extendsNames).toEqual(["Named", "Countable"]);
  });

  it("captures traits used in a class body", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nclass Post {\n    use Loggable, Sortable;\n}\n");
    const { symbols } = walk(ast);
    const post = symbols.find((s) => s.kind === "class" && s.name === "Post");
    expect(post?.traitNames).toEqual(["Loggable", "Sortable"]);
  });

  it("captures trait `insteadof` exclusions and `as` aliases", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nclass Post {\n    use Loggable, Sortable {\n        Loggable::log insteadof Sortable;\n        Sortable::sort as protected sortItems;\n    }\n}\n",
    );
    const { symbols } = walk(ast);
    const post = symbols.find((s) => s.kind === "class" && s.name === "Post");
    expect(post?.traitExclusions).toEqual([{ trait: "Sortable", method: "log" }]);
    expect(post?.traitAliases).toEqual([{ trait: "Sortable", method: "sort", alias: "sortItems" }]);
  });

  it("leaves implements/extendsNames/traitNames undefined when there are none", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nclass Plain {}\n");
    const { symbols } = walk(ast);
    const plain = symbols.find((s) => s.kind === "class" && s.name === "Plain");
    expect(plain?.implementsNames).toBeUndefined();
    expect(plain?.traitNames).toBeUndefined();
  });

  it("keeps the ordinary `namespace Foo;` (no braces) form as the file-level namespace", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nnamespace App\\Models;\nclass Post {}\n");
    const result = walk(ast);
    expect(result.namespace).toBe("App\\Models");
    expect(result.symbols.find((s) => s.name === "Post")?.namespace).toBe("App\\Models");
  });

  it("scopes each braced `namespace { ... }` block to its own symbols, not leaking into the next block (regression guard)", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nnamespace {\n    class Global1 {}\n}\n\nnamespace Sub {\n    class Scoped {}\n}\n",
    );
    const { symbols } = walk(ast);

    const global1 = symbols.find((s) => s.name === "Global1");
    expect(global1?.namespace).toBeUndefined();

    const scoped = symbols.find((s) => s.name === "Scoped");
    expect(scoped?.namespace).toBe("Sub");
  });

  it("captures a property's literal array-of-strings value (e.g. Eloquent's $fillable)", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nclass Post {\n    protected $fillable = ['title', 'body'];\n}\n",
    );
    const { symbols } = walk(ast);
    const fillable = symbols.find((s) => s.name === "fillable");
    expect(fillable?.arrayLiteralValues).toEqual(["title", "body"]);
  });

  it("leaves arrayLiteralValues undefined for a non-string-literal array, a keyed array, or no initializer", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nclass C {\n    protected $mixed = ['title', 5];\n    protected $keyed = ['a' => 'b'];\n    protected $none;\n}\n",
    );
    const { symbols } = walk(ast);
    expect(symbols.find((s) => s.name === "mixed")?.arrayLiteralValues).toBeUndefined();
    expect(symbols.find((s) => s.name === "keyed")?.arrayLiteralValues).toBeUndefined();
    expect(symbols.find((s) => s.name === "none")?.arrayLiteralValues).toBeUndefined();
  });

  it("captures a string-literal argument to a plain function call as a string-argument reference", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\n$x = route('posts.show');\n");
    const { references } = walk(ast);

    const ref = references.find((r) => r.kind === "string-argument" && r.name === "posts.show");
    expect(ref?.callFunctionName).toBe("route");
    expect(ref?.callArgumentIndex).toBe(0);
  });

  it("captures a string-literal argument to a chained method call (e.g. Route::get(...)->name(...))", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nRoute::get('/posts/{id}', [PostController::class, 'show'])->name('posts.show');\n",
    );
    const { references } = walk(ast);

    const nameRef = references.find((r) => r.kind === "string-argument" && r.callFunctionName === "name");
    expect(nameRef?.name).toBe("posts.show");
    expect(nameRef?.callArgumentIndex).toBe(0);

    // the inner Route::get(...) call's own string argument is captured too, tagged with "get".
    const getRef = references.find((r) => r.kind === "string-argument" && r.callFunctionName === "get");
    expect(getRef?.name).toBe("/posts/{id}");
  });

  it("does not capture a non-string argument as a string-argument reference", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nconfig('app.debug', true);\n");
    const { references } = walk(ast);

    const stringArgs = references.filter((r) => r.kind === "string-argument" && r.callFunctionName === "config");
    expect(stringArgs).toHaveLength(1);
    expect(stringArgs[0]?.name).toBe("app.debug");
  });

  it("captures a plain keyed array literal's string keys as siblingDataKeys on the first argument", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nview('welcome', ['title' => $title, 'body' => $body]);\n");
    const { references } = walk(ast);

    const ref = references.find((r) => r.kind === "string-argument" && r.callFunctionName === "view" && r.name === "welcome");
    expect(ref?.siblingDataKeys).toEqual(["title", "body"]);
  });

  it("captures compact(...)'s string arguments as siblingDataKeys on the first argument", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nview('welcome', compact('title', 'body'));\n");
    const { references } = walk(ast);

    const ref = references.find((r) => r.kind === "string-argument" && r.callFunctionName === "view" && r.name === "welcome");
    expect(ref?.siblingDataKeys).toEqual(["title", "body"]);
  });

  it("leaves siblingDataKeys undefined for an unkeyed array, a variable, or no second argument", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nview('a', ['title']);\nview('b', $data);\nview('c');\n",
    );
    const { references } = walk(ast);

    const stringArgsOf = (value: string) => references.find((r) => r.kind === "string-argument" && r.callFunctionName === "view" && r.name === value);
    expect(stringArgsOf("a")?.siblingDataKeys).toBeUndefined();
    expect(stringArgsOf("b")?.siblingDataKeys).toBeUndefined();
    expect(stringArgsOf("c")?.siblingDataKeys).toBeUndefined();
  });

  it("captures a method-call reference for $x->method(), tagging the receiver's plain variable name", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\n$post->save();\n");
    const { references } = walk(ast);

    const ref = references.find((r) => r.kind === "method-call" && r.name === "save");
    expect(ref?.receiverVariableName).toBe("post");
  });

  it("leaves receiverVariableName undefined for a chained call or a property access, but captures $this like any other variable", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nclass C {\n  public function m() {\n    $post->author()->save();\n    $post->prop->save();\n    $this->save();\n  }\n}\n",
    );
    const { references } = walk(ast);

    const saveRefs = references.filter((r) => r.kind === "method-call" && r.name === "save");
    expect(saveRefs.map((r) => r.receiverVariableName)).toEqual([undefined, undefined, "this"]);

    // still captures the intermediate method-calls (author()) and receiver variable references
    expect(references.some((r) => r.kind === "method-call" && r.name === "author" && r.receiverVariableName === "post")).toBe(true);
  });

  it("captures receiverThisPropertyName for $this->prop->method()", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nclass C {\n  public function m() {\n    $this->service->destroy();\n  }\n}\n");
    const { references } = walk(ast);

    const ref = references.find((r) => r.kind === "method-call" && r.name === "destroy");
    expect(ref?.receiverVariableName).toBeUndefined();
    expect(ref?.receiverThisPropertyName).toBe("service");
  });

  it("leaves receiverThisPropertyName undefined for a property access not rooted at $this, or more than one level deep", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nclass C {\n  public function m() {\n    $post->author->save();\n    $this->a->b->save();\n  }\n}\n",
    );
    const { references } = walk(ast);

    const saveRefs = references.filter((r) => r.kind === "method-call" && r.name === "save");
    expect(saveRefs.every((r) => r.receiverThisPropertyName === undefined)).toBe(true);
  });

  it("still captures a static call's class reference alongside a method-call's own receiver", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nPost::find(1);\n$post->save();\n");
    const { references } = walk(ast);

    expect(references.some((r) => r.kind === "name" && r.name === "Post")).toBe(true);
    expect(references.some((r) => r.kind === "method-call" && r.name === "save" && r.receiverVariableName === "post")).toBe(true);
  });

  it("Bug fix: Foo::bar() captures the method name (bar) as its own static-call reference, tagging the receiver class name — previously unclickable", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nPost::find(1);\n");
    const { references } = walk(ast);

    const ref = references.find((r) => r.kind === "static-call" && r.name === "find");
    expect(ref?.receiverClassName).toBe("Post");
  });

  it("Bug fix: static-call reference resolves self/static/parent the same way a static-call callSite already does", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nclass C {\n  public function m() {\n    self::a();\n    static::b();\n    parent::c();\n  }\n}\n",
    );
    const { references } = walk(ast);

    expect(references.find((r) => r.kind === "static-call" && r.name === "a")?.receiverClassName).toBe("self");
    expect(references.find((r) => r.kind === "static-call" && r.name === "b")?.receiverClassName).toBe("static");
    expect(references.find((r) => r.kind === "static-call" && r.name === "c")?.receiverClassName).toBe("parent");
  });

  it("Bug fix: X::class as a bare method return expression is a classConstant, not a class type — a Facade's getFacadeAccessor() convention", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nclass Inertia {\n  protected static function getFacadeAccessor() {\n    return ResponseFactory::class;\n  }\n}\n",
    );
    const { symbols } = walk(ast);

    const method = symbols.find((s) => s.name === "getFacadeAccessor");
    expect(method?.returnExpression).toEqual({ kind: "classConstant", className: "ResponseFactory" });
  });

  it("Fase 9.6: captures each name in a class's `implements` clause as its own navigable reference", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nclass Post implements Sluggable, Searchable {}\n");
    const { references } = walk(ast);

    const names = references.filter((r) => r.kind === "name").map((r) => r.name);
    expect(names).toContain("Sluggable");
    expect(names).toContain("Searchable");
  });

  it("Fase 9.6: captures each name in an interface's `extends` clause as its own navigable reference", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\ninterface Post extends Sluggable, Searchable {}\n");
    const { references } = walk(ast);

    const names = references.filter((r) => r.kind === "name").map((r) => r.name);
    expect(names).toContain("Sluggable");
    expect(names).toContain("Searchable");
  });

  it("Fase 9.6: captures each name in an enum's `implements` clause as its own navigable reference", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nenum Status implements HasLabel {}\n");
    const { references } = walk(ast);

    expect(references.some((r) => r.kind === "name" && r.name === "HasLabel")).toBe(true);
  });

  it("Fase 9.6: captures each trait in a `use Trait1, Trait2;` clause as its own navigable reference", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nclass Post {\n    use Loggable, Sortable;\n}\n");
    const { references } = walk(ast);

    const names = references.filter((r) => r.kind === "name").map((r) => r.name);
    expect(names).toContain("Loggable");
    expect(names).toContain("Sortable");
  });

  it("Fase 9.6: `implementsNames`/`extendsNames`/`traitNames` bookkeeping stays plain string[], unaffected by the new references", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nclass Post implements Sluggable {\n    use Loggable;\n}\n");
    const { symbols } = walk(ast);

    const post = symbols.find((s) => s.name === "Post");
    expect(post?.implementsNames).toEqual(["Sluggable"]);
    expect(post?.traitNames).toEqual(["Loggable"]);
  });

  describe("Fase 9.3: call sites (for signature help)", () => {
    it("captures a plain function call as a callSite, with each argument's own range", () => {
      const { ast } = parseDocument("file:///test.php", "<?php\nfoo(1, 2);\n");
      const { callSites } = walk(ast);

      expect(callSites).toHaveLength(1);
      expect(callSites[0]).toMatchObject({ kind: "call", calleeName: "foo" });
      expect(callSites[0]?.argumentRanges).toHaveLength(2);
    });

    it("captures a method call, tagging the receiver's plain variable name", () => {
      const { ast } = parseDocument("file:///test.php", "<?php\n$post->save(1);\n");
      const { callSites } = walk(ast);

      const site = callSites.find((c) => c.kind === "method-call");
      expect(site).toMatchObject({ calleeName: "save", receiverVariableName: "post" });
      expect(site?.argumentRanges).toHaveLength(1);
    });

    it("captures a method call on $this too", () => {
      const { ast } = parseDocument("file:///test.php", "<?php\nclass C {\n  public function f() {\n    $this->save();\n  }\n}\n");
      const { callSites } = walk(ast);

      const site = callSites.find((c) => c.kind === "method-call");
      expect(site).toMatchObject({ calleeName: "save", receiverVariableName: "this", containerClassName: "C" });
    });

    it("captures a static call, tagging the receiver class's bare name", () => {
      const { ast } = parseDocument("file:///test.php", "<?php\nPost::find(1);\n");
      const { callSites } = walk(ast);

      const site = callSites.find((c) => c.kind === "static-call");
      expect(site).toMatchObject({ calleeName: "find", receiverClassName: "Post" });
    });

    it("captures a static call via self/static/parent the same way", () => {
      const { ast } = parseDocument("file:///test.php", "<?php\nclass C extends B {\n  public function f() {\n    self::make();\n    static::make();\n    parent::make();\n  }\n}\n");
      const { callSites } = walk(ast);

      const names = callSites.filter((c) => c.kind === "static-call").map((c) => c.receiverClassName);
      expect(names).toEqual(["self", "static", "parent"]);
    });

    it("captures a `new` expression as its own call site", () => {
      const { ast } = parseDocument("file:///test.php", "<?php\nnew Post(1, 2);\n");
      const { callSites } = walk(ast);

      const site = callSites.find((c) => c.kind === "new");
      expect(site).toMatchObject({ calleeName: "Post" });
      expect(site?.argumentRanges).toHaveLength(2);
      // `new Post(1, 2)` still captures "Post" as a plain navigable class reference too.
      expect(walk(ast).references.some((r) => r.kind === "name" && r.name === "Post")).toBe(true);
    });

    it("a `new` expression with a dynamic class name produces no call site (no calleeName to resolve)", () => {
      const { ast } = parseDocument("file:///test.php", "<?php\n$class = 'Post';\nnew $class();\n");
      const { callSites } = walk(ast);

      expect(callSites.some((c) => c.kind === "new")).toBe(false);
    });

    it("nested calls produce nested ranges — the inner call's range sits fully inside the outer's", () => {
      const { ast } = parseDocument("file:///test.php", "<?php\nfoo(bar(1));\n");
      const { callSites } = walk(ast);

      const outer = callSites.find((c) => c.calleeName === "foo");
      const inner = callSites.find((c) => c.calleeName === "bar");
      expect(outer).toBeDefined();
      expect(inner).toBeDefined();
      expect(inner!.range.start.character).toBeGreaterThan(outer!.range.start.character);
      expect(inner!.range.end.character).toBeLessThan(outer!.range.end.character);
    });
  });

  describe("Fase 10: returnExpression and methodCall's firstArgumentClassName", () => {
    it("captures a method whose body is a single `return $this->method(X::class);` as its returnExpression", () => {
      const { ast } = parseDocument(
        "file:///test.php",
        "<?php\nclass Post {\n  public function comments() {\n    return $this->hasMany(Comment::class);\n  }\n}\n",
      );
      const { symbols } = walk(ast);

      const method = symbols.find((s) => s.name === "comments");
      expect(method?.returnExpression).toEqual({
        kind: "methodCall",
        on: { kind: "variable", variableName: "this" },
        methodName: "hasMany",
        firstArgumentClassName: "Comment",
      });
    });

    it("firstArgumentClassName is undefined when the first argument isn't a `X::class` constant", () => {
      const { ast } = parseDocument(
        "file:///test.php",
        "<?php\nclass Post {\n  public function comments() {\n    return $this->hasMany('comments');\n  }\n}\n",
      );
      const { symbols } = walk(ast);

      const method = symbols.find((s) => s.name === "comments");
      expect(method?.returnExpression).toMatchObject({ kind: "methodCall", methodName: "hasMany", firstArgumentClassName: undefined });
    });

    it("returnExpression is undefined for a method with more than one statement", () => {
      const { ast } = parseDocument(
        "file:///test.php",
        "<?php\nclass Post {\n  public function comments() {\n    $x = 1;\n    return $this->hasMany(Comment::class);\n  }\n}\n",
      );
      const { symbols } = walk(ast);

      expect(symbols.find((s) => s.name === "comments")?.returnExpression).toBeUndefined();
    });

    it("returnExpression is undefined for a method with no return statement, or a bare `return;`", () => {
      const { ast } = parseDocument(
        "file:///test.php",
        "<?php\nclass Post {\n  public function a() {\n    $x = 1;\n  }\n  public function b() {\n    return;\n  }\n}\n",
      );
      const { symbols } = walk(ast);

      expect(symbols.find((s) => s.name === "a")?.returnExpression).toBeUndefined();
      expect(symbols.find((s) => s.name === "b")?.returnExpression).toBeUndefined();
    });

    it("also captures returnExpression for a plain function, not just a method", () => {
      const { ast } = parseDocument("file:///test.php", "<?php\nfunction make() {\n  return new Post();\n}\n");
      const { symbols } = walk(ast);

      expect(symbols.find((s) => s.name === "make")?.returnExpression).toEqual({ kind: "new", className: "Post" });
    });
  });
});

describe("walk — type guards (Fase 14)", () => {
  it("narrows a variable inside `if ($x instanceof Foo)`, scoped to the body's own range", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nnamespace App;\nif ($x instanceof Post) {\n  $x->title;\n}\n");
    const { typeGuards } = walk(ast);

    expect(typeGuards).toHaveLength(1);
    expect(typeGuards[0]?.variableName).toBe("x");
    expect(typeGuards[0]?.type).toEqual({ kind: "class", name: "App\\Post" });
    // line 2 (0-based) is the body's own "{", line 4 is its closing "}".
    expect(typeGuards[0]?.range).toEqual({ start: { line: 2, character: 24 }, end: { line: 4, character: 1 } });
  });

  it("narrows via is_string()/is_int()/etc., mapping the callee name to a scalar type", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nif (is_string($x)) {}\nif (is_int($y)) {}\n");
    const { typeGuards } = walk(ast);

    expect(typeGuards.find((g) => g.variableName === "x")?.type).toEqual({ kind: "scalar", name: "string" });
    expect(typeGuards.find((g) => g.variableName === "y")?.type).toEqual({ kind: "scalar", name: "int" });
  });

  it("collects guards from both sides of a `&&`, but not a `||`", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nif ($x instanceof Foo && $y instanceof Bar) {}\nif ($a instanceof Foo || $b instanceof Bar) {}\n");
    const { typeGuards } = walk(ast);

    expect(typeGuards.some((g) => g.variableName === "x")).toBe(true);
    expect(typeGuards.some((g) => g.variableName === "y")).toBe(true);
    expect(typeGuards.some((g) => g.variableName === "a" || g.variableName === "b")).toBe(false);
  });

  it("doesn't guard a receiver that isn't a plain variable, or a call with more than one argument", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nif ($this->x instanceof Foo) {}\nif (is_a($x, $y)) {}\n");
    const { typeGuards } = walk(ast);
    expect(typeGuards).toEqual([]);
  });

  it("records the guard's own containerClassName, same as any other reference", () => {
    const { ast } = parseDocument("file:///test.php", "<?php\nclass C {\n  public function f($x) {\n    if ($x instanceof Foo) {}\n  }\n}\n");
    const { typeGuards } = walk(ast);
    expect(typeGuards[0]?.containerClassName).toBe("C");
  });
});

describe("walk — generics/templates (Fase 14)", () => {
  it("resolves a bare class name inside a docblock's <...> generic against this file's own namespace", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nnamespace App\\Models;\nclass Comment {}\nclass Post {\n  /** @return Collection<Comment> */\n  public function comments() {}\n}\n",
    );
    const { symbols } = walk(ast);
    const comments = symbols.find((s) => s.name === "comments");
    expect(comments?.returnType).toEqual({
      kind: "generic",
      base: "App\\Models\\Collection",
      typeArguments: [{ kind: "class", name: "App\\Models\\Comment" }],
    });
  });

  it("does NOT resolve a bare name that matches one of the container class's own @template parameters", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nnamespace App\\Support;\n/**\n * @template T\n */\nclass Box {\n  /** @return T */\n  public function unwrap() {}\n}\n",
    );
    const { symbols } = walk(ast);
    const box = symbols.find((s) => s.name === "Box");
    const unwrap = symbols.find((s) => s.name === "unwrap");
    expect(box?.docBlock?.templates).toEqual([{ name: "T", bound: undefined }]);
    // "T" stays bare — resolving it to "App\Support\T" would break substituteTemplate's name match.
    expect(unwrap?.returnType).toEqual({ kind: "class", name: "T" });
  });

  it("also resolves a bare class name in a plain (non-generic) @return/@param, closing the same gap for the common case", () => {
    const { ast } = parseDocument(
      "file:///test.php",
      "<?php\nnamespace App\\Models;\nclass Comment {}\nclass Post {\n  /**\n   * @param Comment $c\n   * @return Comment\n   */\n  public function addComment($c) {}\n}\n",
    );
    const { symbols } = walk(ast);
    const addComment = symbols.find((s) => s.name === "addComment");
    expect(addComment?.returnType).toEqual({ kind: "class", name: "App\\Models\\Comment" });
    expect(addComment?.parameters?.[0]?.type).toEqual({ kind: "class", name: "App\\Models\\Comment" });
  });

  it("Bug fix: a fully-qualified (leading-backslash) @return type resolves as-is, not double-prefixed with the current namespace", () => {
    const { ast } = parseDocument(
      "file:///guard.php",
      [
        "<?php",
        "namespace Illuminate\\Contracts\\Auth;",
        "interface Guard {",
        "  /**",
        "   * @return \\Illuminate\\Contracts\\Auth\\Authenticatable|null",
        "   */",
        "  public function user();",
        "}",
      ].join("\n"),
    );
    const { symbols } = walk(ast);
    const user = symbols.find((s) => s.name === "user");
    expect(user?.returnType).toEqual({
      kind: "union",
      types: [{ kind: "class", name: "Illuminate\\Contracts\\Auth\\Authenticatable" }, { kind: "scalar", name: "null" }],
    });
  });

  describe("Fase 15: closureCalls", () => {
    it("captures each column-defining call inside a Schema::create closure, keeping only the innermost of each chain", () => {
      const { ast } = parseDocument(
        "file:///migration.php",
        `<?php
Schema::create('posts', function (Blueprint $table) {
    $table->string('title');
    $table->string('slug')->nullable();
    $table->integer('views_count')->default(0);
    $table->timestamps();
});
`,
      );
      const { closureCalls } = walk(ast);
      expect(closureCalls).toHaveLength(1);
      expect(closureCalls[0]).toEqual({
        outerCalleeName: "create",
        outerFirstArgument: "posts",
        innerCalls: [
          { methodName: "string", firstArgumentValue: "title" },
          { methodName: "string", firstArgumentValue: "slug" },
          { methodName: "integer", firstArgumentValue: "views_count" },
          { methodName: "timestamps", firstArgumentValue: undefined },
        ],
      });
    });

    it("does nothing for a call whose last argument isn't a closure, or whose first argument isn't a string literal", () => {
      const { ast } = parseDocument(
        "file:///test.php",
        "<?php\nfoo('bar', 5);\nSchema::create($dynamicName, function (Blueprint $table) {\n    $table->string('title');\n});\n",
      );
      const { closureCalls } = walk(ast);
      expect(closureCalls).toEqual([]);
    });

    it("ignores a closure with no parameters", () => {
      const { ast } = parseDocument("file:///test.php", "<?php\nSchema::create('posts', function () {\n    doSomething();\n});\n");
      const { closureCalls } = walk(ast);
      expect(closureCalls).toEqual([]);
    });
  });

  describe("Fase 15: chainedFirstArgumentValue", () => {
    it("captures the earlier chained call's first string argument on a ->name(...) call", () => {
      const { ast } = parseDocument("file:///routes.php", "<?php\nRoute::get('/posts/{id}', $handler)->name('posts.show');\n");
      const { references } = walk(ast);
      const nameArg = references.find((r) => r.kind === "string-argument" && r.callFunctionName === "name");
      expect(nameArg?.chainedFirstArgumentValue).toBe("/posts/{id}");
    });

    it("leaves it undefined for a plain (non-chained) call", () => {
      const { ast } = parseDocument("file:///test.php", "<?php\nroute('posts.show');\n");
      const { references } = walk(ast);
      const arg = references.find((r) => r.kind === "string-argument" && r.callFunctionName === "route");
      expect(arg?.chainedFirstArgumentValue).toBeUndefined();
    });
  });

  describe("constructor property promotion", () => {
    it("indexes a promoted constructor parameter as a real property symbol", () => {
      const { ast } = parseDocument(
        "file:///test.php",
        "<?php\nclass AddressController {\n  public function __construct(public readonly AddressService $service) {}\n}\n",
      );
      const { symbols } = walk(ast);

      const property = symbols.find((s) => s.kind === "property" && s.name === "service");
      expect(property?.containerName).toBe("AddressController");
      expect(property?.modifiers?.visibility).toBe("public");
      expect(property?.modifiers?.isReadonly).toBe(true);
      expect(property?.propertyType).toEqual({ kind: "class", name: "AddressService" });
    });

    it("indexes protected/private promoted parameters with the right visibility", () => {
      const { ast } = parseDocument(
        "file:///test.php",
        "<?php\nclass C {\n  public function __construct(protected int $count, private ?string $name) {}\n}\n",
      );
      const { symbols } = walk(ast);

      expect(symbols.find((s) => s.name === "count")?.modifiers?.visibility).toBe("protected");
      expect(symbols.find((s) => s.name === "name")?.modifiers?.visibility).toBe("private");
    });

    it("does not index a plain (non-promoted) constructor parameter as a property", () => {
      const { ast } = parseDocument("file:///test.php", "<?php\nclass C {\n  public function __construct(NotPromoted $x) {}\n}\n");
      const { symbols } = walk(ast);
      expect(symbols.find((s) => s.kind === "property")).toBeUndefined();
    });
  });
});
