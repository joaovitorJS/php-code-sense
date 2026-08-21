import { CodeActionKind, type CodeAction, type CodeActionParams, type TextEdit } from "vscode-languageserver/node";
import { CLASSLIKE_KINDS, classNameOf, findIndexedDeclarationUri, fqnOf, type CrossFileIndex } from "../indexer/crossFileIndex";
import { isPositionInRange, type SymbolIndex } from "../indexer/symbolIndex";
import type { IndexedSymbol } from "../indexer/walk";
import { getAllMembers } from "../types/hierarchy";
import { formatType } from "../types/phpType";
import {
  CLASS_NOT_FOUND_CODE,
  MISSING_ABSTRACT_METHODS_CODE,
  MISSING_METHOD_CODE,
  type ClassNotFoundData,
  type MissingAbstractMethodsData,
  type MissingMethodData,
} from "./diagnostics";

function isMissingMethodData(value: unknown): value is MissingMethodData {
  return typeof value === "object" && value !== null && typeof (value as MissingMethodData).fqn === "string" && typeof (value as MissingMethodData).methodName === "string";
}

function isClassNotFoundData(value: unknown): value is ClassNotFoundData {
  return typeof value === "object" && value !== null && typeof (value as ClassNotFoundData).shortName === "string";
}

function isMissingAbstractMethodsData(value: unknown): value is MissingAbstractMethodsData {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as MissingAbstractMethodsData).classFqn === "string" &&
    Array.isArray((value as MissingAbstractMethodsData).methodNames)
  );
}

/** Fase 13 — every top-level classlike FQN indexed anywhere (workspace files or PHP core stubs — both live in the same `SymbolIndex`) whose class-name segment matches `shortName`, for Auto-import's candidate list. */
function findClasslikeCandidatesByShortName(symbolIndex: SymbolIndex, shortName: string): string[] {
  const candidates = new Set<string>();
  for (const fileIndex of symbolIndex.allFileIndexes()) {
    for (const symbol of fileIndex.symbols) {
      if (symbol.containerName || !CLASSLIKE_KINDS.includes(symbol.kind) || symbol.name !== shortName) continue;
      candidates.add(fqnOf(symbol.namespace ?? fileIndex.namespace, symbol.name).replace(/^\\/, ""));
    }
  }
  return [...candidates];
}

/** Fase 13 — where to insert a new `use Foo\Bar;`: right after the last existing `use` line, else right after `namespace ...;`, else right after the opening `<?php`. Neither is tracked with a `Range` in the index today (only a `use` line's own class-name segment is), so this reads the raw text directly — same "text-scan when a full parse isn't worth it" pragmatism `magicHelpers.ts`'s `config()`/`env()` resolution already uses. */
function findUseInsertionLine(text: string): number {
  const lines = text.split("\n");
  let lastUseLine = -1;
  let namespaceLine = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^use\s+/.test(lines[i])) lastUseLine = i;
    if (namespaceLine === -1 && /^namespace\s+/.test(lines[i])) namespaceLine = i;
  }
  if (lastUseLine !== -1) return lastUseLine + 1;
  if (namespaceLine !== -1) return namespaceLine + 1;
  return 1;
}

function insertAt(line: number, newText: string): TextEdit {
  return { range: { start: { line, character: 0 }, end: { line, character: 0 } }, newText };
}

function abstractMethodStub(name: string, members: ReturnType<typeof getAllMembers>): string {
  const member = members.find((candidate) => candidate.symbol.kind === "method" && candidate.symbol.name === name);
  const signature = member?.symbol.signature ?? `public function ${name}()`;
  return `    ${signature}\n    {\n        // TODO: implementar\n    }\n`;
}

function indentationOf(text: string, line: number): string {
  return /^[ \t]*/.exec(text.split("\n")[line] ?? "")?.[0] ?? "";
}

/** Fase 13 — a minimal `/** ... *\/` skeleton: `@param` per parameter (its native type when there is one, `mixed` otherwise) and `@return` when the symbol has a return type. No descriptions/extra tags — a starting point, not prose generation. */
function buildDocBlockText(symbol: IndexedSymbol, indent: string): string {
  const lines = ["/**"];
  for (const parameter of symbol.parameters ?? []) {
    lines.push(` * @param ${parameter.type ? formatType(parameter.type) : "mixed"} $${parameter.name}`);
  }
  if (symbol.returnType) lines.push(` * @return ${formatType(symbol.returnType)}`);
  lines.push(" */");
  return lines.map((line) => `${indent}${line}`).join("\n") + "\n";
}

