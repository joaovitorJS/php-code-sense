import type { PluginContext } from "@php-code-sense/shared";
import { describe, expect, it } from "vitest";
import { provideManualHintVirtualMembers } from "./manualHints";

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

const HINTS_JSON = JSON.stringify({
  "App\\Models\\Post": {
    properties: { slug: "string" },
    methods: { scopeActive: "static" },
  },
});

describe("provideManualHintVirtualMembers (Fase 15)", () => {
  it("surfaces properties and methods declared for a class in ide.json", () => {
    const context = stubContext({
      resolveWorkspaceFile: (path) => (path === "ide.json" ? { uri: "file:///ide.json", line: 0, character: 0 } : undefined),
      getDocumentText: (uri) => (uri === "file:///ide.json" ? HINTS_JSON : undefined),
    });

    const members = provideManualHintVirtualMembers("App\\Models\\Post", context);
    expect(members).toContainEqual({ name: "slug", kind: "property", type: "string" });
    expect(members).toContainEqual({ name: "scopeActive", kind: "method", type: "static" });
  });

  it("returns nothing for a class with no entry in ide.json", () => {
    const context = stubContext({
      resolveWorkspaceFile: (path) => (path === "ide.json" ? { uri: "file:///ide.json", line: 0, character: 0 } : undefined),
      getDocumentText: () => HINTS_JSON,
    });

    expect(provideManualHintVirtualMembers("App\\Models\\Comment", context)).toEqual([]);
  });

  it("returns nothing when the workspace has no ide.json", () => {
    const context = stubContext({ resolveWorkspaceFile: () => undefined });
    expect(provideManualHintVirtualMembers("App\\Models\\Post", context)).toEqual([]);
  });

  it("returns nothing (not a crash) when ide.json isn't valid JSON", () => {
    const context = stubContext({
      resolveWorkspaceFile: () => ({ uri: "file:///ide.json", line: 0, character: 0 }),
      getDocumentText: () => "{ not valid json",
    });

    expect(provideManualHintVirtualMembers("App\\Models\\Post", context)).toEqual([]);
  });

  it("returns nothing when ide.json parses to something other than a plain object (e.g. an array)", () => {
    const context = stubContext({
      resolveWorkspaceFile: () => ({ uri: "file:///ide.json", line: 0, character: 0 }),
      getDocumentText: () => "[1, 2, 3]",
    });

    expect(provideManualHintVirtualMembers("App\\Models\\Post", context)).toEqual([]);
  });

  it("handles a class entry with only properties, or only methods", () => {
    const context = stubContext({
      resolveWorkspaceFile: () => ({ uri: "file:///ide.json", line: 0, character: 0 }),
      getDocumentText: () => JSON.stringify({ "App\\Models\\Post": { properties: { slug: "string" } } }),
    });

    expect(provideManualHintVirtualMembers("App\\Models\\Post", context)).toEqual([{ name: "slug", kind: "property", type: "string" }]);
  });
});
