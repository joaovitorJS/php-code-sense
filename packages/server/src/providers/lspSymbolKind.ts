import { SymbolKind as LspSymbolKind } from "vscode-languageserver/node";
import type { SymbolKind } from "../indexer/walk";

/** Maps the core's own `SymbolKind` (walk.ts) to the LSP protocol's numeric `SymbolKind` enum — shared by workspace symbol search and document symbols/outline. LSP has no "Trait" kind; `Class` is the same convention Intelephense uses. */
export function toLspSymbolKind(kind: SymbolKind): LspSymbolKind {
  switch (kind) {
    case "class":
    case "trait":
      return LspSymbolKind.Class;
    case "interface":
      return LspSymbolKind.Interface;
    case "enum":
      return LspSymbolKind.Enum;
    case "function":
      return LspSymbolKind.Function;
    case "method":
      return LspSymbolKind.Method;
    case "property":
      return LspSymbolKind.Property;
    case "constant":
      return LspSymbolKind.Constant;
    case "variable":
      return LspSymbolKind.Variable;
  }
}
