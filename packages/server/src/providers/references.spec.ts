import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { indexWorkspace } from "../indexer/workspaceIndexer";
import { createReferencesHandler } from "./references";

// CLAUDE.md rule 4: every new language feature needs a test running against
// at least one fixture in fixtures/.
const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));

const MODEL_URI = "file:///models/post.php";
const CONTROLLER_A_URI = "file:///controllers/a.php";
const CONTROLLER_B_URI = "file:///controllers/b.php";

function buildIndex(): SymbolIndex {
  const index = new SymbolIndex();
  index.indexDocument(parseDocument(MODEL_URI, "<?php\nnamespace App\\Models;\nclass Post {}\n"));
  index.indexDocument(
    parseDocument(
      CONTROLLER_A_URI,
      "<?php\nnamespace App\\Http\\Controllers;\nuse App\\Models\\Post;\nclass A {\n    public function f() {\n        return new Post();\n    }\n}\n",
    ),
  );
  index.indexDocument(
    parseDocument(
      CONTROLLER_B_URI,
      "<?php\nnamespace App\\Http\\Controllers;\nuse App\\Models\\Post;\nclass B {\n    public function g() {\n        return Post::find(1);\n    }\n}\n",
    ),
  );
  return index;
}

describe("createReferencesHandler", () => {
  it("finds references to a class across multiple files, starting from a reference site", () => {
    const handler = createReferencesHandler(buildIndex());
    // line 5 (0-based) of controller A: "        return new Post();" — cursor on "Post"
    const result = handler({
      textDocument: { uri: CONTROLLER_A_URI },
      position: { line: 5, character: 20 },
      context: { includeDeclaration: false },
    });

    // 2 sites per controller now: the `use App\Models\Post;` import line plus the code usage.
    expect(result).toHaveLength(4);
    expect(new Set(result?.map((l) => l.uri))).toEqual(new Set([CONTROLLER_A_URI, CONTROLLER_B_URI]));
  });

  it("finds references starting from the declaration itself", () => {
    const handler = createReferencesHandler(buildIndex());
    // line 2 (0-based) of the model file: "class Post {}" — cursor on "Post"
    const result = handler({
      textDocument: { uri: MODEL_URI },
      position: { line: 2, character: 7 },
      context: { includeDeclaration: false },
    });

    expect(result).toHaveLength(4);
  });

  it("includes the declaration when includeDeclaration is true", () => {
    const handler = createReferencesHandler(buildIndex());
    const result = handler({
      textDocument: { uri: CONTROLLER_A_URI },
      position: { line: 5, character: 20 },
      context: { includeDeclaration: true },
    });

    expect(result).toHaveLength(5);
    expect(result?.some((l) => l.uri === MODEL_URI)).toBe(true);
  });

  it("returns undefined when nothing is under the cursor", () => {
    const handler = createReferencesHandler(buildIndex());
    const result = handler({
      textDocument: { uri: CONTROLLER_A_URI },
      position: { line: 0, character: 0 },
      context: { includeDeclaration: false },
    });
    expect(result).toBeUndefined();
  });
});

describe("createReferencesHandler against fixtures/minimal-laravel-app", () => {
  it("finds Post referenced from two different controllers", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const handler = createReferencesHandler(index);

    const postControllerUri = pathToFileURL(`${FIXTURE_ROOT}/app/Http/Controllers/PostController.php`).href;
    // line 10 (0-based): "        return Post::find($id);" — cursor on "Post"
    const result = handler({
      textDocument: { uri: postControllerUri },
      position: { line: 10, character: 16 },
      context: { includeDeclaration: true },
    });

    const commentControllerUri = pathToFileURL(`${FIXTURE_ROOT}/app/Http/Controllers/CommentController.php`).href;
    const postModelUri = pathToFileURL(`${FIXTURE_ROOT}/app/Models/Post.php`).href;
    // Fase 3.2's fixture (PostRepository.php) also calls Post::all() — one more legitimate reference site.
    const postRepositoryUri = pathToFileURL(`${FIXTURE_ROOT}/app/Support/PostRepository.php`).href;
    // Fase 10.1's fixture (Comment.php) references Post::class in its belongsTo(Post::class) relation.
    const commentModelUri = pathToFileURL(`${FIXTURE_ROOT}/app/Models/Comment.php`).href;

    // Tally by file rather than assert an exact ordered list — PostController.php
    // itself gains more Post:: reference sites as later sub-fases add fixture methods.
    const uris = result?.map((l) => l.uri) ?? [];
    expect(new Set(uris)).toEqual(new Set([commentControllerUri, postControllerUri, postModelUri, postRepositoryUri, commentModelUri]));
    expect(uris.filter((u) => u === postControllerUri).length).toBeGreaterThanOrEqual(1);
  });
});
