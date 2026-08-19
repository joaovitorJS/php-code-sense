import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { CrossFileIndex } from "../indexer/crossFileIndex";
import { loadComposerAutoload } from "../indexer/composerAutoload";
import { indexWorkspace } from "../indexer/workspaceIndexer";
import { referenceDiagnostics } from "./diagnostics";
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
