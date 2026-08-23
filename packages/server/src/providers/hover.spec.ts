import type { FrameworkPlugin, PluginContext } from "@php-code-sense/shared";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { CrossFileIndex } from "../indexer/crossFileIndex";
import { SymbolIndex } from "../indexer/symbolIndex";
import { createPluginContext } from "../pluginContext";
import { createHoverHandler } from "./hover";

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

describe("createHoverHandler", () => {
  it("shows the declaration's signature when hovering a call-site", () => {
    const handler = createHoverHandler(buildIndex());
    const result = handler({ textDocument: { uri: URI }, position: { line: 6, character: 12 } });

    expect(result?.contents).toEqual({
      kind: "markdown",
      value: "```php\nfunction bar(int $x): int\n```",
    });
  });

  it("shows the signature when hovering the declaration itself", () => {
    const handler = createHoverHandler(buildIndex());
    const result = handler({ textDocument: { uri: URI }, position: { line: 1, character: 10 } });

    expect(result?.contents).toEqual({
      kind: "markdown",
      value: "```php\nfunction bar(int $x): int\n```",
    });
  });

  it("Bug fix: shows the docblock's own description below the signature, matching Intelephense/PHPStorm", () => {
    const uri = "file:///documented.php";
    const index = new SymbolIndex();
    index.indexDocument(
      parseDocument(
        uri,
        "<?php\n/**\n * Create an Inertia response.\n *\n * @param array $props\n */\nfunction render(string $component, array $props = []) {}\nrender('x');\n",
      ),
    );
    const handler = createHoverHandler(index);

    // "render('x');" on line 7 (0-based) — cursor on "render"
    const result = handler({ textDocument: { uri }, position: { line: 7, character: 2 } });

    expect(result?.contents).toEqual({
      kind: "markdown",
      value: "```php\nfunction render(string $component, array $props)\n```\n\nCreate an Inertia response.",
    });
  });

  it("Bug fix: hovering a parameter's use shows its declared type as @param, even with no assignment at all", () => {
    const index = new SymbolIndex();
    const addressUri = "file:///Address.php";
    const controllerUri = "file:///AddressController.php";

    index.indexDocument(parseDocument(addressUri, "<?php\nnamespace App\\Models;\nclass Address {}\n"));
    index.indexDocument(
      parseDocument(
        controllerUri,
        [
          "<?php",
          "namespace App\\Http\\Controllers;",
          "use App\\Models\\Address;",
          "class AddressController {",
          "  public function edit(Address $address) {",
          "    $this->service->authorizeAddress($address);",
          "  }",
          "}",
        ].join("\n"),
      ),
    );

    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const handler = createHoverHandler(index, [], undefined, crossFileIndex);

    // "    $this->service->authorizeAddress($address);" on line 5 — cursor on "$address"
    const result = handler({ textDocument: { uri: controllerUri }, position: { line: 5, character: 40 } });

    expect(result?.contents).toEqual({ kind: "markdown", value: "```php\n@param App\\Models\\Address $address\n```" });
  });

  it("Bug fix: hovering an ordinary assigned local variable shows its type as @var", () => {
    const index = new SymbolIndex();
    const uri = "file:///caller.php";
    index.indexDocument(parseDocument(uri, "<?php\nnamespace App;\nclass Post {}\n$post = new Post();\necho $post;\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const handler = createHoverHandler(index, [], undefined, crossFileIndex);

    // "echo $post;" on line 4 — cursor on "$post"
    const result = handler({ textDocument: { uri }, position: { line: 4, character: 7 } });

    expect(result?.contents).toEqual({ kind: "markdown", value: "```php\n@var App\\Post $post\n```" });
  });

  it("Bug fix: hovering right on the assignment's own LHS (`$post` in `$post = new Post();`) also shows its type", () => {
    const index = new SymbolIndex();
    const uri = "file:///caller.php";
    index.indexDocument(parseDocument(uri, "<?php\nnamespace App;\nclass Post {}\n$post = new Post();\n"));
    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const handler = createHoverHandler(index, [], undefined, crossFileIndex);

    // "$post = new Post();" on line 3 — cursor right on "$post" itself
    const result = handler({ textDocument: { uri }, position: { line: 3, character: 2 } });

    expect(result?.contents).toEqual({ kind: "markdown", value: "```php\n@var App\\Post $post\n```" });
  });

  it("returns undefined when nothing is under the cursor", () => {
    const handler = createHoverHandler(buildIndex());
    const result = handler({ textDocument: { uri: URI }, position: { line: 3, character: 0 } });
    expect(result).toBeUndefined();
  });

  it("Fase 10: a plugin's provideHover is tried before the core's own fallback", () => {
    const plugins: FrameworkPlugin[] = [{ name: "fake", provideHover: () => ({ contents: "custom hover text" }) }];
    const pluginContext = {} as PluginContext;
    const handler = createHoverHandler(buildIndex(), plugins, pluginContext);

    const result = handler({ textDocument: { uri: URI }, position: { line: 6, character: 12 } });
    expect(result?.contents).toEqual({ kind: "markdown", value: "custom hover text" });
  });

  it("Fase 10: falls through to the core when no plugin provides hover content", () => {
    const plugins: FrameworkPlugin[] = [{ name: "fake", provideHover: () => undefined }];
    const pluginContext = {} as PluginContext;
    const handler = createHoverHandler(buildIndex(), plugins, pluginContext);

    const result = handler({ textDocument: { uri: URI }, position: { line: 6, character: 12 } });
    expect(result?.contents).toEqual({ kind: "markdown", value: "```php\nfunction bar(int $x): int\n```" });
  });

  it("Bug fix: $this->service->method() shows the SERVICE's real signature, not a same-named method on the current class", () => {
    const index = new SymbolIndex();
    const serviceUri = "file:///AddressService.php";
    const controllerUri = "file:///AddressController.php";

    index.indexDocument(
      parseDocument(serviceUri, "<?php\nnamespace App\\Services;\nclass AddressService {\n  public function destroy(): void {}\n}\n"),
    );
    index.indexDocument(
      parseDocument(
        controllerUri,
        [
          "<?php",
          "namespace App\\Http\\Controllers;",
          "use App\\Services\\AddressService;",
          "class AddressController {",
          "  public function __construct(public readonly AddressService $service) {}",
          "  public function update() {",
          "    $this->service->destroy();",
          "  }",
          "  public function destroy(): int {}", // same-named method on the CURRENT class — must not win
          "}",
        ].join("\n"),
      ),
    );

    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const handler = createHoverHandler(index, [], undefined, crossFileIndex);

    // "    $this->service->destroy();" on line 6 — cursor on "destroy"
    const result = handler({ textDocument: { uri: controllerUri }, position: { line: 6, character: 22 } });

    expect(result?.contents).toEqual({ kind: "markdown", value: "```php\npublic function destroy(): void\n```" });
  });

  it("Bug fix: a Facade-like static call's hover redirects through a plugin's redirectStaticReceiverFqn to the real target's signature", () => {
    const index = new SymbolIndex();
    const facadeUri = "file:///Inertia.php";
    const responseFactoryUri = "file:///ResponseFactory.php";
    const controllerUri = "file:///Controller.php";

    index.indexDocument(parseDocument(facadeUri, "<?php\nnamespace Inertia;\nclass Inertia {\n}\n"));
    index.indexDocument(
      parseDocument(
        responseFactoryUri,
        "<?php\nnamespace Inertia;\nclass ResponseFactory {\n  /**\n   * Create an Inertia response.\n   */\n  public function render(string $component): void {}\n}\n",
      ),
    );
    index.indexDocument(
      parseDocument(
        controllerUri,
        ["<?php", "namespace App;", "use Inertia\\Inertia;", "class Controller {", "  public function create() {", "    Inertia::render('x');", "  }", "}"].join("\n"),
      ),
    );

    const crossFileIndex = new CrossFileIndex("/workspace", index, {});
    const pluginContext = createPluginContext(index, crossFileIndex);
    const facadeRedirectPlugin: FrameworkPlugin = {
      name: "fake-facade",
      redirectStaticReceiverFqn: (fqn) => (fqn === "Inertia\\Inertia" ? "Inertia\\ResponseFactory" : undefined),
    };
    const handler = createHoverHandler(index, [facadeRedirectPlugin], pluginContext, crossFileIndex);

    // "    Inertia::render('x');" on line 5 — cursor on "render"
    const result = handler({ textDocument: { uri: controllerUri }, position: { line: 5, character: 16 } });

    expect(result?.contents).toEqual({
      kind: "markdown",
      value: "```php\npublic function render(string $component): void\n```\n\nCreate an Inertia response.",
    });
  });
});
