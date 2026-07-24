import type { Program } from "php-parser";
import type { Range } from "vscode-languageserver/node";

export type SymbolKind = "class" | "function" | "method" | "property" | "variable";
export type ReferenceKind = "call" | "name" | "variable";

export interface IndexedSymbol {
  name: string;
  kind: SymbolKind;
  range: Range;
  nameRange: Range;
  containerName?: string;
  signature?: string;
}

export interface ReferenceEntry {
  name: string;
  range: Range;
  kind: ReferenceKind;
}

export interface WalkResult {
  symbols: IndexedSymbol[];
  references: ReferenceEntry[];
}

// php-parser's own types.d.ts is imprecise for some fields (e.g. Class.extends
// and Call.what are typed as Identifier but are actually "name" kind nodes at
// runtime — verified empirically). Traversal below dispatches on the real
// `kind` string and duck-types field access instead of trusting those types.
interface PhpPosition {
  line: number;
  column: number;
}
interface PhpLocation {
  start: PhpPosition;
  end: PhpPosition;
}
type AnyNode = Record<string, unknown> & { kind?: string; loc?: PhpLocation | null };

function toRange(loc: PhpLocation): Range {
  return {
    start: { line: loc.start.line - 1, character: loc.start.column },
    end: { line: loc.end.line - 1, character: loc.end.column },
  };
}

function isNode(value: unknown): value is AnyNode {
  return typeof value === "object" && value !== null && typeof (value as AnyNode).kind === "string";
}

function nodeName(node: AnyNode): string | undefined {
  return typeof node.name === "string" ? node.name : undefined;
}

/** Resolves a `Declaration.name`-shaped field (Identifier node, or occasionally a plain string). */
function nameOf(nameField: unknown, fallback: AnyNode): { name: string; range: Range } | undefined {
  if (typeof nameField === "string") {
    return fallback.loc ? { name: nameField, range: toRange(fallback.loc) } : undefined;
  }
  if (isNode(nameField)) {
    const name = nodeName(nameField);
    if (!name) return undefined;
    const loc = nameField.loc ?? fallback.loc;
    return loc ? { name, range: toRange(loc) } : undefined;
  }
  return undefined;
}

function typeNameOf(typeField: unknown): string | undefined {
  return isNode(typeField) ? nodeName(typeField) : undefined;
}

function parameterSignature(param: unknown): string {
  if (!isNode(param)) return "";
  const info = nameOf(param.name, param);
  const typeName = typeNameOf(param.type);
  const paramName = `$${info?.name ?? "?"}`;
  return typeName ? `${typeName} ${paramName}` : paramName;
}

function classSignature(name: string, node: AnyNode): string {
  const extendsName = typeNameOf(node.extends);
  return extendsName ? `class ${name} extends ${extendsName}` : `class ${name}`;
}

function functionSignature(name: string, node: AnyNode, kind: "function" | "method"): string {
  const params = Array.isArray(node.arguments) ? node.arguments.map(parameterSignature).join(", ") : "";
  const returnType = typeNameOf(node.type);
  const suffix = returnType ? `: ${returnType}` : "";
  if (kind === "method") {
    const visibility = typeof node.visibility === "string" ? node.visibility : "public";
    const staticPrefix = node.isStatic === true ? " static" : "";
    return `${visibility}${staticPrefix} function ${name}(${params})${suffix}`;
  }
  return `function ${name}(${params})${suffix}`;
}

export function walk(program: Program): WalkResult {
  const symbols: IndexedSymbol[] = [];
  const references: ReferenceEntry[] = [];

  function visitChildren(children: unknown, containerName: string | undefined): void {
    if (Array.isArray(children)) {
      for (const child of children) visitNode(child, containerName);
    }
  }

  function visitClass(node: AnyNode): void {
    const info = nameOf(node.name, node);
    if (info && node.loc) {
      symbols.push({
        name: info.name,
        kind: "class",
        range: toRange(node.loc),
        nameRange: info.range,
        signature: classSignature(info.name, node),
      });
    }
    const ext = node.extends;
    if (isNode(ext) && ext.loc) {
      const extName = nodeName(ext);
      if (extName) references.push({ name: extName, range: toRange(ext.loc), kind: "name" });
    }
    visitChildren(node.body, info?.name);
  }

  function visitFunctionLike(node: AnyNode, kind: "function" | "method", containerName: string | undefined): void {
    const info = nameOf(node.name, node);
    if (info && node.loc) {
      symbols.push({
        name: info.name,
        kind,
        range: toRange(node.loc),
        nameRange: info.range,
        containerName,
        signature: functionSignature(info.name, node, kind),
      });
    }
    // descend into parameters (default-value expressions may contain calls) and the body
    visitChildren(node.arguments, info?.name ?? containerName);
    visitNode(node.body, info?.name ?? containerName);
  }

  function visitProperty(node: AnyNode, containerName: string | undefined): void {
    const info = nameOf(node.name, node);
    if (info && node.loc) {
      symbols.push({
        name: info.name,
        kind: "property",
        range: toRange(node.loc),
        nameRange: info.range,
        containerName,
      });
    }
    visitNode(node.value, containerName);
  }

  function visitCall(node: AnyNode, containerName: string | undefined): void {
    const callee = node.what;
    if (isNode(callee) && callee.loc) {
      const name = nodeName(callee);
      if (name) references.push({ name, range: toRange(callee.loc), kind: "call" });
    }
    visitChildren(node.arguments, containerName);
  }

  function visitVariable(node: AnyNode): void {
    if (typeof node.name === "string" && node.loc) {
      references.push({ name: node.name, range: toRange(node.loc), kind: "variable" });
    }
  }

  function visitNode(node: unknown, containerName: string | undefined): void {
    if (!isNode(node)) return;
    switch (node.kind) {
      case "program":
      case "namespace":
      case "block":
        visitChildren(node.children, containerName);
        return;
      case "class":
        visitClass(node);
        return;
      case "function":
        visitFunctionLike(node, "function", containerName);
        return;
      case "method":
        visitFunctionLike(node, "method", containerName);
        return;
      case "propertystatement":
        visitChildren(node.properties, containerName);
        return;
      case "property":
        visitProperty(node, containerName);
        return;
      case "call":
        visitCall(node, containerName);
        return;
      case "variable":
        visitVariable(node);
        return;
      default:
        // Generic fallback for every other expression/statement kind (bin, return,
        // assign, string, etc.) — descend into own properties that look like a node
        // or an array of nodes, without interpreting their meaning. This reaches
        // call/variable references buried in expressions without hand-enumerating
        // every expression shape php-parser produces (dozens of kinds, most of
        // which Phase 1 has no use for beyond "keep walking through them").
        for (const value of Object.values(node)) {
          if (isNode(value)) visitNode(value, containerName);
          else if (Array.isArray(value)) visitChildren(value, containerName);
        }
    }
  }

  visitNode(program, undefined);
  return { symbols, references };
}
