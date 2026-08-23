import type { PluginContext, SymbolLocation } from "@php-code-sense/shared";
import { describe, expect, it } from "vitest";
import { provideEnvCompletionItems, provideRouteParameterCompletionItems, resolveLaravelMagicString } from "./magicHelpers";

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

  it("Fase 10.3: config(file.key) navigates to the key's own line when there's exactly one nested segment", () => {
    const context = stubContext({
      resolveWorkspaceFile: (path) => (path === "config/app.php" ? { uri: "file:///config/app.php", line: 0, character: 0 } : undefined),
      getDocumentText: (uri) => (uri === "file:///config/app.php" ? "<?php\nreturn [\n    'name' => env('APP_NAME'),\n];\n" : undefined),
    });

    const result = resolveLaravelMagicString({ functionName: "config", argumentIndex: 0, value: "app.name" }, FROM, context);
    expect(result).toEqual({ uri: "file:///config/app.php", range: { start: { line: 2, character: 0 }, end: { line: 2, character: 0 } } });
  });

  it("Fase 10.3: config(file.a.b) — more than one nested segment falls back to just the file", () => {
    const context = stubContext({
      resolveWorkspaceFile: (path) => (path === "config/services.php" ? { uri: "file:///config/services.php", line: 0, character: 0 } : undefined),
      getDocumentText: () => "<?php\nreturn ['stripe' => ['key' => 'x']];\n",
    });

    const result = resolveLaravelMagicString({ functionName: "config", argumentIndex: 0, value: "services.stripe.key" }, FROM, context);
    expect(result).toEqual({ uri: "file:///config/services.php", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } });
  });

  it("Fase 10.4: env(KEY) navigates to the KEY= line in .env", () => {
    const context = stubContext({
      resolveWorkspaceFile: (path) => (path === ".env" ? { uri: "file:///.env", line: 0, character: 0 } : undefined),
      getDocumentText: (uri) => (uri === "file:///.env" ? "APP_NAME=Laravel\nAPP_ENV=local\n" : undefined),
    });

    const result = resolveLaravelMagicString({ functionName: "env", argumentIndex: 0, value: "APP_ENV" }, FROM, context);
    expect(result).toEqual({ uri: "file:///.env", range: { start: { line: 1, character: 0 }, end: { line: 1, character: 0 } } });
  });

  it("Fase 10.4: env(KEY) falls back to .env.example when .env doesn't exist", () => {
    const context = stubContext({
      resolveWorkspaceFile: (path) => (path === ".env.example" ? { uri: "file:///.env.example", line: 0, character: 0 } : undefined),
      getDocumentText: (uri) => (uri === "file:///.env.example" ? "APP_NAME=Laravel\n" : undefined),
    });

    const result = resolveLaravelMagicString({ functionName: "env", argumentIndex: 0, value: "APP_NAME" }, FROM, context);
    expect(result?.uri).toBe("file:///.env.example");
  });

  it("Fase 10.4: env(KEY) returns undefined when neither .env nor .env.example exist", () => {
    const context = stubContext({});
    expect(resolveLaravelMagicString({ functionName: "env", argumentIndex: 0, value: "APP_NAME" }, FROM, context)).toBeUndefined();
  });

  it("Fase 16: resolves asset('path') to public/path", () => {
    const context = stubContext({
      resolveWorkspaceFile: (path) => (path === "public/css/app.css" ? { uri: "file:///public/css/app.css", line: 0, character: 0 } : undefined),
    });

    const result = resolveLaravelMagicString({ functionName: "asset", argumentIndex: 0, value: "css/app.css" }, FROM, context);
    expect(result?.uri).toBe("file:///public/css/app.css");
  });

  it("Fase 16: asset('path') returns undefined when the file doesn't exist under public/", () => {
    const context = stubContext({});
    expect(resolveLaravelMagicString({ functionName: "asset", argumentIndex: 0, value: "missing.css" }, FROM, context)).toBeUndefined();
  });

  it("Fase 16: resolves storage_path('path') to storage/path", () => {
    const context = stubContext({
      resolveWorkspaceFile: (path) => (path === "storage/app/file.txt" ? { uri: "file:///storage/app/file.txt", line: 0, character: 0 } : undefined),
    });

    const result = resolveLaravelMagicString({ functionName: "storage_path", argumentIndex: 0, value: "app/file.txt" }, FROM, context);
    expect(result?.uri).toBe("file:///storage/app/file.txt");
  });

  it("Fase 16: resolves mix('path') the same way asset('path') does, ignoring mix-manifest.json versioning", () => {
    const context = stubContext({
      resolveWorkspaceFile: (path) => (path === "public/js/app.js" ? { uri: "file:///public/js/app.js", line: 0, character: 0 } : undefined),
    });

    const result = resolveLaravelMagicString({ functionName: "mix", argumentIndex: 0, value: "js/app.js" }, FROM, context);
    expect(result?.uri).toBe("file:///public/js/app.js");
  });
});

