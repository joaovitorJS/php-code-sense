import type { PluginContext } from "@php-code-sense/shared";
import { describe, expect, it } from "vitest";
import { provideBladeCompletionItems, provideBladeDefinition } from "./index";

function stubContext(overrides: Partial<PluginContext>): PluginContext {
  return {
    findClassLocation: () => undefined,
    isSameOrDescendantOf: () => false,
    getSuperclassFqn: () => undefined,
    getPropertyStringArrayValues: () => undefined,
    findCallArgumentReferences: () => [],
    resolveWorkspaceFile: () => undefined,
    getCallDataKeys: () => [],
    getDocumentText: () => undefined,
    relativePathOf: () => undefined,
    findEnclosingMethodName: () => undefined,
    getMethodReturnCall: () => undefined,
    getOwnMethodNames: () => [],
    ...overrides,
  };
}

const WELCOME_BLADE = [
  "@extends('layouts.app')",
  "",
  "@section('content')",
  "    <h1>{{ $title }}</h1>",
  "    @include('partials.footer')",
  "@endsection",
].join("\n");

describe("provideBladeDefinition", () => {
  it("resolves @extends's argument to the resolved layout file", () => {
    const context = stubContext({
      getDocumentText: (uri) => (uri === "file:///welcome.blade.php" ? WELCOME_BLADE : undefined),
      resolveWorkspaceFile: (path) =>
        path === "resources/views/layouts/app.blade.php" ? { uri: "file:///layouts/app.blade.php", line: 0, character: 0 } : undefined,
    });

    // line 0: "@extends('layouts.app')" — cursor inside "layouts.app"
    const result = provideBladeDefinition("file:///welcome.blade.php", { line: 0, character: 15 }, context);
    expect(result?.uri).toBe("file:///layouts/app.blade.php");
  });

  it("resolves @include's argument to the resolved partial file", () => {
    const context = stubContext({
      getDocumentText: (uri) => (uri === "file:///welcome.blade.php" ? WELCOME_BLADE : undefined),
      resolveWorkspaceFile: (path) =>
        path === "resources/views/partials/footer.blade.php" ? { uri: "file:///partials/footer.blade.php", line: 0, character: 0 } : undefined,
    });

    // line 4: "    @include('partials.footer')" — cursor inside "partials.footer"
    const result = provideBladeDefinition("file:///welcome.blade.php", { line: 4, character: 20 }, context);
    expect(result?.uri).toBe("file:///partials/footer.blade.php");
  });

  it("returns undefined when the cursor isn't on a recognized directive's argument", () => {
    const context = stubContext({ getDocumentText: () => WELCOME_BLADE });
    // line 3: "    <h1>{{ $title }}</h1>" — not a directive at all
    expect(provideBladeDefinition("file:///welcome.blade.php", { line: 3, character: 10 }, context)).toBeUndefined();
  });

  it("returns undefined for a non-.blade.php file", () => {
    const context = stubContext({ getDocumentText: () => WELCOME_BLADE });
    expect(provideBladeDefinition("file:///PostController.php", { line: 0, character: 15 }, context)).toBeUndefined();
  });

  it("returns undefined when the resolved view file doesn't exist", () => {
    const context = stubContext({ getDocumentText: () => WELCOME_BLADE, resolveWorkspaceFile: () => undefined });
    expect(provideBladeDefinition("file:///welcome.blade.php", { line: 0, character: 15 }, context)).toBeUndefined();
  });

  it("Fase 10.6: resolves <x-alert> to its class component, App\\View\\Components\\Alert, when indexed", () => {
    const text = "<x-alert type=\"error\">Oops</x-alert>\n";
    const context = stubContext({
      getDocumentText: () => text,
      findClassLocation: (fqn) =>
        fqn === "App\\View\\Components\\Alert" ? { uri: "file:///app/View/Components/Alert.php", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } } : undefined,
    });

    // "<x-alert ..." — cursor inside "alert"
    const result = provideBladeDefinition("file:///welcome.blade.php", { line: 0, character: 5 }, context);
    expect(result?.uri).toBe("file:///app/View/Components/Alert.php");
  });

  it("Fase 10.6: falls back to the anonymous Blade component file when no class component is indexed", () => {
    const text = "<x-alert />\n";
    const context = stubContext({
      getDocumentText: () => text,
      findClassLocation: () => undefined,
      resolveWorkspaceFile: (path) =>
        path === "resources/views/components/alert.blade.php" ? { uri: "file:///resources/views/components/alert.blade.php", line: 0, character: 0 } : undefined,
    });

    const result = provideBladeDefinition("file:///welcome.blade.php", { line: 0, character: 5 }, context);
    expect(result?.uri).toBe("file:///resources/views/components/alert.blade.php");
  });

  it("Fase 10.6: resolves a dotted component tag <x-forms.input> to its nested class Forms\\Input", () => {
    const text = "<x-forms.input />\n";
    const context = stubContext({
      getDocumentText: () => text,
      findClassLocation: (fqn) =>
        fqn === "App\\View\\Components\\Forms\\Input" ? { uri: "file:///app/View/Components/Forms/Input.php", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } } : undefined,
    });

    const result = provideBladeDefinition("file:///welcome.blade.php", { line: 0, character: 6 }, context);
    expect(result?.uri).toBe("file:///app/View/Components/Forms/Input.php");
  });

  it("Fase 10.6: returns undefined for <x-component> when neither a class nor an anonymous view exists", () => {
    const text = "<x-does-not-exist />\n";
    const context = stubContext({ getDocumentText: () => text });
    expect(provideBladeDefinition("file:///welcome.blade.php", { line: 0, character: 5 }, context)).toBeUndefined();
  });
});

