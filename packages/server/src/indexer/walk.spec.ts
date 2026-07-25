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
});
