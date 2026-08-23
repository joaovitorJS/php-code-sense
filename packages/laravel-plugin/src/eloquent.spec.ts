import type { PluginContext } from "@php-code-sense/shared";
import { describe, expect, it } from "vitest";
import { isEloquentCollectionElementAccessor, isEloquentModel, provideEloquentVirtualMembers } from "./eloquent";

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

  it("exposes a plural relation (hasMany/...) as a property typed as an array of the related model's FQN (Fase 11)", () => {
    const context = stubContext({
      isSameOrDescendantOf: () => true,
      getOwnMethodNames: () => ["comments"],
      getMethodReturnCall: (fqn, methodName) =>
        fqn === "App\\Models\\Post" && methodName === "comments" ? { calleeMethodName: "hasMany", firstArgumentClassName: "App\\Models\\Comment" } : undefined,
    });

    expect(provideEloquentVirtualMembers("App\\Models\\Post", context)).toContainEqual({
      name: "comments",
      kind: "property",
      type: "App\\Models\\Comment[]",
    });
  });

  it("exposes a plural relation with no resolvable related class as an untyped array, not a related-model array", () => {
    const context = stubContext({
      isSameOrDescendantOf: () => true,
      getOwnMethodNames: () => ["comments"],
      getMethodReturnCall: () => ({ calleeMethodName: "hasMany" }), // no firstArgumentClassName
    });

    expect(provideEloquentVirtualMembers("App\\Models\\Post", context)).toContainEqual({
      name: "comments",
      kind: "property",
      type: "array",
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

  it("exposes get/all/paginate as returning a collection of the model, not the model directly (Fase 11)", () => {
    const context = stubContext({ isSameOrDescendantOf: () => true });
    const members = provideEloquentVirtualMembers("App\\Models\\Post", context);

    expect(members).toContainEqual({ name: "get", kind: "method", isStatic: true, type: "static[]" });
    expect(members).toContainEqual({ name: "all", kind: "method", isStatic: true, type: "static[]" });
    expect(members).toContainEqual({ name: "paginate", kind: "method", isStatic: true, type: "static[]" });
  });

  it("exposes no query-builder methods for a class that isn't an Eloquent model", () => {
    const context = stubContext({ isSameOrDescendantOf: () => false });
    expect(provideEloquentVirtualMembers("App\\Support\\NotAModel", context)).toEqual([]);
  });
});

describe("provideEloquentVirtualMembers — migration columns (Fase 15)", () => {
  it("surfaces columns from a Schema::create/table closure as typed virtual properties, deriving the table name from the model's own (pluralized, snake_case) short name", () => {
    const context = stubContext({
      isSameOrDescendantOf: () => true,
      listWorkspaceFiles: (dir) => (dir === "database/migrations" ? ["database/migrations/x.php"] : []),
      findClosureCalls: (names, table) =>
        names.includes("create") && table === "posts"
          ? [
              { methodName: "string", firstArgumentValue: "title" },
              { methodName: "integer", firstArgumentValue: "views_count" },
              { methodName: "boolean", firstArgumentValue: "is_published" },
              { methodName: "timestamps" },
            ]
          : [],
    });

    const members = provideEloquentVirtualMembers("App\\Models\\Post", context);
    expect(members).toContainEqual({ name: "title", kind: "property", type: "string" });
    expect(members).toContainEqual({ name: "views_count", kind: "property", type: "int" });
    expect(members).toContainEqual({ name: "is_published", kind: "property", type: "bool" });
    expect(members).toContainEqual({ name: "created_at", kind: "property", type: "string" });
    expect(members).toContainEqual({ name: "updated_at", kind: "property", type: "string" });
  });

  it("expands softDeletes() into a deleted_at column", () => {
    const context = stubContext({
      isSameOrDescendantOf: () => true,
      listWorkspaceFiles: () => ["database/migrations/x.php"],
      findClosureCalls: () => [{ methodName: "softDeletes" }],
    });

    expect(provideEloquentVirtualMembers("App\\Models\\Post", context)).toContainEqual({
      name: "deleted_at",
      kind: "property",
      type: "string",
    });
  });

  it("skips a column-defining call with no recognized scalar type or no first argument", () => {
    const context = stubContext({
      isSameOrDescendantOf: () => true,
      listWorkspaceFiles: () => ["database/migrations/x.php"],
      findClosureCalls: () => [
        { methodName: "dropColumn", firstArgumentValue: "legacy" },
        { methodName: "id" },
      ],
    });

    const members = provideEloquentVirtualMembers("App\\Models\\Post", context);
    expect(members.some((m) => m.name === "legacy")).toBe(false);
    expect(members.some((m) => m.name === "id")).toBe(false);
  });

  it("doesn't call findClosureCalls at all when the workspace has no migrations directory", () => {
    let called = false;
    const context = stubContext({
      isSameOrDescendantOf: () => true,
      listWorkspaceFiles: () => [],
      findClosureCalls: () => {
        called = true;
        return [];
      },
    });

    provideEloquentVirtualMembers("App\\Models\\Post", context);
    expect(called).toBe(false);
  });

  it("returns nothing for a class that isn't an Eloquent model, even with matching migration columns", () => {
    const context = stubContext({
      isSameOrDescendantOf: () => false,
      listWorkspaceFiles: () => ["database/migrations/x.php"],
      findClosureCalls: () => [{ methodName: "string", firstArgumentValue: "title" }],
    });

    expect(provideEloquentVirtualMembers("App\\Support\\NotAModel", context).some((m) => m.name === "title")).toBe(false);
  });

  it("derives an irregular-looking but still convention-following table name (Category -> categories) via the y -> ies rule", () => {
    const context = stubContext({
      isSameOrDescendantOf: () => true,
      listWorkspaceFiles: () => ["database/migrations/x.php"],
      findClosureCalls: (names, table) => (table === "categories" ? [{ methodName: "string", firstArgumentValue: "name" }] : []),
    });

    expect(provideEloquentVirtualMembers("App\\Models\\Category", context)).toContainEqual({
      name: "name",
      kind: "property",
      type: "string",
    });
  });

  it("Bug fix: a column listed in both $fillable and a migration isn't duplicated, and keeps the migration's type", () => {
    const context = stubContext({
      isSameOrDescendantOf: () => true,
      getPropertyStringArrayValues: (_fqn, property) => (property === "fillable" ? ["title"] : undefined),
      listWorkspaceFiles: () => ["database/migrations/x.php"],
      findClosureCalls: () => [{ methodName: "string", firstArgumentValue: "title" }],
    });

    const members = provideEloquentVirtualMembers("App\\Models\\Post", context);
    expect(members.filter((m) => m.name === "title")).toEqual([{ name: "title", kind: "property", type: "string" }]);
  });
});

describe("isEloquentCollectionElementAccessor (Fase 11)", () => {
  it("recognizes Collection methods that collapse to a single element", () => {
    expect(isEloquentCollectionElementAccessor("first")).toBe(true);
    expect(isEloquentCollectionElementAccessor("last")).toBe(true);
    expect(isEloquentCollectionElementAccessor("firstOrFail")).toBe(true);
    expect(isEloquentCollectionElementAccessor("sole")).toBe(true);
    expect(isEloquentCollectionElementAccessor("pop")).toBe(true);
    expect(isEloquentCollectionElementAccessor("shift")).toBe(true);
    expect(isEloquentCollectionElementAccessor("find")).toBe(true);
  });

  it("doesn't recognize a method that returns a new collection, not a single element", () => {
    expect(isEloquentCollectionElementAccessor("filter")).toBe(false);
    expect(isEloquentCollectionElementAccessor("map")).toBe(false);
    expect(isEloquentCollectionElementAccessor("pluck")).toBe(false);
  });
});
