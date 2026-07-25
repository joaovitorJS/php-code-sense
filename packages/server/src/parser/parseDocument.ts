import { Engine } from "php-parser";
import type { Program } from "php-parser";

export interface ParsedDocument {
  uri: string;
  ast: Program;
  errors: Program["errors"];
}

/**
 * suppressErrors + withPositions are required for an LSP: documents are parsed
 * mid-edit (possibly syntactically invalid), and every node needs `loc` to be
 * mappable back to an LSP Range.
 */
export function parseDocument(uri: string, text: string): ParsedDocument {
  const parser = new Engine({
    parser: { extractDoc: true, suppressErrors: true },
    ast: { withPositions: true },
  });
  const ast = parser.parseCode(text, uri);
  return { uri, ast, errors: ast.errors };
}
