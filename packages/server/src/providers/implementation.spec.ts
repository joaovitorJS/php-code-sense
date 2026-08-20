import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { CrossFileIndex } from "../indexer/crossFileIndex";
import { loadComposerAutoload } from "../indexer/composerAutoload";
import { indexWorkspace } from "../indexer/workspaceIndexer";
import { createImplementationHandler } from "./implementation";

const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));
const URI = "file:///test.php";

describe("createImplementationHandler", () => {
  it("returns undefined without a crossFileIndex", () => {
    const handler = createImplementationHandler(new SymbolIndex());
    expect(handler({ textDocument: { uri: URI }, position: { line: 0, character: 0 } })).toBeUndefined();
  });

  it("finds every class implementing an interface, from the interface's own declaration", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument(
        URI,
        "<?php\ninterface Shape {\n  public function area(): float;\n}\nclass Circle implements Shape {\n  public function area(): float { return 1.0; }\n}\nclass Square implements Shape {\n  public function area(): float { return 1.0; }\n}\n",
      ),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const handler = createImplementationHandler(index, crossFileIndex);

    // line 1 (0-based): "interface Shape {" — cursor on "Shape"
    const result = handler({ textDocument: { uri: URI }, position: { line: 1, character: 12 } });
    expect(result?.map((l) => l.uri)).toEqual([URI, URI]);
    expect(result).toHaveLength(2);
  });

  it("finds every override of an abstract method, from the method's own declaration", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument(
        URI,
        "<?php\nabstract class Base {\n  abstract public function run(): void;\n}\nclass Impl extends Base {\n  public function run(): void {}\n}\n",
      ),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const handler = createImplementationHandler(index, crossFileIndex);

    // line 2 (0-based): "  abstract public function run(): void;" — "run" spans characters 27-30.
    const result = handler({ textDocument: { uri: URI }, position: { line: 2, character: 28 } });
    expect(result).toHaveLength(1);
    expect(result?.[0]?.uri).toBe(URI);
  });

  it("returns [] when nothing implements/extends the target", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, "<?php\ninterface Lonely {}\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const handler = createImplementationHandler(index, crossFileIndex);

    const result = handler({ textDocument: { uri: URI }, position: { line: 1, character: 12 } });
    expect(result).toEqual([]);
  });

  it("against the real fixture: PostRepository is found as an implementation of the abstract BaseRepository::all()", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, loadComposerAutoload(FIXTURE_ROOT));
    const handler = createImplementationHandler(index, crossFileIndex);

    const baseUri = pathToFileURL(`${FIXTURE_ROOT}/app/Support/BaseRepository.php`).href;
    // line 10 (0-based): "    abstract public function all(): array;" — "all" spans characters 29-32.
    const result = handler({ textDocument: { uri: baseUri }, position: { line: 10, character: 30 } });

    const postRepositoryUri = pathToFileURL(`${FIXTURE_ROOT}/app/Support/PostRepository.php`).href;
    expect(result?.some((l) => l.uri === postRepositoryUri)).toBe(true);
  });
});