describe("provideBladeCompletionItems", () => {
  it("suggests the variables the rendering view() call was handed, matching the typed partial", () => {
    const context = stubContext({
      getDocumentText: () => WELCOME_BLADE,
      relativePathOf: () => "resources/views/welcome.blade.php",
      getCallDataKeys: (functionName, value) => (functionName === "view" && value === "welcome" ? ["title", "body"] : []),
    });

    // line 3: "    <h1>{{ $title }}</h1>" — cursor right after "$ti"
    const items = provideBladeCompletionItems("file:///resources/views/welcome.blade.php", { line: 3, character: 13 }, context);
    expect(items.map((i) => i.label)).toEqual(["title"]);
  });

  it("returns nothing outside both a mustache expression and a directive", () => {
    const context = stubContext({
      getDocumentText: () => WELCOME_BLADE,
      relativePathOf: () => "resources/views/welcome.blade.php",
      getCallDataKeys: () => ["title"],
    });

    // line 1 is blank — no "{{"/"{!!" and no "@" before the cursor
    expect(provideBladeCompletionItems("file:///resources/views/welcome.blade.php", { line: 1, character: 0 }, context)).toEqual([]);
  });

  it("Fase 10.6: suggests directive names right after an @", () => {
    const context = stubContext({ getDocumentText: () => WELCOME_BLADE, relativePathOf: () => "resources/views/welcome.blade.php" });

    // line 0: "@extends('layouts.app')" — cursor right after "@exte"
    const items = provideBladeCompletionItems("file:///resources/views/welcome.blade.php", { line: 0, character: 5 }, context);
    expect(items).toContainEqual({ label: "@extends", kind: 14, insertText: "extends" });
  });

  it("returns nothing for a non-.blade.php file", () => {
    const context = stubContext({ getDocumentText: () => WELCOME_BLADE });
    expect(provideBladeCompletionItems("file:///PostController.php", { line: 3, character: 13 }, context)).toEqual([]);
  });

  it("returns nothing when the file isn't under resources/views/", () => {
    const context = stubContext({
      getDocumentText: () => WELCOME_BLADE,
      relativePathOf: () => "some/other/place.blade.php",
      getCallDataKeys: () => ["title"],
    });

    expect(provideBladeCompletionItems("file:///some/other/place.blade.php", { line: 3, character: 13 }, context)).toEqual([]);
  });
});
