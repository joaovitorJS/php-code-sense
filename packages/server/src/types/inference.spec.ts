import type { FrameworkPlugin, PluginContext } from "@php-code-sense/shared";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { CrossFileIndex } from "../indexer/crossFileIndex";
import { loadComposerAutoload } from "../indexer/composerAutoload";
import { indexWorkspace } from "../indexer/workspaceIndexer";
import { inferFunctionCallType, inferNewExpressionType, inferStaticMethodCallType, redirectStaticReceiverFqn } from "./inference";

// CLAUDE.md rule 4: every new language feature needs a test running against
// at least one fixture in fixtures/.
const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));

describe("inferNewExpressionType", () => {
  it("resolves `new Post()` to the imported class", () => {
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(
      parseDocument("file:///a.php", "<?php\nnamespace App\\Http\\Controllers;\nuse App\\Models\\Post;\n"),
    );
    expect(inferNewExpressionType(fileIndex, "Post")).toEqual({ kind: "class", name: "App\\Models\\Post" });
  });
});

describe("inferFunctionCallType", () => {
  it("infers a workspace function's declared return type", () => {
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(
      parseDocument("file:///helpers.php", "<?php\nnamespace App\\Support;\nfunction formatName(string $x): string {}\n"),
    );
    expect(inferFunctionCallType(index, fileIndex, "formatName")).toEqual({ kind: "scalar", name: "string" });
  });

  it("returns undefined for a name that isn't a known function", () => {
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(parseDocument("file:///a.php", "<?php\n"));
    expect(inferFunctionCallType(index, fileIndex, "strlen")).toBeUndefined();
  });
});

describe("inferStaticMethodCallType", () => {
  it("infers a real static method's declared return type", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument(
        "file:///user.php",
        "<?php\nnamespace App\\Models;\nclass User {\n    public static function find(int $id): self {}\n}\n",
      ),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const controllerFile = index.indexDocument(
      parseDocument("file:///controller.php", "<?php\nnamespace App;\nuse App\\Models\\User;\n"),
    );

    // `self` resolves to the concrete class actually named at the call site.
    expect(inferStaticMethodCallType(index, crossFileIndex, controllerFile, "User", "find")).toEqual({
      kind: "class",
      name: "App\\Models\\User",
    });
  });

  it("falls back to a magic @method docblock tag when no real method is declared", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument(
        "file:///post.php",
        "<?php\nnamespace App\\Models;\n/**\n * @method static static find(int $id)\n */\nclass Post {}\n",
      ),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const controllerFile = index.indexDocument(
      parseDocument("file:///controller.php", "<?php\nnamespace App;\nuse App\\Models\\Post;\n"),
    );

    expect(inferStaticMethodCallType(index, crossFileIndex, controllerFile, "Post", "find")).toEqual({
      kind: "class",
      name: "App\\Models\\Post",
    });
  });

  it("Bug fix: a fully-qualified @method docblock tag still resolves correctly (magic tags never namespace-resolve, so a stray leading backslash must still be stripped)", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument(
        "file:///post.php",
        "<?php\nnamespace App\\Models;\n/**\n * @method static \\App\\Models\\Post find(int $id)\n */\nclass Post {}\n",
      ),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const controllerFile = index.indexDocument(
      parseDocument("file:///controller.php", "<?php\nnamespace App;\nuse App\\Models\\Post;\n"),
    );

    expect(inferStaticMethodCallType(index, crossFileIndex, controllerFile, "Post", "find")).toEqual({
      kind: "class",
      name: "App\\Models\\Post",
    });
  });

  it("resolves parent:: to the base class's own method", () => {
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument("file:///base.php", "<?php\nnamespace App;\nclass Base {\n    public function make(): static {}\n}\n"),
    );
    const childFile = index.indexDocument(
      parseDocument("file:///child.php", "<?php\nnamespace App;\nclass Child extends Base {}\n"),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});

    expect(inferStaticMethodCallType(index, crossFileIndex, childFile, "parent", "make", "Child")).toEqual({
      kind: "class",
      name: "App\\Base",
    });
  });

  it("returns undefined when neither a real method nor a magic @method tag matches", () => {
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(parseDocument("file:///user.php", "<?php\nclass User {}\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    expect(inferStaticMethodCallType(index, crossFileIndex, fileIndex, "User", "missing")).toBeUndefined();
  });

  it("Bug fix: redirects a Facade-like static call through a plugin's redirectStaticReceiverFqn to the real target class's method", () => {
    const index = new SymbolIndex();
    index.indexDocument(parseDocument("file:///inertia.php", "<?php\nnamespace Inertia;\nclass Inertia {\n}\n"));
    index.indexDocument(
      parseDocument(
        "file:///responseFactory.php",
        "<?php\nnamespace Inertia;\nclass ResponseFactory {\n  public function render(): self { return $this; }\n}\n",
      ),
    );
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const controllerFile = index.indexDocument(
      parseDocument("file:///controller.php", "<?php\nnamespace App;\nuse Inertia\\Inertia;\n"),
    );
    const plugins: FrameworkPlugin[] = [
      { name: "fake-facade", redirectStaticReceiverFqn: (fqn) => (fqn === "Inertia\\Inertia" ? "Inertia\\ResponseFactory" : undefined) },
    ];
    const pluginContext = {} as PluginContext;

    const type = inferStaticMethodCallType(index, crossFileIndex, controllerFile, "Inertia", "render", undefined, plugins, pluginContext);
    expect(type).toEqual({ kind: "class", name: "Inertia\\ResponseFactory" });
  });

  it("infers Post::find()'s type against the real fixture (magic @method from IDE-helper docblock)", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const autoload = loadComposerAutoload(FIXTURE_ROOT);
    const crossFileIndex = new CrossFileIndex(FIXTURE_ROOT, index, autoload);

    const controllerUri = pathToFileURL(`${FIXTURE_ROOT}/app/Http/Controllers/PostController.php`).href;
    const controllerFile = index.getFileIndex(controllerUri);
    expect(controllerFile).toBeDefined();

    const type = inferStaticMethodCallType(index, crossFileIndex, controllerFile!, "Post", "find");
    expect(type).toEqual({ kind: "class", name: "App\\Models\\Post" });
  });
});

describe("Bug fix: redirectStaticReceiverFqn", () => {
  it("passes fqn through unchanged when no plugin (or pluginContext) is given", () => {
    expect(redirectStaticReceiverFqn("App\\Models\\Post", [])).toBe("App\\Models\\Post");
  });

  it("passes fqn through unchanged when no plugin redirects it", () => {
    const plugins: FrameworkPlugin[] = [{ name: "fake", redirectStaticReceiverFqn: () => undefined }];
    expect(redirectStaticReceiverFqn("App\\Models\\Post", plugins, {} as PluginContext)).toBe("App\\Models\\Post");
  });

  it("uses the first plugin that redirects", () => {
    const plugins: FrameworkPlugin[] = [
      { name: "a", redirectStaticReceiverFqn: () => undefined },
      { name: "b", redirectStaticReceiverFqn: (fqn) => (fqn === "Inertia\\Inertia" ? "Inertia\\ResponseFactory" : undefined) },
    ];
    expect(redirectStaticReceiverFqn("Inertia\\Inertia", plugins, {} as PluginContext)).toBe("Inertia\\ResponseFactory");
  });
});
