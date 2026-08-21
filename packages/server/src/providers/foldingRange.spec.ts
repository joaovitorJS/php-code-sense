import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createFoldingRangeHandler } from "./foldingRange";

const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));
const URI = "file:///test.php";

describe("createFoldingRangeHandler", () => {
  it("returns [] when the document text isn't available", () => {
    const handler = createFoldingRangeHandler(() => undefined);
    expect(handler({ textDocument: { uri: URI } })).toEqual([]);
  });

  it("folds a class and its method's body as two separate ranges", () => {
    const text = "<?php\nclass Foo {\n  public function bar() {\n    return 1;\n  }\n}\n";
    const handler = createFoldingRangeHandler(() => text);
    const result = handler({ textDocument: { uri: URI } });

    expect(result).toContainEqual({ startLine: 1, endLine: 5 }); // the class
    expect(result).toContainEqual({ startLine: 2, endLine: 4 }); // the method body
    expect(result).toHaveLength(2);
  });

  it("folds each branch of an if/elseif/else independently", () => {
    const text = [
      "<?php",
      "if (true) {",
      "  echo 1;",
      "} elseif (false) {",
      "  echo 2;",
      "} else {",
      "  echo 3;",
      "}",
    ].join("\n");
    const handler = createFoldingRangeHandler(() => text);
    const result = handler({ textDocument: { uri: URI } });

    // note: "} elseif (false) {" is one line combining the previous branch's closing
    // brace with the next branch's opening one, so consecutive ranges share that line.
    expect(result).toContainEqual({ startLine: 1, endLine: 3 }); // if body
    expect(result).toContainEqual({ startLine: 3, endLine: 5 }); // elseif body
    expect(result).toContainEqual({ startLine: 5, endLine: 7 }); // else body
  });

  it("folds a multi-line array literal", () => {
    const text = "<?php\n$x = [\n  1,\n  2,\n];\n";
    const handler = createFoldingRangeHandler(() => text);
    const result = handler({ textDocument: { uri: URI } });

    expect(result).toContainEqual({ startLine: 1, endLine: 4 });
  });

  it("folds a multi-line docblock with kind Comment", () => {
    const text = "<?php\n/**\n * Hello\n */\nfunction foo() {}\n";
    const handler = createFoldingRangeHandler(() => text);
    const result = handler({ textDocument: { uri: URI } });

    expect(result).toContainEqual({ startLine: 1, endLine: 3, kind: "comment" });
  });

  it("folds a standalone multi-line /* */ comment (not just docblocks), same kind", () => {
    const text = "<?php\n/*\n * Not a docblock\n */\n$x = 1;\n";
    const handler = createFoldingRangeHandler(() => text);
    const result = handler({ textDocument: { uri: URI } });

    expect(result).toContainEqual({ startLine: 1, endLine: 3, kind: "comment" });
  });

  it("doesn't fold single-line constructs (empty class, single-line array, single-line docblock)", () => {
    const text = "<?php\n/** oi */\nclass Foo {}\n$x = [1, 2];\n";
    const handler = createFoldingRangeHandler(() => text);
    const result = handler({ textDocument: { uri: URI } });

    expect(result).toEqual([]);
  });

  it("accepted gap: a switch case's own body block starts one line after the 'case X:' line itself", () => {
    const text = ["<?php", "switch ($x) {", "  case 1:", "    echo 1;", "    break;", "}"].join("\n");
    const handler = createFoldingRangeHandler(() => text);
    const result = handler({ textDocument: { uri: URI } });

    // the switch's own block (lines 1-5) folds normally...
    expect(result).toContainEqual({ startLine: 1, endLine: 5 });
    // ...but the case's own body starts at line 3 ("echo 1;"), not line 2 ("case 1:")
    expect(result).toContainEqual({ startLine: 3, endLine: 4 });
    expect(result.some((r) => r.startLine === 2)).toBe(false);
  });

  it("against the real fixture: folds Post.php's class, docblock, $fillable array, and both method bodies", () => {
    const text = readFileSync(`${FIXTURE_ROOT}/app/Models/Post.php`, "utf8");
    const handler = createFoldingRangeHandler(() => text);
    const result = handler({ textDocument: { uri: "file:///Post.php" } });

    expect(result).toContainEqual({ startLine: 12, endLine: 28 }); // class Post
    expect(result).toContainEqual({ startLine: 6, endLine: 11, kind: "comment" }); // the class's own docblock
    expect(result).toContainEqual({ startLine: 15, endLine: 18 }); // $fillable array literal
    expect(result).toContainEqual({ startLine: 21, endLine: 22 }); // publish()'s body
    expect(result).toContainEqual({ startLine: 25, endLine: 27 }); // comments()'s body
  });
});
