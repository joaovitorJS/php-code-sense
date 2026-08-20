import { fileURLToPath, pathToFileURL } from "node:url";
import { InlayHintKind } from "vscode-languageserver/node";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { CrossFileIndex } from "../indexer/crossFileIndex";
import { loadComposerAutoload } from "../indexer/composerAutoload";
import { indexWorkspace } from "../indexer/workspaceIndexer";
import { createInlayHintHandler } from "./inlayHint";

const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));
const URI = "file:///test.php";
const WHOLE_FILE = { start: { line: 0, character: 0 }, end: { line: 999, character: 0 } };

describe("createInlayHintHandler", () => {
  it("returns [] without a crossFileIndex", () => {
    const handler = createInlayHintHandler(new SymbolIndex());
    expect(handler({ textDocument: { uri: URI }, range: WHOLE_FILE })).toEqual([]);
  });

  it("shows a variable's inferred type right after its own name, not at the end of the statement", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, "<?php\nfunction helper(): string { return 'x'; }\n$name = helper();\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const hints = createInlayHintHandler(index, crossFileIndex)({ textDocument: { uri: URI }, range: WHOLE_FILE });
    const hint = hints.find((h) => h.kind === InlayHintKind.Type);
    // line 2 (0-based): "$name = helper();" — "$name" spans characters 0-5.
    expect(hint).toEqual({ position: { line: 2, character: 5 }, label: ": string", kind: InlayHintKind.Type });
  });

  it("skips the type hint for a `new X()` assignment — the type is already visible", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, "<?php\nclass Post {}\n$post = new Post();\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const hints = createInlayHintHandler(index, crossFileIndex)({ textDocument: { uri: URI }, range: WHOLE_FILE });
    expect(hints.some((h) => h.kind === InlayHintKind.Type)).toBe(false);
  });

  it("shows a parameter-name hint before each call argument", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, "<?php\nfunction greet(string $name, int $times) {}\ngreet('Ana', 3);\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const hints = createInlayHintHandler(index, crossFileIndex)({ textDocument: { uri: URI }, range: WHOLE_FILE });
    const paramHints = hints.filter((h) => h.kind === InlayHintKind.Parameter);
    expect(paramHints.map((h) => h.label)).toEqual(["name:", "times:"]);
  });

  it("only returns hints inside the requested range", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, "<?php\nclass Post {}\nfunction helper(): string { return 'x'; }\n$a = helper();\n$b = helper();\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const narrowRange = { start: { line: 3, character: 0 }, end: { line: 3, character: 999 } };
    const hints = createInlayHintHandler(index, crossFileIndex)({ textDocument: { uri: URI }, range: narrowRange });
    expect(hints).toHaveLength(1);
    expect(hints[0]?.position.line).toBe(3);
  });

  it("against the real fixture: `$post = Post::find($id)` shows a type hint resolved via Post's docblock @method", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, loadComposerAutoload(FIXTURE_ROOT));
    const uri = pathToFileURL(`${FIXTURE_ROOT}/app/Http/Controllers/PostController.php`).href;

    const hints = createInlayHintHandler(index, crossFileIndex)({ textDocument: { uri }, range: WHOLE_FILE });
    expect(hints.some((h) => h.kind === InlayHintKind.Type && h.label === ": App\\Models\\Post")).toBe(true);
  });
});
