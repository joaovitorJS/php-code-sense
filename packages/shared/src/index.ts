import type { CompletionItem, Location, Position } from "vscode-languageserver-types";

/** A resolved location inside a workspace file, independent of any LSP request context. */
export interface SymbolLocation {
  uri: string;
  line: number;
  character: number;
}

/**
 * Contract a framework layer (e.g. the Laravel plugin) implements to extend the
 * core language server without the server knowing anything about that framework.
 * Every hook is optional — a plugin only implements what it contributes.
 */
export interface FrameworkPlugin {
  name: string;
  resolveSymbol?(reference: string, from: SymbolLocation): Location | undefined;
  provideCompletionItems?(uri: string, position: Position): CompletionItem[];
  provideDefinition?(uri: string, position: Position): Location | undefined;
}
