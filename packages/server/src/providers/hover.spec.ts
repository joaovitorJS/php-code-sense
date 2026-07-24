import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { createHoverHandler } from "./hover";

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

describe("createHoverHandler", () => {
  it("shows the declaration's signature when hovering a call-site", () => {
    const handler = createHoverHandler(buildIndex());
    const result = handler({ textDocument: { uri: URI }, position: { line: 6, character: 12 } });

    expect(result?.contents).toEqual({
      kind: "markdown",
      value: "```php\nfunction bar(int $x): int\n```",
    });
  });

  it("shows the signature when hovering the declaration itself", () => {
    const handler = createHoverHandler(buildIndex());
    const result = handler({ textDocument: { uri: URI }, position: { line: 1, character: 10 } });

    expect(result?.contents).toEqual({
      kind: "markdown",
      value: "```php\nfunction bar(int $x): int\n```",
    });
  });

  it("returns undefined when nothing is under the cursor", () => {
    const handler = createHoverHandler(buildIndex());
    const result = handler({ textDocument: { uri: URI }, position: { line: 3, character: 0 } });
    expect(result).toBeUndefined();
  });
});
