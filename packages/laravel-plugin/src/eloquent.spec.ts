import type { PluginContext } from "@php-code-sense/shared";
import { describe, expect, it } from "vitest";
import { isEloquentModel, provideEloquentVirtualMembers } from "./eloquent";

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

describe("isEloquentModel", () => {
  it("is true when the class descends from Illuminate\\Database\\Eloquent\\Model", () => {
    const context = stubContext({
      isSameOrDescendantOf: (fqn, ancestor) => fqn === "App\\Models\\Post" && ancestor === "Illuminate\\Database\\Eloquent\\Model",
    });
    expect(isEloquentModel("App\\Models\\Post", context)).toBe(true);
  });

  it("is false for an unrelated class", () => {
    const context = stubContext({ isSameOrDescendantOf: () => false });
    expect(isEloquentModel("App\\Support\\Helper", context)).toBe(false);
  });
});

describe("provideEloquentVirtualMembers", () => {
  it("surfaces $fillable columns as untyped virtual properties for an Eloquent model", () => {
    const context = stubContext({
      isSameOrDescendantOf: () => true,
      getPropertyStringArrayValues: (fqn, property) => (fqn === "App\\Models\\Post" && property === "fillable" ? ["title", "body"] : undefined),
    });

    expect(provideEloquentVirtualMembers("App\\Models\\Post", context)).toEqual([
      { name: "title", kind: "property" },
      { name: "body", kind: "property" },
    ]);
  });

  it("returns nothing for a class that isn't an Eloquent model, even if it happens to have a $fillable property", () => {
    const context = stubContext({
      isSameOrDescendantOf: () => false,
      getPropertyStringArrayValues: () => ["title"],
    });
    expect(provideEloquentVirtualMembers("App\\Support\\NotAModel", context)).toEqual([]);
  });

  it("returns nothing when the model has no $fillable property", () => {
    const context = stubContext({ isSameOrDescendantOf: () => true, getPropertyStringArrayValues: () => undefined });
    expect(provideEloquentVirtualMembers("App\\Models\\Post", context)).toEqual([]);
  });
});
