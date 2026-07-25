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
});
