import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { CrossFileIndex } from "../indexer/crossFileIndex";
import { loadComposerAutoload } from "../indexer/composerAutoload";
import { indexWorkspace } from "../indexer/workspaceIndexer";
import { abstractMethodDiagnostics, referenceDiagnostics } from "./diagnostics";
import { createCodeActionHandler } from "./codeActions";

// CLAUDE.md rule 4: every new language feature needs a test running against
// at least one fixture in fixtures/.
const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));

describe("createCodeActionHandler", () => {
  it("offers to create the missing method, inserting it right before the class's closing brace", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    index.indexDocument(
      parseDocument(uri, "<?php\nclass Post {\n  public function existing() {}\n}\n$post = new Post();\n$post->missing();\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const diagnostics = referenceDiagnostics(index, crossFileIndex, index.getFileIndex(uri)!);
    const missing = diagnostics.find((d) => d.message.includes("missing"));
    expect(missing).toBeDefined();

    const actions = createCodeActionHandler(index)({
      textDocument: { uri },
      range: missing!.range,
      context: { diagnostics: [missing!] },
    });

    expect(actions).toHaveLength(1);
    expect(actions[0]?.title).toContain("missing");
    const edit = actions[0]?.edit?.changes?.[uri]?.[0];
    // line 3 (0-based) is the class's own closing "}"
    expect(edit?.range.start.line).toBe(3);
    expect(edit?.newText).toContain("public function missing()");
  });

  it("returns nothing for a diagnostic that isn't a missing-method one", () => {
    const index = new SymbolIndex();
    const actions = createCodeActionHandler(index)({
      textDocument: { uri: "file:///a.php" },
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
      context: {
        diagnostics: [
          {
            message: "Classe não encontrada",
            range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
            source: "php-code-sense",
          },
        ],
      },
    });
    expect(actions).toEqual([]);
  });

  it("against the real fixture: offers to create a missing method on PostRepository", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, autoload);

    const uri = "file:///scratch.php";
    index.indexDocument(
      parseDocument(
        uri,
        "<?php\nnamespace App\\Http\\Controllers;\nuse App\\Support\\PostRepository;\n$repo = new PostRepository();\n$repo->totallyMissing();\n",
      ),
    );

    const diagnostics = referenceDiagnostics(index, crossFileIndex, index.getFileIndex(uri)!);
    const missing = diagnostics.find((d) => d.message.includes("totallyMissing"));
    expect(missing).toBeDefined();

    const actions = createCodeActionHandler(index)({
      textDocument: { uri },
      range: missing!.range,
      context: { diagnostics: [missing!] },
    });

    expect(actions).toHaveLength(1);
    const repositoryUri = pathToFileURL(`${FIXTURE_ROOT}/app/Support/PostRepository.php`).href;
    const edit = actions[0]?.edit?.changes?.[repositoryUri]?.[0];
    expect(edit).toBeDefined();
    // line 22 (0-based) is PostRepository's own closing "}"
    expect(edit?.range.start.line).toBe(22);
    expect(edit?.newText).toContain("public function totallyMissing()");
  });
});

describe("createCodeActionHandler — Auto-import (Fase 13)", () => {
  it("offers one action per candidate class sharing the missing short name", () => {
    const index = new SymbolIndex();
    const modelUri = "file:///models.php";
    const uri = "file:///a.php";
    index.indexDocument(parseDocument(modelUri, "<?php\nnamespace App\\Models;\nclass Post {}\n"));
    index.indexDocument(parseDocument(uri, "<?php\nnamespace App\\Http\\Controllers;\nnew Post();\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const text = "<?php\nnamespace App\\Http\\Controllers;\nnew Post();\n";

    const diagnostics = referenceDiagnostics(index, crossFileIndex, index.getFileIndex(uri)!);
    const notFound = diagnostics.find((d) => d.message.includes("Post"));
    expect(notFound).toBeDefined();

    const actions = createCodeActionHandler(index, crossFileIndex, () => text)({
      textDocument: { uri },
      range: notFound!.range,
      context: { diagnostics: [notFound!] },
    });

    expect(actions).toHaveLength(1);
    expect(actions[0]?.title).toBe("Importar App\\Models\\Post");
    const edit = actions[0]?.edit?.changes?.[uri]?.[0];
    expect(edit?.newText).toBe("use App\\Models\\Post;\n");
    // line 2 (0-based) is right after the `namespace ...;` line (line 1).
    expect(edit?.range.start.line).toBe(2);
  });

  it("inserts after the last existing use statement when there is one", () => {
    const index = new SymbolIndex();
    const modelUri = "file:///models.php";
    const uri = "file:///a.php";
    index.indexDocument(parseDocument(modelUri, "<?php\nnamespace App\\Models;\nclass Comment {}\n"));
    const text = "<?php\nnamespace App\\Http\\Controllers;\nuse App\\Models\\Post;\n\nnew Comment();\n";
    index.indexDocument(parseDocument(uri, text));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const diagnostics = referenceDiagnostics(index, crossFileIndex, index.getFileIndex(uri)!);
    const notFound = diagnostics.find((d) => d.message.includes("Comment"));

    const actions = createCodeActionHandler(index, crossFileIndex, () => text)({
      textDocument: { uri },
      range: notFound!.range,
      context: { diagnostics: [notFound!] },
    });

    // line 3 (0-based) is right after the existing `use App\Models\Post;` line.
    expect(actions[0]?.edit?.changes?.[uri]?.[0]?.range.start.line).toBe(3);
  });

  it("offers nothing when no class anywhere in the workspace shares the short name", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    const text = "<?php\nnew TotallyUnknown();\n";
    index.indexDocument(parseDocument(uri, text));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const diagnostics = referenceDiagnostics(index, crossFileIndex, index.getFileIndex(uri)!);
    const notFound = diagnostics.find((d) => d.message.includes("TotallyUnknown"));

    const actions = createCodeActionHandler(index, crossFileIndex, () => text)({
      textDocument: { uri },
      range: notFound!.range,
      context: { diagnostics: [notFound!] },
    });
    expect(actions).toEqual([]);
  });

  it("against the real fixture: importing PostStatus into a fresh file offers the real FQN", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, loadComposerAutoload(FIXTURE_ROOT));

    const uri = "file:///scratch2.php";
    const text = "<?php\nnamespace App\\Http\\Controllers;\nnew PostStatus();\n";
    index.indexDocument(parseDocument(uri, text));

    const diagnostics = referenceDiagnostics(index, crossFileIndex, index.getFileIndex(uri)!);
    const notFound = diagnostics.find((d) => d.message.includes("PostStatus"));
    expect(notFound).toBeDefined();

    const actions = createCodeActionHandler(index, crossFileIndex, () => text)({
      textDocument: { uri },
      range: notFound!.range,
      context: { diagnostics: [notFound!] },
    });

    expect(actions.some((a) => a.title === "Importar App\\Models\\PostStatus")).toBe(true);
  });
});

