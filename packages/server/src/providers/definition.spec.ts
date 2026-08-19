import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { CrossFileIndex } from "../indexer/crossFileIndex";
import { loadComposerAutoload } from "../indexer/composerAutoload";
import { indexWorkspace } from "../indexer/workspaceIndexer";
import { createDefinitionHandler } from "./definition";

// CLAUDE.md rule 4: every new language feature needs a test running against
// at least one fixture in fixtures/.
const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));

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

  it("resolves a cross-file reference through a use import", () => {
    const index = new SymbolIndex();
    const modelUri = "file:///models/post.php";
    const controllerUri = "file:///controllers/post_controller.php";

    index.indexDocument(parseDocument(modelUri, "<?php\nnamespace App\\Models;\nclass Post {}\n"));
    index.indexDocument(
      parseDocument(
        controllerUri,
        "<?php\nnamespace App\\Http\\Controllers;\nuse App\\Models\\Post;\nclass C {\n    public function f() {\n        return new Post();\n    }\n}\n",
      ),
    );

    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const handler = createDefinitionHandler(index, crossFileIndex);
    // line 5 (0-based): "        return new Post();" — cursor on "Post"
    const result = handler({ textDocument: { uri: controllerUri }, position: { line: 5, character: 20 } });

    expect(result?.uri).toBe(modelUri);
  });

  it("resolves a cross-file reference against the real fixture", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, autoload);
    const handler = createDefinitionHandler(index, crossFileIndex);

    const controllerUri = pathToFileURL(`${FIXTURE_ROOT}/app/Http/Controllers/PostController.php`).href;
    // line 10 (0-based): "        return Post::find($id);" — cursor on "Post"
    const result = handler({ textDocument: { uri: controllerUri }, position: { line: 10, character: 16 } });

    const postUri = pathToFileURL(`${FIXTURE_ROOT}/app/Models/Post.php`).href;
    expect(result?.uri).toBe(postUri);
  });

  it("resolves `parent::` to the base class declared in a different file", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, autoload);
    const handler = createDefinitionHandler(index, crossFileIndex);

    const postRepositoryUri = pathToFileURL(`${FIXTURE_ROOT}/app/Support/PostRepository.php`).href;
    // line 10 (0-based): "        parent::__construct();" — cursor on "parent"
    const result = handler({ textDocument: { uri: postRepositoryUri }, position: { line: 10, character: 10 } });

    const baseRepositoryUri = pathToFileURL(`${FIXTURE_ROOT}/app/Support/BaseRepository.php`).href;
    expect(result?.uri).toBe(baseRepositoryUri);
  });

  it("resolves `new static()` back to its own declaring class", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, autoload);
    const handler = createDefinitionHandler(index, crossFileIndex);

    const postRepositoryUri = pathToFileURL(`${FIXTURE_ROOT}/app/Support/PostRepository.php`).href;
    // line 20 (0-based): "        return new static();" — cursor on "static"
    const result = handler({ textDocument: { uri: postRepositoryUri }, position: { line: 20, character: 20 } });

    expect(result?.uri).toBe(postRepositoryUri);
  });
});
