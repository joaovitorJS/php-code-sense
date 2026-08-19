import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { findSymbolByFqn } from "../indexer/crossFileIndex";
import { inferFunctionCallType } from "../types/inference";
import { loadPhpCoreStubs } from "./phpCoreStubs";

// CLAUDE.md rule 4: every new language feature needs a test running against
// at least one fixture — here, the real vendored JetBrains/phpstorm-stubs
// submodule itself (not a synthetic fixture) is what's being validated against.
const STUBS_ROOT = fileURLToPath(new URL("../../../../vendor/phpstorm-stubs", import.meta.url));

describe("loadPhpCoreStubs", () => {
  // Loading and parsing ~1000 real stub files once, shared by every test below,
  // rather than repeating that cost per `it()`.
  let index: SymbolIndex;
  beforeAll(() => {
    index = new SymbolIndex();
    loadPhpCoreStubs(STUBS_ROOT, index);
  }, 60_000);

  it("indexes DateTime and PDO as global (no-namespace) classes", () => {
    const dateTime = findSymbolByFqn(index, "DateTime");
    expect(dateTime?.symbol.kind).toBe("class");

    const pdo = findSymbolByFqn(index, "PDO");
    expect(pdo?.symbol.kind).toBe("class");
  });

  it("infers array_map's native `array` return type when called from a namespaced file", () => {
    const callerFile = index.indexDocument(
      parseDocument("file:///caller.php", "<?php\nnamespace App\\Support;\n$x = array_map('strtoupper', []);\n"),
    );

    // array_map() is completely unqualified — falls back to the global
    // namespace (PHP's real rule for function calls) to find the stub.
    expect(inferFunctionCallType(index, callerFile, "array_map")).toEqual({ kind: "array" });
  });
});
