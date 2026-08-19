import type { CompletionItem, Location, PluginContext, Position } from "@php-code-sense/shared";
import { toLocation, viewRelativePath } from "../locations";
import { bladeVariablePartial, parseBladeDirectives } from "./bladeParser";

// LSP's CompletionItemKind.Variable (6) — a raw literal to avoid a direct
// dependency on vscode-languageserver-types just for one enum member.
const VARIABLE_COMPLETION_KIND = 6;

function isBladeFile(uri: string): boolean {
  return uri.endsWith(".blade.php");
}

/** The view's dotted name for a `.blade.php` file (e.g. `"admin.dashboard"` for `resources/views/admin/dashboard.blade.php`) — the inverse of `viewRelativePath`. `undefined` outside `resources/views/` or the workspace root. */
function viewNameOf(uri: string, context: PluginContext): string | undefined {
  const relativePath = context.relativePathOf(uri);
  if (!relativePath?.startsWith("resources/views/") || !relativePath.endsWith(".blade.php")) return undefined;
  return relativePath.slice("resources/views/".length, -".blade.php".length).split("/").join(".");
}

/** Fase 6: `@extends`/`@include`/`@component`'s string argument → the Blade view file it names. */
export function provideBladeDefinition(uri: string, position: Position, context: PluginContext): Location | undefined {
  if (!isBladeFile(uri)) return undefined;

  const text = context.getDocumentText(uri);
  if (!text) return undefined;

  const directive = parseBladeDirectives(text).find(
    (d) => d.line === position.line && position.character >= d.startCharacter && position.character <= d.endCharacter,
  );
  if (!directive) return undefined;

  const found = context.resolveWorkspaceFile(viewRelativePath(directive.value));
  return found ? toLocation(found) : undefined;
}

/** Fase 6: `{{ $ }}`/`{!! !!}` — suggests the variables this view was actually handed, read from the `view('this-name', [...])`/`compact(...)` call that renders it. */
export function provideBladeCompletionItems(uri: string, position: Position, context: PluginContext): CompletionItem[] {
  if (!isBladeFile(uri)) return [];

  const text = context.getDocumentText(uri);
  if (!text) return [];

  const line = text.split("\n")[position.line] ?? "";
  const partial = bladeVariablePartial(line.slice(0, position.character));
  if (partial === undefined) return [];

  const viewName = viewNameOf(uri, context);
  if (!viewName) return [];

  return context
    .getCallDataKeys("view", viewName)
    .filter((key) => key.toLowerCase().startsWith(partial.toLowerCase()))
    .map((key) => ({ label: key, kind: VARIABLE_COMPLETION_KIND, insertText: key }));
}
