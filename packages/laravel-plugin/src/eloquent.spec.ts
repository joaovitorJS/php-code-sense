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
    findEnclosingMethodName: () => undefined,
    getMethodReturnCall: () => undefined,
    getOwnMethodNames: () => [],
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

    const members = provideEloquentVirtualMembers("App\\Models\\Post", context);
    expect(members).toContainEqual({ name: "title", kind: "property" });
    expect(members).toContainEqual({ name: "body", kind: "property" });
  });

  it("returns nothing for a class that isn't an Eloquent model, even if it happens to have a $fillable property", () => {
    const context = stubContext({
      isSameOrDescendantOf: () => false,
      getPropertyStringArrayValues: () => ["title"],
    });
    expect(provideEloquentVirtualMembers("App\\Support\\NotAModel", context)).toEqual([]);
  });

  it("without a $fillable property, still surfaces the query-builder methods (any Eloquent model has those) but no attribute columns", () => {
    const context = stubContext({ isSameOrDescendantOf: () => true, getPropertyStringArrayValues: () => undefined });
    const members = provideEloquentVirtualMembers("App\\Models\\Post", context);

    expect(members.some((m) => m.kind === "property" && m.type === undefined)).toBe(false);
    expect(members).toContainEqual({ name: "where", kind: "method", isStatic: true, type: "static" });
  });
});

describe("provideEloquentVirtualMembers — relations (Fase 10.1)", () => {
  it("exposes a singular relation (belongsTo/hasOne/...) as a property typed as the related model's real FQN", () => {
    const context = stubContext({
      isSameOrDescendantOf: () => true,
      getOwnMethodNames: () => ["author"],
      getMethodReturnCall: (fqn, methodName) =>
        fqn === "App\\Models\\Post" && methodName === "author" ? { calleeMethodName: "belongsTo", firstArgumentClassName: "App\\Models\\User" } : undefined,
    });

    expect(provideEloquentVirtualMembers("App\\Models\\Post", context)).toContainEqual({
      name: "author",
      kind: "property",
      type: "App\\Models\\User",
    });
  });

  it("exposes a plural relation (hasMany/...) as a property typed \"Collection\", not the related model directly", () => {
    const context = stubContext({
      isSameOrDescendantOf: () => true,
      getOwnMethodNames: () => ["comments"],
      getMethodReturnCall: (fqn, methodName) =>
        fqn === "App\\Models\\Post" && methodName === "comments" ? { calleeMethodName: "hasMany", firstArgumentClassName: "App\\Models\\Comment" } : undefined,
    });

    expect(provideEloquentVirtualMembers("App\\Models\\Post", context)).toContainEqual({
      name: "comments",
      kind: "property",
      type: "Collection",
    });
  });

  it("ignores a method whose return-call isn't a recognized relation method name", () => {
    const context = stubContext({
      isSameOrDescendantOf: () => true,
      getOwnMethodNames: () => ["notARelation"],
      getMethodReturnCall: () => ({ calleeMethodName: "someHelper", firstArgumentClassName: "App\\Models\\User" }),
    });

    expect(provideEloquentVirtualMembers("App\\Models\\Post", context).some((m) => m.name === "notARelation")).toBe(false);
  });

  it("ignores a singular relation whose first argument isn't a resolvable class (e.g. a variable, not `X::class`)", () => {
    const context = stubContext({
      isSameOrDescendantOf: () => true,
      getOwnMethodNames: () => ["author"],
      getMethodReturnCall: () => ({ calleeMethodName: "belongsTo" }), // no firstArgumentClassName
    });

    expect(provideEloquentVirtualMembers("App\\Models\\Post", context).some((m) => m.name === "author")).toBe(false);
  });

  it("doesn't recognize relation-shaped methods on a class that isn't an Eloquent model", () => {
    const context = stubContext({
      isSameOrDescendantOf: () => false,
      getOwnMethodNames: () => ["author"],
      getMethodReturnCall: () => ({ calleeMethodName: "belongsTo", firstArgumentClassName: "App\\Models\\User" }),
    });

    expect(provideEloquentVirtualMembers("App\\Support\\NotAModel", context)).toEqual([]);
  });
});

describe("provideEloquentVirtualMembers — query builder (Fase 10.2)", () => {
  it("exposes common query-builder methods for any Eloquent model, resolving back to the model's own class", () => {
    const context = stubContext({ isSameOrDescendantOf: () => true });
    const members = provideEloquentVirtualMembers("App\\Models\\Post", context);

    expect(members).toContainEqual({ name: "find", kind: "method", isStatic: true, type: "static" });
    expect(members).toContainEqual({ name: "first", kind: "method", isStatic: true, type: "static" });
    expect(members).toContainEqual({ name: "where", kind: "method", isStatic: true, type: "static" });
  });

  it("exposes no query-builder methods for a class that isn't an Eloquent model", () => {
    const context = stubContext({ isSameOrDescendantOf: () => false });
    expect(provideEloquentVirtualMembers("App\\Support\\NotAModel", context)).toEqual([]);
  });
});
