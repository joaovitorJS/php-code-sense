import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createSelectionRangeHandler } from "./selectionRange";

const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));
const URI = "file:///test.php";

function flattenParents(range: { range: unknown; parent?: { range: unknown; parent?: unknown } } | undefined): unknown[] {
  const out: unknown[] = [];
  let current = range;
  while (current) {
    out.push(current.range);
    current = current.parent as typeof current;
  }
  return out;
}

describe("createSelectionRangeHandler", () => {
  it("falls back to a zero-width range at the position when the document text isn't available", () => {
    const handler = createSelectionRangeHandler(() => undefined);
    const result = handler({ textDocument: { uri: URI }, positions: [{ line: 3, character: 5 }] });
    expect(result).toEqual([{ range: { start: { line: 3, character: 5 }, end: { line: 3, character: 5 } } }]);
  });

  it("expands from the innermost node outward: a variable inside a call inside a return inside a function inside a class", () => {
    const text = "<?php\nclass Post {\n  public function title() {\n    return strtoupper($this->name);\n  }\n}\n";
    const handler = createSelectionRangeHandler(() => text);

    // line 3 (0-based): "    return strtoupper($this->name);" — cursor on "name" inside `$this->name`.
    const nameColumn = text.split("\n")[3].indexOf("name");
    const [result] = handler({ textDocument: { uri: URI }, positions: [{ line: 3, character: nameColumn }] });

    const chain = flattenParents(result);
    // The chain must grow strictly outward (each step's range at least as wide as the previous).
    expect(chain.length).toBeGreaterThan(3);
    for (let i = 1; i < chain.length; i++) {
      const prev = chain[i - 1] as { start: { line: number; character: number }; end: { line: number; character: number } };
      const curr = chain[i] as typeof prev;
      const prevSize = (prev.end.line - prev.start.line) * 1000 + (prev.end.character - prev.start.character);
      const currSize = (curr.end.line - curr.start.line) * 1000 + (curr.end.character - curr.start.character);
      expect(currSize).toBeGreaterThanOrEqual(prevSize);
    }
    // The outermost range in the chain must be the whole program.
    const outermost = chain[chain.length - 1] as { start: { line: number }; end: { line: number } };
    expect(outermost.start.line).toBe(0);
    expect(outermost.end.line).toBeGreaterThanOrEqual(5);
  });

  it("collapses consecutive ancestors with an identical range into a single step", () => {
    // `foo();` as a lone statement: the `expressionstatement` wrapping the `call` shares its exact span.
    const text = "<?php\nfoo();\n";
    const handler = createSelectionRangeHandler(() => text);
    const [result] = handler({ textDocument: { uri: URI }, positions: [{ line: 1, character: 1 }] });

    const chain = flattenParents(result) as Array<{ start: { line: number; character: number }; end: { line: number; character: number } }>;
    const seen = new Set(chain.map((r) => JSON.stringify(r)));
    expect(seen.size).toBe(chain.length); // no two consecutive entries collapsed to the same JSON = no duplicates survived
  });

  it("returns one SelectionRange per requested position, in the same order", () => {
    const text = "<?php\n$a = 1;\n$b = 2;\n";
    const handler = createSelectionRangeHandler(() => text);
    const result = handler({
      textDocument: { uri: URI },
      positions: [
        { line: 1, character: 1 },
        { line: 2, character: 1 },
      ],
    });
    expect(result).toHaveLength(2);
    expect(result[0]?.range.start.line).toBe(1);
    expect(result[1]?.range.start.line).toBe(2);
  });

  it("against the real fixture: expands from inside Post.php's $fillable array literal outward to the class", () => {
    const filePath = `${FIXTURE_ROOT}/app/Models/Post.php`;
    const text = readFileSync(filePath, "utf8");
    const handler = createSelectionRangeHandler(() => text);

    const lines = text.split("\n");
    const titleLine = lines.findIndex((line) => line.includes("'title'"));
    const character = lines[titleLine].indexOf("title");
    const [result] = handler({ textDocument: { uri: "file:///Post.php" }, positions: [{ line: titleLine, character }] });

    const chain = flattenParents(result) as Array<{ start: { line: number }; end: { line: number } }>;
    expect(chain.length).toBeGreaterThan(1);
    const classRange = chain.find((r, i) => i === chain.length - 1);
    expect(classRange?.start.line).toBe(0);
  });
});
