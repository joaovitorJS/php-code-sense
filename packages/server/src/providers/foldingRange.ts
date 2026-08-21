import { FoldingRangeKind, type FoldingRange, type FoldingRangeParams } from "vscode-languageserver/node";
import { isNode, toRange } from "../indexer/walk";
import { parseDocument } from "../parser/parseDocument";

// A classlike's own body isn't wrapped in a separate `block` node (its
// members are direct children), so it needs its own entry here — but every
// brace-delimited body a method/closure/if/for/foreach/while/do/switch/
// case/try/catch/finally has is already a generic `block` node with its own
// `.loc`, so folding on `block` alone covers every one of those for free,
// with no need to enumerate each control-structure kind separately (verified
// empirically via a raw php-parser AST dump — see Fase 17.3 plan notes).
const FOLDABLE_KINDS = new Set(["class", "interface", "trait", "enum", "block", "array"]);

function collectFoldingRanges(node: unknown, ranges: FoldingRange[]): void {
  if (!isNode(node)) return;

  if (node.loc && typeof node.kind === "string" && FOLDABLE_KINDS.has(node.kind)) {
    const range = toRange(node.loc);
    if (range.end.line > range.start.line) ranges.push({ startLine: range.start.line, endLine: range.end.line });
  }

  for (const [key, value] of Object.entries(node)) {
    // `leadingComments`/`trailingComments` skipped same as `selectionRange.ts`
    // does — `comments` (the Program node's own flat list, read separately
    // below) skipped so a comment's span isn't considered twice.
    if (key === "kind" || key === "loc" || key === "leadingComments" || key === "trailingComments" || key === "comments") continue;
    if (Array.isArray(value)) {
      for (const child of value) collectFoldingRanges(child, ranges);
    } else if (isNode(value)) {
      collectFoldingRanges(value, ranges);
    }
  }
}

/**
 * `php-parser`'s `Program` node exposes every comment in the file as a flat
 * `comments` array — independent of whether it's attached to a declaration
 * as a `leadingComments` entry — so a standalone `/* *\/` block (not
 * documenting anything) folds too, not just docblocks. `commentline` (`//`)
 * entries are always single-line by definition, so only `commentblock` is
 * ever multi-line here.
 */
function collectCommentFoldingRanges(ast: unknown): FoldingRange[] {
  if (!isNode(ast) || !Array.isArray(ast.comments)) return [];

  const ranges: FoldingRange[] = [];
  for (const comment of ast.comments) {
    if (!isNode(comment) || comment.kind !== "commentblock" || !comment.loc) continue;
    const range = toRange(comment.loc);
    if (range.end.line > range.start.line) ranges.push({ startLine: range.start.line, endLine: range.end.line, kind: FoldingRangeKind.Comment });
  }
  return ranges;
}

/**
 * Fase 17.3: `textDocument/foldingRange` — walks the raw `php-parser` tree
 * directly (same reasoning as `selectionRange.ts`: this needs the real
 * parent/child AST shape, not the flat `symbols`/`references` the indexer
 * extracts), re-parsing the live buffer rather than consulting the Symbol
 * Table. Gap accepted, documented: a `switch` `case`'s own body `block`
 * starts one line after the `case X:` line itself (the block only covers
 * the executable statements) — folding on just that `block` means the
 * marker starts a line late rather than at the `case` line; fixing that
 * would need parent-aware special-casing for a rare enough shape that it
 * isn't worth the complexity. PHP has no bracketed import syntax to group
 * into a `FoldingRangeKind.Imports` region either (unlike JS/TS) — not
 * attempted.
 */
export function createFoldingRangeHandler(getDocumentText: (uri: string) => string | undefined) {
  return (params: FoldingRangeParams): FoldingRange[] => {
    const text = getDocumentText(params.textDocument.uri);
    if (text === undefined) return [];

    const { ast } = parseDocument(params.textDocument.uri, text);
    const ranges: FoldingRange[] = [];
    collectFoldingRanges(ast, ranges);
    ranges.push(...collectCommentFoldingRanges(ast));
    return ranges;
  };
}
