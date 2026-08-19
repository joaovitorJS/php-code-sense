import { SymbolKind as LspSymbolKind } from "vscode-languageserver/node";
import { describe, expect, it } from "vitest";
import type { SymbolKind } from "../indexer/walk";
import { toLspSymbolKind } from "./lspSymbolKind";

describe("toLspSymbolKind", () => {
  it("maps every core SymbolKind to a LSP SymbolKind", () => {
    const cases: Array<[SymbolKind, LspSymbolKind]> = [
      ["class", LspSymbolKind.Class],
      ["trait", LspSymbolKind.Class],
      ["interface", LspSymbolKind.Interface],
      ["enum", LspSymbolKind.Enum],
      ["function", LspSymbolKind.Function],
      ["method", LspSymbolKind.Method],
      ["property", LspSymbolKind.Property],
      ["constant", LspSymbolKind.Constant],
      ["variable", LspSymbolKind.Variable],
    ];

    for (const [kind, expected] of cases) {
      expect(toLspSymbolKind(kind)).toBe(expected);
    }
  });
});
