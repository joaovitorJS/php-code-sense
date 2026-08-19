import type { PluginContext, SymbolLocation } from "@php-code-sense/shared";
import { describe, expect, it } from "vitest";
import { resolveLaravelMagicString } from "./magicHelpers";

const FROM: SymbolLocation = { uri: "file:///caller.php", line: 0, character: 0 };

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
    ...overrides,
  };
}

describe("resolveLaravelMagicString", () => {
  it("resolves route(name) to the ->name(...) call site registering it", () => {
    const context = stubContext({
      findCallArgumentReferences: (functionName, value) =>
        functionName === "name" && value === "posts.show" ? [{ uri: "file:///routes/web.php", line: 10, character: 11 }] : [],
    });

    const result = resolveLaravelMagicString({ functionName: "route", argumentIndex: 0, value: "posts.show" }, FROM, context);
    expect(result).toEqual({
      uri: "file:///routes/web.php",
      range: { start: { line: 10, character: 11 }, end: { line: 10, character: 11 } },
    });
  });

  it("returns undefined for a route name with no matching ->name(...) registration", () => {
    const context = stubContext({ findCallArgumentReferences: () => [] });
    expect(resolveLaravelMagicString({ functionName: "route", argumentIndex: 0, value: "missing" }, FROM, context)).toBeUndefined();
  });

  it("resolves view(name) to resources/views/<dots-as-slashes>.blade.php", () => {
    const context = stubContext({
      resolveWorkspaceFile: (path) =>
        path === "resources/views/admin/dashboard.blade.php" ? { uri: "file:///resources/views/admin/dashboard.blade.php", line: 0, character: 0 } : undefined,
    });

    const result = resolveLaravelMagicString({ functionName: "view", argumentIndex: 0, value: "admin.dashboard" }, FROM, context);
    expect(result?.uri).toBe("file:///resources/views/admin/dashboard.blade.php");
  });

  it("resolves config(key.sub) to config/<key>.php", () => {
    const context = stubContext({
      resolveWorkspaceFile: (path) => (path === "config/app.php" ? { uri: "file:///config/app.php", line: 0, character: 0 } : undefined),
    });

    const result = resolveLaravelMagicString({ functionName: "config", argumentIndex: 0, value: "app.name" }, FROM, context);
    expect(result?.uri).toBe("file:///config/app.php");
  });

  it("resolves __(key.sub) to lang/en/<key>.php", () => {
    const context = stubContext({
      resolveWorkspaceFile: (path) => (path === "lang/en/messages.php" ? { uri: "file:///lang/en/messages.php", line: 0, character: 0 } : undefined),
    });

    const result = resolveLaravelMagicString({ functionName: "__", argumentIndex: 0, value: "messages.welcome" }, FROM, context);
    expect(result?.uri).toBe("file:///lang/en/messages.php");
  });

  it("falls back to resources/lang/en/<key>.php for __() when lang/en doesn't exist", () => {
    const context = stubContext({
      resolveWorkspaceFile: (path) =>
        path === "resources/lang/en/messages.php" ? { uri: "file:///resources/lang/en/messages.php", line: 0, character: 0 } : undefined,
    });

    const result = resolveLaravelMagicString({ functionName: "__", argumentIndex: 0, value: "messages.welcome" }, FROM, context);
    expect(result?.uri).toBe("file:///resources/lang/en/messages.php");
  });

  it("returns undefined for a function name it doesn't recognize", () => {
    const context = stubContext({});
    expect(resolveLaravelMagicString({ functionName: "dd", argumentIndex: 0, value: "whatever" }, FROM, context)).toBeUndefined();
  });
});
