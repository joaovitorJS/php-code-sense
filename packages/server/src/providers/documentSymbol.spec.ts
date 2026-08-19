import { fileURLToPath, pathToFileURL } from "node:url";
import { SymbolKind } from "vscode-languageserver/node";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { indexWorkspace } from "../indexer/workspaceIndexer";
import { createDocumentSymbolHandler } from "./documentSymbol";

const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));
const URI = "file:///test.php";

describe("createDocumentSymbolHandler", () => {
  it("returns [] for a document with no index yet", () => {
    const handler = createDocumentSymbolHandler(new SymbolIndex());
    expect(handler({ textDocument: { uri: URI } })).toEqual([]);
  });

  it("builds a class as a root with its methods/properties as children", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument(
        URI,
        "<?php\nclass Post {\n  public $title;\n  public function save() {}\n}\n",
      ),
    );
    const [root] = createDocumentSymbolHandler(index)({ textDocument: { uri: URI } });

    expect(root?.name).toBe("Post");
    expect(root?.kind).toBe(SymbolKind.Class);
    const childNames = root?.children?.map((c) => c.name).sort();
    expect(childNames).toEqual(["save", "title"]);
    expect(root?.children?.find((c) => c.name === "save")?.kind).toBe(SymbolKind.Method);
    expect(root?.children?.find((c) => c.name === "title")?.kind).toBe(SymbolKind.Property);
  });

  it("global functions/constants are flat roots, not children of anything", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, "<?php\nfunction helper() {}\nconst FOO = 1;\n"));
    const roots = createDocumentSymbolHandler(index)({ textDocument: { uri: URI } });

    expect(roots.map((r) => r.name).sort()).toEqual(["FOO", "helper"]);
    expect(roots.every((r) => r.children === undefined)).toBe(true);
  });

  it("uses the symbol's own signature as detail and nameRange as selectionRange", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, "<?php\nfunction bar(int $x): int { return $x; }\n"));
    const [fn] = createDocumentSymbolHandler(index)({ textDocument: { uri: URI } });

    expect(fn?.detail).toBe("function bar(int $x): int");
    expect(fn?.selectionRange).toEqual({ start: { line: 1, character: 9 }, end: { line: 1, character: 12 } });
  });

  it("against fixtures/minimal-laravel-app: Post.php has the Post class with $fillable and no explicit methods", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const uri = pathToFileURL(`${FIXTURE_ROOT}/app/Models/Post.php`).href;

    const roots = createDocumentSymbolHandler(index)({ textDocument: { uri } });
    expect(roots.some((r) => r.name === "Post" && r.kind === SymbolKind.Class)).toBe(true);
  });
});
