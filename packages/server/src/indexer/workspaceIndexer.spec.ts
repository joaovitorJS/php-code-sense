import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { indexWorkspace } from "./workspaceIndexer";
import { SymbolIndex } from "./symbolIndex";

// CLAUDE.md rule 4: every new language feature needs a test running against
// at least one fixture in fixtures/.
const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));

function uriFor(relativePath: string): string {
  return pathToFileURL(`${FIXTURE_ROOT}/${relativePath}`).href;
}

describe("indexWorkspace against fixtures/minimal-laravel-app", () => {
  it("indexes every .php file in the workspace without needing them opened first", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);

    expect(index.getFileIndex(uriFor("app/Models/Post.php"))).toBeDefined();
    expect(index.getFileIndex(uriFor("config/app.php"))).toBeDefined();
    expect(index.getFileIndex(uriFor("routes/web.php"))).toBeDefined();
  });

  it("respects the root .gitignore, excluding vendor/", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);

    expect(index.getFileIndex(uriFor("vendor/some-package/src/Ignored.php"))).toBeUndefined();
  });

  it("only indexes .php files, skipping composer.json and .blade.php", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);

    expect(index.getFileIndex(uriFor("composer.json"))).toBeUndefined();
    expect(index.getFileIndex(uriFor("resources/views/welcome.blade.php"))).toBeUndefined();
  });
});