describe("provideEnvCompletionItems", () => {
  const ENV_TEXT = "APP_NAME=Laravel\nAPP_ENV=local\nAPP_DEBUG=true\n";

  it("lists .env keys matching the partial typed inside env('...')", () => {
    const context = stubContext({
      getDocumentText: (uri) => (uri === "file:///a.php" ? "env('APP_N" : uri === "file:///.env" ? ENV_TEXT : undefined),
      resolveWorkspaceFile: (path) => (path === ".env" ? { uri: "file:///.env", line: 0, character: 0 } : undefined),
    });

    const items = provideEnvCompletionItems("file:///a.php", { line: 0, character: 11 }, context);
    expect(items).toEqual([{ label: "APP_NAME", kind: 21, insertText: "APP_NAME" }]);
  });

  it("lists every key for an empty partial (just after the opening quote)", () => {
    const context = stubContext({
      getDocumentText: (uri) => (uri === "file:///a.php" ? "env('" : uri === "file:///.env" ? ENV_TEXT : undefined),
      resolveWorkspaceFile: (path) => (path === ".env" ? { uri: "file:///.env", line: 0, character: 0 } : undefined),
    });

    const items = provideEnvCompletionItems("file:///a.php", { line: 0, character: 5 }, context);
    expect(items.map((i) => i.label)).toEqual(["APP_NAME", "APP_ENV", "APP_DEBUG"]);
  });

  it("returns nothing when the cursor isn't inside an env('...') call", () => {
    const context = stubContext({
      getDocumentText: (uri) => (uri === "file:///a.php" ? "config('AP" : undefined),
    });

    expect(provideEnvCompletionItems("file:///a.php", { line: 0, character: 10 }, context)).toEqual([]);
  });

  it("returns nothing when there's no .env/.env.example to read", () => {
    const context = stubContext({
      getDocumentText: (uri) => (uri === "file:///a.php" ? "env('AP" : undefined),
    });

    expect(provideEnvCompletionItems("file:///a.php", { line: 0, character: 7 }, context)).toEqual([]);
  });
});

describe("provideRouteParameterCompletionItems (Fase 15)", () => {
  const LINE = "route('posts.show', [";

  it("offers every {param} from the route's own URI right after the opening bracket", () => {
    const context = stubContext({
      getDocumentText: () => LINE,
      findChainedCallArgument: (functionName, value) => (functionName === "name" && value === "posts.show" ? "/posts/{id}" : undefined),
    });

    const items = provideRouteParameterCompletionItems("file:///a.php", { line: 0, character: LINE.length }, context);
    expect(items).toEqual([{ label: "id", kind: 21, insertText: "id" }]);
  });

  it("supports multiple params, including the optional-parameter `?` marker", () => {
    const context = stubContext({
      getDocumentText: () => LINE,
      findChainedCallArgument: () => "/posts/{postId}/comments/{commentId?}",
    });

    const items = provideRouteParameterCompletionItems("file:///a.php", { line: 0, character: LINE.length }, context);
    expect(items.map((i) => i.label)).toEqual(["postId", "commentId"]);
  });

  it("matches only params starting with a partial key already typed inside the array", () => {
    const line = "route('posts.show', ['po";
    const context = stubContext({
      getDocumentText: () => line,
      findChainedCallArgument: () => "/posts/{postId}/comments/{commentId}",
    });

    const items = provideRouteParameterCompletionItems("file:///a.php", { line: 0, character: line.length }, context);
    expect(items.map((i) => i.label)).toEqual(["postId"]);
  });

  it("skips a param already provided as a completed key => value pair", () => {
    const line = "route('posts.show', ['postId' => $id, 'com";
    const context = stubContext({
      getDocumentText: () => line,
      findChainedCallArgument: () => "/posts/{postId}/comments/{commentId}",
    });

    const items = provideRouteParameterCompletionItems("file:///a.php", { line: 0, character: line.length }, context);
    expect(items.map((i) => i.label)).toEqual(["commentId"]);
  });

  it("returns nothing when the cursor isn't inside a route(...) array argument", () => {
    const context = stubContext({ getDocumentText: () => "view('welcome', [" });
    expect(provideRouteParameterCompletionItems("file:///a.php", { line: 0, character: 18 }, context)).toEqual([]);
  });

  it("returns nothing when the route name isn't registered anywhere", () => {
    const context = stubContext({ getDocumentText: () => LINE, findChainedCallArgument: () => undefined });
    expect(provideRouteParameterCompletionItems("file:///a.php", { line: 0, character: LINE.length }, context)).toEqual([]);
  });
});
