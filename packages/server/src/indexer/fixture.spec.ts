import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "./symbolIndex";

// CLAUDE.md rule 4: every new language feature needs a test running against
// at least one fixture in fixtures/.
const FIXTURE_PATH = fileURLToPath(
  new URL("../../../../fixtures/minimal-laravel-app/app/Models/Post.php", import.meta.url),
);

describe("SymbolIndex against fixtures/minimal-laravel-app", () => {
  it("parses and indexes Post.php without errors", () => {
    const uri = `file://${FIXTURE_PATH}`;
    const source = readFileSync(FIXTURE_PATH, "utf8");
    const parsed = parseDocument(uri, source);

    expect(parsed.errors).toEqual([]);

    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(parsed);

    const postClass = fileIndex.symbols.find((s) => s.kind === "class" && s.name === "Post");
    expect(postClass?.signature).toBe("class Post extends Model");

    const fillable = fileIndex.symbols.find((s) => s.kind === "property" && s.name === "fillable");
    expect(fillable).toBeDefined();
  });

  it("reads Post's IDE-helper style docblock (Fase 3.5)", () => {
    const uri = `file://${FIXTURE_PATH}`;
    const source = readFileSync(FIXTURE_PATH, "utf8");
    const index = new SymbolIndex();
    const fileIndex = index.indexDocument(parseDocument(uri, source));

    const postClass = fileIndex.symbols.find((s) => s.kind === "class" && s.name === "Post");
    expect(postClass?.docBlock?.properties).toEqual([
      { variant: "property", type: "int", name: "$id" },
      { variant: "property", type: "string", name: "$title" },
      { variant: "property-read", type: "\\App\\Models\\PostStatus", name: "$status" },
    ]);
    expect(postClass?.docBlock?.methods).toEqual([
      { isStatic: true, returnType: "static", name: "find", params: "int $id" },
    ]);

    const fillable = fileIndex.symbols.find((s) => s.kind === "property" && s.name === "fillable");
    expect(fillable?.docBlock?.varType).toBe("string[]");
  });
});
