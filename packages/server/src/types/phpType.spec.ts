import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { formatType, parseType, stripLeadingBackslashes } from "./phpType";

// CLAUDE.md rule 4: every new language feature needs a test running against
// at least one fixture in fixtures/.
const FIXTURE_PATH = fileURLToPath(
  new URL("../../../../fixtures/minimal-laravel-app/app/Models/Post.php", import.meta.url),
);

describe("parseType", () => {
  it("parses scalars, including legacy phpDocumentor aliases", () => {
    expect(parseType("int")).toEqual({ kind: "scalar", name: "int" });
    expect(parseType("integer")).toEqual({ kind: "scalar", name: "int" });
    expect(parseType("boolean")).toEqual({ kind: "scalar", name: "bool" });
  });

  it("Bug fix: parses a class name, preserving a leading backslash as-is", () => {
    // A leading `\` (a fully-qualified reference) is deliberately NOT
    // stripped here anymore — `walk.ts`'s `resolveDocClassNames` relies on
    // seeing it to know "already absolute, don't prepend the current
    // namespace" (stripping it early caused every absolute docblock class
    // reference to get double-prefixed instead). A caller with no namespace
    // to resolve against (an IDE-helper magic tag) uses `stripLeadingBackslashes`.
    expect(parseType("\\App\\Models\\Post")).toEqual({ kind: "class", name: "\\App\\Models\\Post" });
    expect(parseType("Post")).toEqual({ kind: "class", name: "Post" });
  });

  it("parses mixed/void/never/self/static/parent as their own kind", () => {
    expect(parseType("mixed")).toEqual({ kind: "mixed" });
    expect(parseType("void")).toEqual({ kind: "void" });
    expect(parseType("never")).toEqual({ kind: "never" });
    expect(parseType("self")).toEqual({ kind: "self" });
    expect(parseType("static")).toEqual({ kind: "static" });
    expect(parseType("parent")).toEqual({ kind: "parent" });
  });

  it("parses bare array with no item type", () => {
    expect(parseType("array")).toEqual({ kind: "array" });
  });

  it("parses bracket-style typed arrays, including double-nested", () => {
    expect(parseType("string[]")).toEqual({ kind: "array", itemType: { kind: "scalar", name: "string" } });
    expect(parseType("int[][]")).toEqual({
      kind: "array",
      itemType: { kind: "array", itemType: { kind: "scalar", name: "int" } },
    });
  });

  it("parses generic-style typed arrays (value-only and key+value)", () => {
    expect(parseType("array<string>")).toEqual({ kind: "array", itemType: { kind: "scalar", name: "string" } });
    expect(parseType("array<int, string>")).toEqual({
      kind: "array",
      keyType: { kind: "scalar", name: "int" },
      itemType: { kind: "scalar", name: "string" },
    });
  });

  it("parses a nullable prefix, distinct from a null union", () => {
    expect(parseType("?int")).toEqual({ kind: "nullable", inner: { kind: "scalar", name: "int" } });
    expect(parseType("int|null")).toEqual({
      kind: "union",
      types: [{ kind: "scalar", name: "int" }, { kind: "scalar", name: "null" }],
    });
  });

  it("parses a union of classes", () => {
    expect(parseType("string|null")).toEqual({
      kind: "union",
      types: [{ kind: "scalar", name: "string" }, { kind: "scalar", name: "null" }],
    });
  });

  it("parses an intersection type", () => {
    expect(parseType("Countable&ArrayAccess")).toEqual({
      kind: "intersection",
      types: [{ kind: "class", name: "Countable" }, { kind: "class", name: "ArrayAccess" }],
    });
  });

  it("Fase 14: parses a non-array generic (Base<Arg1, Arg2>), without modeling what the base type is", () => {
    expect(parseType("Collection<Post>")).toEqual({ kind: "generic", base: "Collection", typeArguments: [{ kind: "class", name: "Post" }] });
    // Bug fix: a leading `\` on the generic's own base is preserved too, same reasoning as the plain-class case above.
    expect(parseType("\\App\\Support\\Map<string, int>")).toEqual({
      kind: "generic",
      base: "\\App\\Support\\Map",
      typeArguments: [{ kind: "scalar", name: "string" }, { kind: "scalar", name: "int" }],
    });
  });

  it("Fase 14: resolves key-of<T>/value-of<T> against an array shape written right there", () => {
    expect(parseType("value-of<array<int, string>>")).toEqual({ kind: "scalar", name: "string" });
    expect(parseType("key-of<array<int, string>>")).toEqual({ kind: "scalar", name: "int" });
    expect(parseType("value-of<Post[]>")).toEqual({ kind: "class", name: "Post" });
  });

  it("Fase 14: key-of/value-of fall back to mixed when the argument isn't an array shape", () => {
    expect(parseType("value-of<Post>")).toEqual({ kind: "mixed" });
    expect(parseType("key-of<Post>")).toEqual({ kind: "mixed" });
  });

  it("does not split a union/intersection separator that's inside a generic array's params", () => {
    // a contrived but valid case: the array's own generic params shouldn't be
    // mistaken for a top-level union just because of the comma inside `<...>`
    expect(parseType("array<int, string>|null")).toEqual({
      kind: "union",
      types: [
        { kind: "array", keyType: { kind: "scalar", name: "int" }, itemType: { kind: "scalar", name: "string" } },
        { kind: "scalar", name: "null" },
      ],
    });
  });
});

