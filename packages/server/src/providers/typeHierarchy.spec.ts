import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { CrossFileIndex } from "../indexer/crossFileIndex";
import { loadComposerAutoload } from "../indexer/composerAutoload";
import { indexWorkspace } from "../indexer/workspaceIndexer";
import { createPrepareTypeHierarchyHandler, createSubtypesHandler, createSupertypesHandler } from "./typeHierarchy";

const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));
const URI = "file:///test.php";

const HIERARCHY_SOURCE = [
  "<?php",
  "interface Shape {}",
  "trait Loggable {}",
  "class Circle implements Shape {",
  "  use Loggable;",
  "}",
  "class SuperCircle extends Circle {}",
].join("\n");

describe("createPrepareTypeHierarchyHandler", () => {
  it("resolves the item from a reference, not just the declaration", () => {
    const text = "<?php\nclass Circle {}\nnew Circle();\n";
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, text));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const handler = createPrepareTypeHierarchyHandler(index, crossFileIndex);

    // line 2 (0-based): "new Circle();" — cursor on "Circle"
    const result = handler({ textDocument: { uri: URI }, position: { line: 2, character: 6 } });
    expect(result).toHaveLength(1);
    expect(result?.[0]).toMatchObject({
      name: "Circle",
      uri: URI,
      selectionRange: { start: { line: 1, character: 6 }, end: { line: 1, character: 12 } },
    });
  });

  it("returns null outside any classlike", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, "<?php\n// just a comment\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const handler = createPrepareTypeHierarchyHandler(index, crossFileIndex);

    expect(handler({ textDocument: { uri: URI }, position: { line: 1, character: 5 } })).toBeNull();
  });

  it("returns null without a crossFileIndex", () => {
    const handler = createPrepareTypeHierarchyHandler(new SymbolIndex());
    expect(handler({ textDocument: { uri: URI }, position: { line: 0, character: 0 } })).toBeNull();
  });
});

describe("createSupertypesHandler / createSubtypesHandler", () => {
  it("supertypes are direct only (not transitive), and never include a used trait", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, HIERARCHY_SOURCE));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const prepare = createPrepareTypeHierarchyHandler(index, crossFileIndex);
    const supertypes = createSupertypesHandler(index, crossFileIndex);

    // line 3 (0-based): "class Circle implements Shape {" — cursor on "Circle"
    const [circle] = prepare({ textDocument: { uri: URI }, position: { line: 3, character: 8 } })!;
    const circleSupertypes = supertypes({ item: circle! });
    expect(circleSupertypes?.map((i) => i.name)).toEqual(["Shape"]); // not "Loggable"

    // line 6 (0-based): "class SuperCircle extends Circle {}" — cursor on "SuperCircle"
    const [superCircle] = prepare({ textDocument: { uri: URI }, position: { line: 6, character: 10 } })!;
    const superCircleSupertypes = supertypes({ item: superCircle! });
    expect(superCircleSupertypes?.map((i) => i.name)).toEqual(["Circle"]); // not "Shape" — that's 2 levels up
  });

  it("subtypes are direct only (not transitive)", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, HIERARCHY_SOURCE));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const prepare = createPrepareTypeHierarchyHandler(index, crossFileIndex);
    const subtypes = createSubtypesHandler(index);

    // line 1 (0-based): "interface Shape {}" — cursor on "Shape"
    const [shape] = prepare({ textDocument: { uri: URI }, position: { line: 1, character: 12 } })!;
    expect(subtypes({ item: shape! })?.map((i) => i.name)).toEqual(["Circle"]); // not "SuperCircle"

    // line 3 (0-based): "class Circle implements Shape {" — cursor on "Circle"
    const [circle] = prepare({ textDocument: { uri: URI }, position: { line: 3, character: 8 } })!;
    expect(subtypes({ item: circle! })?.map((i) => i.name)).toEqual(["SuperCircle"]);
  });

  it("returns [] when nothing is a direct ancestor/descendant", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, "<?php\nclass Lonely {}\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const prepare = createPrepareTypeHierarchyHandler(index, crossFileIndex);

    const [lonely] = prepare({ textDocument: { uri: URI }, position: { line: 1, character: 8 } })!;
    expect(createSupertypesHandler(index, crossFileIndex)({ item: lonely! })).toEqual([]);
    expect(createSubtypesHandler(index)({ item: lonely! })).toEqual([]);
  });

  it("against the real fixture: App\\Support\\PostRepository <-> App\\Support\\BaseRepository", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, loadComposerAutoload(FIXTURE_ROOT));
    const prepare = createPrepareTypeHierarchyHandler(index, crossFileIndex);

    const postRepositoryUri = pathToFileURL(`${FIXTURE_ROOT}/app/Support/PostRepository.php`).href;
    const baseRepositoryUri = pathToFileURL(`${FIXTURE_ROOT}/app/Support/BaseRepository.php`).href;

    const postText = index.getFileIndex(postRepositoryUri);
    const declLine = postText?.symbols.find((s) => s.name === "PostRepository")?.nameRange.start.line ?? 0;
    const declChar = (postText?.symbols.find((s) => s.name === "PostRepository")?.nameRange.start.character ?? 0) + 1;

    const [postRepository] = prepare({ textDocument: { uri: postRepositoryUri }, position: { line: declLine, character: declChar } })!;
    const supertypes = createSupertypesHandler(index, crossFileIndex)({ item: postRepository! });
    expect(supertypes?.some((i) => i.uri === baseRepositoryUri && i.name === "BaseRepository")).toBe(true);

    const subtypes = createSubtypesHandler(index)({ item: supertypes!.find((i) => i.name === "BaseRepository")! });
    expect(subtypes?.some((i) => i.uri === postRepositoryUri && i.name === "PostRepository")).toBe(true);
  });
});
