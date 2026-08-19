import { CodeActionKind, type CodeAction, type CodeActionParams, type TextEdit } from "vscode-languageserver/node";
import { classNameOf, findIndexedDeclarationUri } from "../indexer/crossFileIndex";
import type { SymbolIndex } from "../indexer/symbolIndex";
import { MISSING_METHOD_CODE, type MissingMethodData } from "./diagnostics";

function isMissingMethodData(value: unknown): value is MissingMethodData {
  return typeof value === "object" && value !== null && typeof (value as MissingMethodData).fqn === "string" && typeof (value as MissingMethodData).methodName === "string";
}

/**
 * Fase 7.4: for a "method not found" diagnostic (7.2), a quick fix that
 * appends a stub method to the class it named. Inserted right before the
 * class body's own closing `}` (the class declaration's `range.end`) so it
 * always lands inside the right class regardless of what else is in the
 * body — reusing the diagnostic's own `data` (Fase 7.2) instead of re-parsing
 * its human-readable message.
 */
export function createCodeActionHandler(index: SymbolIndex) {
  return (params: CodeActionParams): CodeAction[] => {
    const actions: CodeAction[] = [];

    for (const diagnostic of params.context.diagnostics) {
      if (diagnostic.code !== MISSING_METHOD_CODE || !isMissingMethodData(diagnostic.data)) continue;

      const { fqn, methodName } = diagnostic.data;
      const targetUri = findIndexedDeclarationUri(index, fqn);
      const className = targetUri ? classNameOf(fqn) : undefined;
      const classSymbol = targetUri && className ? index.findDeclaration(targetUri, className, "class") : undefined;
      if (!targetUri || !classSymbol) continue;

      const insertLine = classSymbol.range.end.line;
      const edit: TextEdit = {
        range: { start: { line: insertLine, character: 0 }, end: { line: insertLine, character: 0 } },
        newText: `    public function ${methodName}()\n    {\n    }\n\n`,
      };

      actions.push({
        title: `Criar método "${methodName}()" em ${fqn}`,
        kind: CodeActionKind.QuickFix,
        diagnostics: [diagnostic],
        edit: { changes: { [targetUri]: [edit] } },
      });
    }

    return actions;
  };
}
