import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { CrossFileIndex } from "../indexer/crossFileIndex";
import { loadComposerAutoload } from "../indexer/composerAutoload";
import { indexWorkspace } from "../indexer/workspaceIndexer";
import { createDeclarationHandler } from "./declaration";
import { createDefinitionHandler } from "./definition";

// CLAUDE.md rule 4: every new language feature needs a test running against
// at least one fixture in fixtures/.
const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));
const URI = "file:///test.php";

describe("createDeclarationHandler", () => {
  it("jumps to a variable's first assignment, not its most recent one", () => {
    const text = "<?php\nfunction run() {\n  $x = 1;\n  $x = 2;\n  echo $x;\n}\n";
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, text));
    const handler = createDeclarationHandler(index);

    // line 4 (0-based): "  echo $x;" — cursor on "$x"
    const result = handler({ textDocument: { uri: URI }, position: { line: 4, character: 8 } });
    expect(result).toEqual({ uri: URI, range: { start: { line: 2, character: 2 }, end: { line: 2, character: 4 } } });
  });

  it("scopes a variable's declaration to its own enclosing function, not a same-named one elsewhere", () => {
    const text = "<?php\nfunction a() {\n  $x = 1;\n  echo $x;\n}\nfunction b() {\n  $x = 2;\n  echo $x;\n}\n";
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, text));
    const handler = createDeclarationHandler(index);

    // line 7 (0-based): "  echo $x;" inside b() — cursor on "$x"
    const result = handler({ textDocument: { uri: URI }, position: { line: 7, character: 8 } });
    expect(result).toEqual({ uri: URI, range: { start: { line: 6, character: 2 }, end: { line: 6, character: 4 } } });
  });

  it("returns undefined for a variable that's never assigned (only a parameter) — accepted gap", () => {
    const text = "<?php\nfunction run($x) {\n  echo $x;\n}\n";
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, text));
    const handler = createDeclarationHandler(index);

    const result = handler({ textDocument: { uri: URI }, position: { line: 2, character: 8 } });
    expect(result).toBeUndefined();
  });

  it("delegates to definition.ts's own resolution for a non-variable reference (PHP has no separate declaration site)", () => {
    const text = "<?php\nclass Foo {}\nnew Foo();\n";
    const index = new SymbolIndex();
    index.indexDocument(parseDocument(URI, text));
    const declarationHandler = createDeclarationHandler(index);
    const definitionHandler = createDefinitionHandler(index);

    // line 2 (0-based): "new Foo();" — cursor on "Foo"
    const params = { textDocument: { uri: URI }, position: { line: 2, character: 5 } };
    const declarationResult = declarationHandler(params);
    const definitionResult = definitionHandler(params);

    expect(declarationResult).toEqual(definitionResult);
    expect(declarationResult).toEqual({ uri: URI, range: { start: { line: 1, character: 6 }, end: { line: 1, character: 9 } } });
  });

  it("against the real fixture: jumps from any $post occurrence in findAndReturn() to its own assignment, not to Post's class declaration", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, loadComposerAutoload(FIXTURE_ROOT));
    const handler = createDeclarationHandler(index, crossFileIndex);

    const controllerUri = pathToFileURL(`${FIXTURE_ROOT}/app/Http/Controllers/PostController.php`).href;

    // line 16 (0-based): "        $post->publish();" — cursor on "$post"
    const result = handler({ textDocument: { uri: controllerUri }, position: { line: 16, character: 10 } });
    expect(result).toEqual({
      uri: controllerUri,
      range: { start: { line: 15, character: 8 }, end: { line: 15, character: 13 } },
    });
  });
});