/**
 * Fase 7.4: for a "method not found" diagnostic (7.2), a quick fix that
 * appends a stub method to the class it named. Inserted right before the
 * class body's own closing `}` (the class declaration's `range.end`) so it
 * always lands inside the right class regardless of what else is in the
 * body — reusing the diagnostic's own `data` (Fase 7.2) instead of re-parsing
 * its human-readable message.
 *
 * Fase 13 adds three more, all following the same "diagnostic carries typed
 * data, code action reads it" shape — except Generate PHPDoc, which has no
 * diagnostic to key off (a missing docblock isn't an error) and is instead
 * this project's first purely position-based code action, offered whenever
 * `params.range` falls inside a function/method that has none:
 *
 * - Auto-import: one `CodeAction` per candidate class sharing the missing
 *   short name anywhere in the indexed workspace (including PHP core
 *   stubs — both live in the same `SymbolIndex`) — ambiguous by design,
 *   left to the editor's own quick-fix menu, no extra disambiguation UI.
 * - Implement abstract methods: one stub per missing method name, reusing
 *   each member's own already-computed `signature` (Fase 3.7) instead of
 *   reconstructing it.
 */
export function createCodeActionHandler(index: SymbolIndex, crossFileIndex?: CrossFileIndex, getDocumentText?: (uri: string) => string | undefined) {
  return (params: CodeActionParams): CodeAction[] => {
    const actions: CodeAction[] = [];
    const uri = params.textDocument.uri;

    for (const diagnostic of params.context.diagnostics) {
      if (diagnostic.code === MISSING_METHOD_CODE && isMissingMethodData(diagnostic.data)) {
        const { fqn, methodName } = diagnostic.data;
        const targetUri = findIndexedDeclarationUri(index, fqn);
        const className = targetUri ? classNameOf(fqn) : undefined;
        const classSymbol = targetUri && className ? index.findDeclaration(targetUri, className, "class") : undefined;
        if (!targetUri || !classSymbol) continue;

        actions.push({
          title: `Criar método "${methodName}()" em ${fqn}`,
          kind: CodeActionKind.QuickFix,
          diagnostics: [diagnostic],
          edit: { changes: { [targetUri]: [insertAt(classSymbol.range.end.line, `    public function ${methodName}()\n    {\n    }\n\n`)] } },
        });
        continue;
      }

      if (diagnostic.code === CLASS_NOT_FOUND_CODE && isClassNotFoundData(diagnostic.data) && getDocumentText) {
        const text = getDocumentText(uri);
        if (text === undefined) continue;
        const insertLine = findUseInsertionLine(text);

        for (const candidateFqn of findClasslikeCandidatesByShortName(index, diagnostic.data.shortName)) {
          actions.push({
            title: `Importar ${candidateFqn}`,
            kind: CodeActionKind.QuickFix,
            diagnostics: [diagnostic],
            edit: { changes: { [uri]: [insertAt(insertLine, `use ${candidateFqn};\n`)] } },
          });
        }
        continue;
      }

      if (diagnostic.code === MISSING_ABSTRACT_METHODS_CODE && isMissingAbstractMethodsData(diagnostic.data) && crossFileIndex) {
        const { classFqn, methodNames } = diagnostic.data;
        const targetUri = findIndexedDeclarationUri(index, classFqn);
        const className = targetUri ? classNameOf(classFqn) : undefined;
        const classSymbol = targetUri && className ? index.findDeclaration(targetUri, className, "class") : undefined;
        if (!targetUri || !classSymbol) continue;

        const members = getAllMembers(index, crossFileIndex, classFqn);
        const stubs = methodNames.map((name) => abstractMethodStub(name, members)).join("\n");

        actions.push({
          title: methodNames.length === 1 ? `Implementar método abstrato "${methodNames[0]}"` : `Implementar métodos abstratos: ${methodNames.join(", ")}`,
          kind: CodeActionKind.QuickFix,
          diagnostics: [diagnostic],
          edit: { changes: { [targetUri]: [insertAt(classSymbol.range.end.line, `${stubs}\n`)] } },
        });
      }
    }

    if (getDocumentText) {
      const text = getDocumentText(uri);
      const fileIndex = index.getFileIndex(uri);
      if (text !== undefined && fileIndex) {
        for (const symbol of fileIndex.symbols) {
          if ((symbol.kind !== "function" && symbol.kind !== "method") || symbol.docBlock) continue;
          if (!isPositionInRange(params.range.start, symbol.range)) continue;

          const docText = buildDocBlockText(symbol, indentationOf(text, symbol.range.start.line));
          actions.push({
            title: `Gerar PHPDoc para "${symbol.name}"`,
            kind: CodeActionKind.Source,
            edit: { changes: { [uri]: [insertAt(symbol.range.start.line, docText)] } },
          });
        }
      }
    }

    return actions;
  };
}
