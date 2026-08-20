import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { CrossFileIndex } from "../indexer/crossFileIndex";
import { loadComposerAutoload } from "../indexer/composerAutoload";
import { indexWorkspace } from "../indexer/workspaceIndexer";
import { createCodeLensHandler } from "./codeLens";

const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));
const URI = "file:///test.php";

describe("createCodeLensHandler", () => {
  it("returns [] for a document with no index yet", () => {
    const handler = createCodeLensHandler(new SymbolIndex());
    expect(handler({ textDocument: { uri: URI } })).toEqual([]);
  });

  it("shows a reference count on a class declaration, counting usages from other files but not the declaration itself", () => {
    const modelUri = "file:///post.php";
    const controllerUri = "file:///controller.php";
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(modelUri, "<?php\nclass Post {}\n"));
    index.indexDocument(parseDocument(controllerUri, "<?php\n$a = new Post();\n$b = new Post();\n"));

    const lenses = createCodeLensHandler(index)({ textDocument: { uri: modelUri } });
    const lens = lenses.find((l) => l.range.start.line === 1);
    expect(lens?.command?.title).toBe("2 referências");
  });

  it("shows a reference count on a function declaration", () => {
    const uri = "file:///fn.php";
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(uri, "<?php\nfunction helper() {}\nhelper();\n"));

    const [lens] = createCodeLensHandler(index)({ textDocument: { uri } });
    expect(lens?.command?.title).toBe("1 referência");
  });

  it("shows an override indicator on a method that overrides an ancestor's method of the same name", () => {
    const uri = "file:///hierarchy.php";
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument(uri, "<?php\nclass Base {\n  public function run() {}\n}\nclass Derived extends Base {\n  public function run() {}\n}\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const lenses = createCodeLensHandler(index, crossFileIndex)({ textDocument: { uri } });
    const overrideLens = lenses.find((l) => l.command?.title.includes("sobrescreve"));
    expect(overrideLens?.command?.title).toBe("◆ sobrescreve Base::run()");
  });

  it("doesn't show an override indicator for a method that doesn't exist on any ancestor", () => {
    const uri = "file:///hierarchy2.php";
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(uri, "<?php\nclass Base {}\nclass Derived extends Base {\n  public function ownMethod() {}\n}\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const lenses = createCodeLensHandler(index, crossFileIndex)({ textDocument: { uri } });
    expect(lenses.some((l) => l.command?.title.includes("sobrescreve"))).toBe(false);
  });

  it("against the real fixture: PostRepository::all() overrides the abstract BaseRepository::all()", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, loadComposerAutoload(FIXTURE_ROOT));
    const uri = pathToFileURL(`${FIXTURE_ROOT}/app/Support/PostRepository.php`).href;

    const lenses = createCodeLensHandler(index, crossFileIndex)({ textDocument: { uri } });
    expect(lenses.some((l) => l.command?.title === "◆ sobrescreve BaseRepository::all()")).toBe(true);
  });
});