describe("createCodeActionHandler — Implement abstract methods (Fase 13)", () => {
  it("offers to stub every missing method, reusing each ancestor's own computed signature", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    index.indexDocument(
      parseDocument(uri, "<?php\ninterface Shape {\n  public function area(): float;\n}\nclass Circle implements Shape {\n}\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    const [diagnostic] = abstractMethodDiagnostics(index, crossFileIndex, index.getFileIndex(uri)!);
    expect(diagnostic).toBeDefined();

    const actions = createCodeActionHandler(index, crossFileIndex)({
      textDocument: { uri },
      range: diagnostic!.range,
      context: { diagnostics: [diagnostic!] },
    });

    expect(actions).toHaveLength(1);
    const edit = actions[0]?.edit?.changes?.[uri]?.[0];
    expect(edit?.newText).toContain("public function area(): float");
    expect(edit?.newText).toContain("// TODO: implementar");
    // line 5 (0-based) is Circle's own closing "}"
    expect(edit?.range.start.line).toBe(5);
  });

  it("against the real fixture: BaseRepository's own abstract all() is already implemented by PostRepository, no action", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, loadComposerAutoload(FIXTURE_ROOT));
    const uri = pathToFileURL(`${FIXTURE_ROOT}/app/Support/PostRepository.php`).href;

    expect(abstractMethodDiagnostics(index, crossFileIndex, index.getFileIndex(uri)!)).toEqual([]);
  });
});

describe("createCodeActionHandler — Generate PHPDoc (Fase 13)", () => {
  it("offers a docblock skeleton for a function without one, matching the declaration's own indentation", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    const text = "<?php\nfunction greet(string $name, int $times): string {\n  return $name;\n}\n";
    index.indexDocument(parseDocument(uri, text));

    const actions = createCodeActionHandler(index, undefined, () => text)({
      textDocument: { uri },
      range: { start: { line: 1, character: 5 }, end: { line: 1, character: 5 } },
      context: { diagnostics: [] },
    });

    expect(actions).toHaveLength(1);
    expect(actions[0]?.title).toContain("greet");
    const edit = actions[0]?.edit?.changes?.[uri]?.[0];
    expect(edit?.range.start.line).toBe(1);
    expect(edit?.newText).toBe("/**\n * @param string $name\n * @param int $times\n * @return string\n */\n");
  });

  it("uses `mixed` for a parameter with no type hint", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    const text = "<?php\nfunction untyped($x) {}\n";
    index.indexDocument(parseDocument(uri, text));

    const [action] = createCodeActionHandler(index, undefined, () => text)({
      textDocument: { uri },
      range: { start: { line: 1, character: 0 }, end: { line: 1, character: 0 } },
      context: { diagnostics: [] },
    });

    expect(action?.edit?.changes?.[uri]?.[0]?.newText).toContain("@param mixed $x");
  });

  it("offers nothing when the function already has a docblock", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    const text = "<?php\n/**\n * Already documented.\n */\nfunction greet() {}\n";
    index.indexDocument(parseDocument(uri, text));

    const actions = createCodeActionHandler(index, undefined, () => text)({
      textDocument: { uri },
      range: { start: { line: 4, character: 0 }, end: { line: 4, character: 0 } },
      context: { diagnostics: [] },
    });
    expect(actions).toEqual([]);
  });

  it("offers nothing when the cursor is outside any function/method", () => {
    const index = new SymbolIndex();
    const uri = "file:///a.php";
    const text = "<?php\nfunction greet() {}\n";
    index.indexDocument(parseDocument(uri, text));

    const actions = createCodeActionHandler(index, undefined, () => text)({
      textDocument: { uri },
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
      context: { diagnostics: [] },
    });
    expect(actions).toEqual([]);
  });

  it("against the real fixture: offers a PHPDoc for PostController::show, which has none", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const uri = pathToFileURL(`${FIXTURE_ROOT}/app/Http/Controllers/PostController.php`).href;
    const text = readFileSync(fileURLToPath(uri), "utf8");

    // line 9 (0-based): "    public function show(int $id)" — inside PostController::show.
    const actions = createCodeActionHandler(index, undefined, () => text)({
      textDocument: { uri },
      range: { start: { line: 9, character: 20 }, end: { line: 9, character: 20 } },
      context: { diagnostics: [] },
    });

    expect(actions.some((a) => a.title.includes("show"))).toBe(true);
  });
});
