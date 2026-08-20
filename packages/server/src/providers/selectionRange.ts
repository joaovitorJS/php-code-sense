import type { Position, Range, SelectionRange, SelectionRangeParams } from "vscode-languageserver/node";
import { isNode, toRange } from "../indexer/walk";
import { parseDocument } from "../parser/parseDocument";

const IGNORED_KEYS = new Set(["kind", "loc", "leadingComments", "trailingComments"]);

function isPositionInRange(position: Position, range: Range): boolean {
  if (position.line < range.start.line || position.line > range.end.line) return false;
  if (position.line === range.start.line && position.character < range.start.character) return false;
  if (position.line === range.end.line && position.character > range.end.character) return false;
  return true;
}

function rangesEqual(a: Range, b: Range): boolean {
  return a.start.line === b.start.line && a.start.character === b.start.character && a.end.line === b.end.line && a.end.character === b.end.character;
}

/**
 * Fase 12: `selectionRange` is the first provider that needs the real
 * parent/child AST shape, not just the flat `symbols`/`references` the
 * indexer already extracts — so it walks the raw `php-parser` tree directly,
 * generically (same duck-typing `walk.ts`'s own fallback traversal already
 * uses for "descend into anything that looks like a node or an array of
 * nodes" — just building a root-to-innermost path here instead of extracting
 * symbols). Consecutive ancestors with an identical range (a common AST
 * shape — e.g. an `expressionstatement` wrapping a single `call` with the
 * same span) collapse into one step, so "expand selection" never produces a
 * no-op jump.
 */
function collectAncestorRanges(node: unknown, position: Position, path: Range[]): Range[] {
  if (!isNode(node)) return path;

  let next = path;
  if (node.loc) {
    const range = toRange(node.loc);
    if (!isPositionInRange(position, range)) return path;
    const last = next[next.length - 1];
    if (!last || !rangesEqual(last, range)) next = [...next, range];
  }

  for (const [key, value] of Object.entries(node)) {
    if (IGNORED_KEYS.has(key)) continue;
    if (Array.isArray(value)) {
      for (const child of value) next = collectAncestorRanges(child, position, next);
    } else if (isNode(value)) {
      next = collectAncestorRanges(value, position, next);
    }
  }

  return next;
}

/** `ranges` is root-first (largest range first); folding forward builds the linked list innermost-first, `.parent` growing outward — exactly what `SelectionRange`/"expand selection" expects. */
function buildSelectionRange(ranges: Range[], fallback: Range): SelectionRange {
  let current: SelectionRange | undefined;
  for (const range of ranges) current = { range, parent: current };
  return current ?? { range: fallback };
}

/**
 * `getDocumentText` is the same live-buffer-first accessor `index.ts` already
 * builds for plugins (`documents.get(uri)?.getText()`, falling back to disk)
 * — re-parsing needs the current text, and nothing else in the server keeps
 * a parsed `Program` around after indexing (see `symbolIndex.ts`).
 */
export function createSelectionRangeHandler(getDocumentText: (uri: string) => string | undefined) {
  return (params: SelectionRangeParams): SelectionRange[] => {
    const text = getDocumentText(params.textDocument.uri);
    if (text === undefined) {
      return params.positions.map((position) => ({ range: { start: position, end: position } }));
    }

    const { ast } = parseDocument(params.textDocument.uri, text);
    return params.positions.map((position) => {
      const ranges = collectAncestorRanges(ast, position, []);
      return buildSelectionRange(ranges, { start: position, end: position });
    });
  };
}
