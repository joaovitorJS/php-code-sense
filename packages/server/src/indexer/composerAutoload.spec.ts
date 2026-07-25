import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadComposerAutoload, resolveClassFile, resolveFqnFromFile } from "./composerAutoload";

// CLAUDE.md rule 4: every new language feature needs a test running against
// at least one fixture in fixtures/.
const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));

describe("composerAutoload against fixtures/minimal-laravel-app", () => {
  it("normalizes the psr-4 map from composer.json", () => {
    expect(loadComposerAutoload(FIXTURE_ROOT)).toEqual({ "App\\": ["app/"] });
  });

  it("returns {} when composer.json is missing", () => {
    expect(loadComposerAutoload(join(FIXTURE_ROOT, "app"))).toEqual({});
  });

  it("resolves a FQN to its file path when the file exists", () => {
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    expect(resolveClassFile(FIXTURE_ROOT, autoload, "App\\Models\\Post")).toBe(
      join(FIXTURE_ROOT, "app/Models/Post.php"),
    );
  });

  it("returns undefined for a FQN whose file doesn't exist", () => {
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    expect(resolveClassFile(FIXTURE_ROOT, autoload, "App\\Models\\NonExistent")).toBeUndefined();
  });

  it("returns undefined for a FQN outside any autoload prefix", () => {
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    expect(resolveClassFile(FIXTURE_ROOT, autoload, "Illuminate\\Support\\Str")).toBeUndefined();
  });

  it("resolves a file path back to its FQN", () => {
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    expect(resolveFqnFromFile(FIXTURE_ROOT, autoload, join(FIXTURE_ROOT, "app/Models/Post.php"))).toBe(
      "App\\Models\\Post",
    );
  });

  it("returns undefined for a file outside any autoload dir", () => {
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    expect(resolveFqnFromFile(FIXTURE_ROOT, autoload, join(FIXTURE_ROOT, "routes/web.php"))).toBeUndefined();
  });
});