describe("Bug fix: stripLeadingBackslashes", () => {
  it("strips a leading backslash from a class name, recursively through union/nullable/array/generic", () => {
    expect(stripLeadingBackslashes(parseType("\\App\\Models\\Post"))).toEqual({ kind: "class", name: "App\\Models\\Post" });
    expect(stripLeadingBackslashes(parseType("\\App\\Models\\Post|null"))).toEqual({
      kind: "union",
      types: [{ kind: "class", name: "App\\Models\\Post" }, { kind: "scalar", name: "null" }],
    });
    expect(stripLeadingBackslashes(parseType("?\\App\\Models\\Post"))).toEqual({
      kind: "nullable",
      inner: { kind: "class", name: "App\\Models\\Post" },
    });
    expect(stripLeadingBackslashes(parseType("\\App\\Models\\Post[]"))).toEqual({
      kind: "array",
      itemType: { kind: "class", name: "App\\Models\\Post" },
    });
    expect(stripLeadingBackslashes(parseType("\\Illuminate\\Support\\Collection<\\App\\Models\\Post>"))).toEqual({
      kind: "generic",
      base: "Illuminate\\Support\\Collection",
      typeArguments: [{ kind: "class", name: "App\\Models\\Post" }],
    });
  });

  it("leaves an already-bare name (no leading backslash) unchanged", () => {
    expect(stripLeadingBackslashes(parseType("Post"))).toEqual({ kind: "class", name: "Post" });
  });
});

describe("formatType", () => {
  const cases = [
    "int",
    "App\\Models\\Post",
    "mixed",
    "?int",
    "int|string|null",
    "Countable&ArrayAccess",
    "array",
    "string[]",
    "array<int, string>",
    "Collection<Post>",
  ];

  it.each(cases)("round-trips %s", (raw) => {
    expect(formatType(parseType(raw))).toBe(raw);
  });
});

describe("parseType against fixtures/minimal-laravel-app", () => {
  it("parses every @property type from Post's real docblock", () => {
    const uri = `file://${FIXTURE_PATH}`;
    const source = readFileSync(FIXTURE_PATH, "utf8");
    const fileIndex = new SymbolIndex().indexDocument(parseDocument(uri, source));

    const post = fileIndex.symbols.find((s) => s.kind === "class" && s.name === "Post");
    // `parseType` alone, same as `docBlock.properties` stores it — the fixture's
    // real docblock writes this one fully-qualified (`\App\Models\PostStatus`);
    // that leading `\` is preserved here since this test bypasses `walk.ts`'s
    // `resolveDocClassNames` (the actual indexed `IndexedSymbol.propertyType`
    // already goes through that and comes out backslash-free — see `walk.spec.ts`).
    const propertyTypes = post?.docBlock?.properties.map((p) => parseType(p.type));

    expect(propertyTypes).toEqual([
      { kind: "scalar", name: "int" },
      { kind: "scalar", name: "string" },
      { kind: "class", name: "\\App\\Models\\PostStatus" },
    ]);
  });
});
