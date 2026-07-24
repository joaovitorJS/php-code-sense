import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { createDefinitionHandler } from "./definition";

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
});
