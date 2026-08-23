import { describe, expect, it } from "vitest";
import { parseDocBlock } from "./docblock";

describe("parseDocBlock", () => {
  it("reads @param types, including a union with null", () => {
    const doc = parseDocBlock("/**\n * @param int $x\n * @param string|null $name\n */");
    expect(doc.params).toEqual([
      { name: "$x", type: "int" },
      { name: "$name", type: "string|null" },
    ]);
  });

  it("reads @return with a fully-qualified (backslash-prefixed) type", () => {
    const doc = parseDocBlock("/**\n * @return \\App\\Models\\Post\n */");
    expect(doc.returnType).toBe("\\App\\Models\\Post");
  });

  it("reads @var with a generic-style typed array (PHPStan/Psalm convention)", () => {
    const doc = parseDocBlock("/**\n * @var array<int, string>\n */");
    expect(doc.varType).toBe("array<int, string>");
  });

  it("reads @var with a bracket-style typed array", () => {
    const doc = parseDocBlock("/** @var string[] */");
    expect(doc.varType).toBe("string[]");
  });

  it("reads a nullable type prefix", () => {
    const doc = parseDocBlock("/**\n * @param ?int $x\n */");
    expect(doc.params[0]?.type).toBe("?int");
  });

  it("reads an intersection type", () => {
    const doc = parseDocBlock("/**\n * @param Countable&ArrayAccess $x\n */");
    expect(doc.params[0]?.type).toBe("Countable&ArrayAccess");
  });

  it("reads @property, @property-read, and @property-write (IDE-helper style)", () => {
    const doc = parseDocBlock(
      "/**\n * @property int $id\n * @property-read string $name\n * @property-write string $secret\n */",
    );
    expect(doc.properties).toEqual([
      { variant: "property", type: "int", name: "$id" },
      { variant: "property-read", type: "string", name: "$name" },
      { variant: "property-write", type: "string", name: "$secret" },
    ]);
  });

  it("reads a static @method tag with its raw parameter list", () => {
    const doc = parseDocBlock("/**\n * @method static self find(int $id)\n */");
    expect(doc.methods).toEqual([{ isStatic: true, returnType: "self", name: "find", params: "int $id" }]);
  });

  it("reads a non-static @method tag", () => {
    const doc = parseDocBlock("/**\n * @method string getName()\n */");
    expect(doc.methods).toEqual([{ isStatic: false, returnType: "string", name: "getName", params: "" }]);
  });

  it("returns empty collections (but a captured summary) for a docblock with no recognized tags", () => {
    const doc = parseDocBlock("/**\n * Just a description, no tags.\n */");
    expect(doc).toEqual({
      params: [],
      properties: [],
      methods: [],
      see: [],
      templates: [],
      mixins: [],
      summary: "Just a description, no tags.",
    });
  });

  it("Bug fix: captures a summary alongside real tags (the Inertia ResponseFactory::render() shape)", () => {
    const doc = parseDocBlock(
      "/**\n * Create an Inertia response.\n *\n * @param  array<array-key, mixed>|Arrayable<array-key, mixed>|ProvidesInertiaProperties  $props\n */",
    );
    expect(doc.summary).toBe("Create an Inertia response.");
    expect(doc.params).toEqual([{ name: "$props", type: "array<array-key, mixed>|Arrayable<array-key, mixed>|ProvidesInertiaProperties" }]);
  });

  it("Bug fix: a multi-line/multi-paragraph summary preserves its internal blank line", () => {
    const doc = parseDocBlock("/**\n * First paragraph.\n *\n * Second paragraph.\n *\n * @return void\n */");
    expect(doc.summary).toBe("First paragraph.\n\nSecond paragraph.");
  });

  it("Bug fix: summary is undefined for a docblock with only tags, no prose", () => {
    const doc = parseDocBlock("/**\n * @return void\n */");
    expect(doc.summary).toBeUndefined();
  });

  it("Fase 14: reads a bare @template tag, with no bound", () => {
    const doc = parseDocBlock("/**\n * @template T\n */");
    expect(doc.templates).toEqual([{ name: "T", bound: undefined }]);
  });

  it("Fase 14: reads a bounded @template T of Bound tag (real-world PHPStan/Psalm convention)", () => {
    const doc = parseDocBlock("/**\n * @template T of Entity\n */");
    expect(doc.templates).toEqual([{ name: "T", bound: "Entity" }]);
  });

  it("Fase 14: reads multiple @template tags in source order", () => {
    const doc = parseDocBlock("/**\n * @template TKey\n * @template TValue\n */");
    expect(doc.templates.map((t) => t.name)).toEqual(["TKey", "TValue"]);
  });

  it("reads @see targets, keeping only the class part of Class::method(), without a range when no startLine is given", () => {
    const doc = parseDocBlock("/**\n * @see App\\Models\\Post\n * @see App\\Models\\Comment::create()\n */");
    expect(doc.see).toEqual([
      { target: "App\\Models\\Post", range: undefined },
      { target: "App\\Models\\Comment", range: undefined },
    ]);
  });

  it("computes an absolute range for @see when given the comment's own start line", () => {
    const doc = parseDocBlock("/**\n * @see App\\Models\\Post\n */", 10);
    // line 0: "/**", line 1: " * @see App\Models\Post" (startLine + 1 = 11), line 2: " */"
    // "App\Models\Post" starts right after " * @see " (8 chars) and is 15 chars long.
    expect(doc.see).toEqual([
      { target: "App\\Models\\Post", range: { start: { line: 11, character: 8 }, end: { line: 11, character: 23 } } },
    ]);
  });

  it("Fase 15: reads a single @mixin tag", () => {
    const doc = parseDocBlock("/**\n * @mixin \\Illuminate\\Routing\\Router\n */");
    expect(doc.mixins).toEqual(["\\Illuminate\\Routing\\Router"]);
  });

  it("Fase 15: reads multiple @mixin tags in source order", () => {
    const doc = parseDocBlock("/**\n * @mixin HasSlug\n * @mixin HasCover\n */");
    expect(doc.mixins).toEqual(["HasSlug", "HasCover"]);
  });
});
