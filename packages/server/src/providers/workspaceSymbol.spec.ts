import { fileURLToPath, pathToFileURL } from "node:url";
import { SymbolKind } from "vscode-languageserver/node";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../parser/parseDocument";
import { SymbolIndex } from "../indexer/symbolIndex";
import { indexWorkspace } from "../indexer/workspaceIndexer";
import { createWorkspaceSymbolHandler } from "./workspaceSymbol";

const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));

function buildIndex(): SymbolIndex {
  const index = new SymbolIndex();
  index.indexDocument(
    parseDocument(
      "file:///a.php",
      "<?php\nnamespace App;\nclass PostController {\n  public function show() {}\n}\ninterface Sluggable {}\nfunction helper() {}\n",
    ),
  );
  return index;
}

describe("createWorkspaceSymbolHandler", () => {
  it("finds a class by substring, case-insensitive", () => {
    const handler = createWorkspaceSymbolHandler(buildIndex());
    const results = handler({ query: "postcontrol" });

    expect(results.some((r) => r.name === "PostController" && r.kind === SymbolKind.Class)).toBe(true);
  });

  it("also matches methods and functions, not just top-level classlikes", () => {
    const handler = createWorkspaceSymbolHandler(buildIndex());

    const method = handler({ query: "show" }).find((r) => r.name === "show");
    expect(method?.kind).toBe(SymbolKind.Method);
    expect(method?.containerName).toBe("PostController");

    const fn = handler({ query: "helper" }).find((r) => r.name === "helper");
    expect(fn?.kind).toBe(SymbolKind.Function);
  });

  it("maps interface kind correctly", () => {
    const handler = createWorkspaceSymbolHandler(buildIndex());
    const result = handler({ query: "Sluggable" }).find((r) => r.name === "Sluggable");
    expect(result?.kind).toBe(SymbolKind.Interface);
  });

  it("returns nothing for a query matching no symbol", () => {
    const handler = createWorkspaceSymbolHandler(buildIndex());
    expect(handler({ query: "NoSuchSymbolAnywhere" })).toEqual([]);
  });

  it("an empty query returns every indexed symbol", () => {
    const handler = createWorkspaceSymbolHandler(buildIndex());
    const results = handler({ query: "" });
    expect(results.length).toBeGreaterThanOrEqual(3); // PostController, show, Sluggable, helper
  });

  it("against fixtures/minimal-laravel-app: finds Post across the workspace", () => {
    const index = new SymbolIndex();
    indexWorkspace(FIXTURE_ROOT, index);
    const handler = createWorkspaceSymbolHandler(index);

    const results = handler({ query: "Post" });
    const postClass = results.find((r) => r.name === "Post" && r.kind === SymbolKind.Class);
    expect(postClass?.location.uri).toBe(pathToFileURL(`${FIXTURE_ROOT}/app/Models/Post.php`).href);
  });
});
