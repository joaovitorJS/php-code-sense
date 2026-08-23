import type { PluginContext } from "@php-code-sense/shared";
import { describe, expect, it } from "vitest";
import { laravelPlugin } from "./index";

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
    getMethodReturnClassConstant: () => undefined,
    getOwnMethodNames: () => [],
    findClosureCalls: () => [],
    listWorkspaceFiles: () => [],
    findChainedCallArgument: () => undefined,
    findCallArgumentValues: () => [],
    ...overrides,
  };
}

describe("laravelPlugin", () => {
  it("declares itself as the laravel plugin", () => {
    expect(laravelPlugin.name).toBe("laravel");
  });

  it("resolveSymbol resolves a Facade reference to its real class's location, when indexed", () => {
    const location = { uri: "file:///router.php", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } };
    const context = stubContext({
      findClassLocation: (fqn) => (fqn === "Illuminate\\Routing\\Router" ? location : undefined),
    });

    const result = laravelPlugin.resolveSymbol?.("Route", { uri: "file:///a.php", line: 0, character: 0 }, context);
    expect(result).toBe(location);
  });

  it("resolveSymbol returns undefined for a non-facade reference", () => {
    const context = stubContext({});
    expect(laravelPlugin.resolveSymbol?.("Post", { uri: "file:///a.php", line: 0, character: 0 }, context)).toBeUndefined();
  });

  it("Bug fix: recognizesReference is true for a known Facade even though resolveSymbol can't resolve its unindexed target", () => {
    const context = stubContext({ findClassLocation: () => undefined });
    expect(laravelPlugin.recognizesReference?.("Auth", context)).toBe(true);
    expect(laravelPlugin.resolveSymbol?.("Auth", { uri: "file:///a.php", line: 0, character: 0 }, context)).toBeUndefined();
  });

  it("recognizesReference is false for a name that isn't a known Facade", () => {
    const context = stubContext({});
    expect(laravelPlugin.recognizesReference?.("Post", context)).toBe(false);
  });

  it("Bug fix: recognizesReference is also true for a known Laravel global helper function (e.g. redirect())", () => {
    const context = stubContext({});
    expect(laravelPlugin.recognizesReference?.("redirect", context)).toBe(true);
    expect(laravelPlugin.recognizesReference?.("view", context)).toBe(true);
  });

  it("provideVirtualMembers surfaces an Eloquent model's $fillable columns", () => {
    const context = stubContext({
      isSameOrDescendantOf: () => true,
      getPropertyStringArrayValues: () => ["title", "body"],
    });

    const members = laravelPlugin.provideVirtualMembers?.("App\\Models\\Post", context) ?? [];
    expect(members).toContainEqual({ name: "title", kind: "property" });
    expect(members).toContainEqual({ name: "body", kind: "property" });
  });

  it("resolveMagicString resolves route/view/config/__ helpers", () => {
    const context = stubContext({
      resolveWorkspaceFile: (path) => (path === "resources/views/welcome.blade.php" ? { uri: "file:///welcome.blade.php", line: 0, character: 0 } : undefined),
    });

    const result = laravelPlugin.resolveMagicString?.(
      { functionName: "view", argumentIndex: 0, value: "welcome" },
      { uri: "file:///a.php", line: 0, character: 0 },
      context,
    );
    expect(result?.uri).toBe("file:///welcome.blade.php");
  });

  it("provideDefinition resolves a Blade directive's argument", () => {
    const context = stubContext({
      getDocumentText: () => "@include('partials.footer')",
      resolveWorkspaceFile: (path) =>
        path === "resources/views/partials/footer.blade.php" ? { uri: "file:///partials/footer.blade.php", line: 0, character: 0 } : undefined,
    });

    const result = laravelPlugin.provideDefinition?.("file:///welcome.blade.php", { line: 0, character: 15 }, context);
    expect(result?.uri).toBe("file:///partials/footer.blade.php");
  });

  it("Bug fix: redirectStaticReceiverFqn forwards through a Facade's getFacadeAccessor(), for any package (not just the hardcoded core map)", () => {
    const context = stubContext({
      getMethodReturnClassConstant: (fqn, methodName) =>
        fqn === "Inertia\\Inertia" && methodName === "getFacadeAccessor" ? "Inertia\\ResponseFactory" : undefined,
    });

    expect(laravelPlugin.redirectStaticReceiverFqn?.("Inertia\\Inertia", context)).toBe("Inertia\\ResponseFactory");
    expect(laravelPlugin.redirectStaticReceiverFqn?.("App\\Models\\Post", context)).toBeUndefined();
  });

  it("Bug fix: redirectStaticReceiverFqn falls back to the hardcoded core map when getFacadeAccessor() isn't a bare X::class (e.g. Auth's string container key)", () => {
    const context = stubContext({ getMethodReturnClassConstant: () => undefined });

    expect(laravelPlugin.redirectStaticReceiverFqn?.("Illuminate\\Support\\Facades\\Auth", context)).toBe("Illuminate\\Auth\\AuthManager");
  });

  it("provideCompletionItems suggests a Blade view's data variables", () => {
    const context = stubContext({
      getDocumentText: () => "{{ $ti",
      relativePathOf: () => "resources/views/welcome.blade.php",
      getCallDataKeys: () => ["title"],
    });

    const items = laravelPlugin.provideCompletionItems?.("file:///welcome.blade.php", { line: 0, character: 6 }, context);
    expect(items?.map((i) => i.label)).toEqual(["title"]);
  });
});
