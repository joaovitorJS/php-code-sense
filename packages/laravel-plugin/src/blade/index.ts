import type { CompletionItem, Location, PluginContext, Position } from "@php-code-sense/shared";
import { toLocation, viewRelativePath } from "../locations";
import {
  bladeDirectivePartial,
  bladeVariablePartial,
  componentClassNameFromTag,
  parseBladeComponentTags,
  parseBladeDirectives,
} from "./bladeParser";

// LSP's CompletionItemKind.Variable (6) — a raw literal to avoid a direct
// dependency on vscode-languageserver-types just for one enum member.
const VARIABLE_COMPLETION_KIND = 6;
// LSP's CompletionItemKind.Keyword (14).
const DIRECTIVE_COMPLETION_KIND = 14;

const COMPONENT_CLASS_NAMESPACE = "App\\View\\Components\\";

// Fase 10.6: a representative subset of Blade's built-in directives (not the
// full reference) — same "static table" pattern as `facades.ts`/`validationRules.ts`.
const BLADE_DIRECTIVES = [
  "if",
  "elseif",
  "else",
  "endif",
  "unless",
  "endunless",
  "isset",
  "endisset",
  "empty",
  "endempty",
  "foreach",
  "endforeach",
  "forelse",
  "endforelse",
  "for",
  "endfor",
  "while",
  "endwhile",
  "switch",
  "case",
  "break",
  "default",
  "endswitch",
  "php",
  "endphp",
  "extends",
  "include",
  "includeIf",
  "includeWhen",
  "component",
  "endcomponent",
  "props",
  "section",
  "endsection",
  "yield",
  "show",
  "stop",
  "parent",
  "push",
  "endpush",
  "prepend",
  "endprepend",
  "stack",
  "auth",
  "endauth",
  "guest",
  "endguest",
  "can",
  "endcan",
  "cannot",
  "endcannot",
  "csrf",
  "method",
  "json",
  "class",
  "error",
  "enderror",
];

function isBladeFile(uri: string): boolean {
  return uri.endsWith(".blade.php");
}

/** The view's dotted name for a `.blade.php` file (e.g. `"admin.dashboard"` for `resources/views/admin/dashboard.blade.php`) — the inverse of `viewRelativePath`. `undefined` outside `resources/views/` or the workspace root. */
function viewNameOf(uri: string, context: PluginContext): string | undefined {
  const relativePath = context.relativePathOf(uri);
  if (!relativePath?.startsWith("resources/views/") || !relativePath.endsWith(".blade.php")) return undefined;
  return relativePath.slice("resources/views/".length, -".blade.php".length).split("/").join(".");
}

/**
 * Fase 6: `@extends`/`@include`/`@component`'s string argument → the Blade
 * view file it names. Fase 10.6 adds `<x-name>` component tags: a class
 * component (`App\View\Components\Name`) is tried first, falling back to an
 * anonymous Blade-only component (`resources/views/components/name.blade.php`)
 * when no such class is indexed.
 */
export function provideBladeDefinition(uri: string, position: Position, context: PluginContext): Location | undefined {
  if (!isBladeFile(uri)) return undefined;

  const text = context.getDocumentText(uri);
  if (!text) return undefined;

  const directive = parseBladeDirectives(text).find(
    (d) => d.line === position.line && position.character >= d.startCharacter && position.character <= d.endCharacter,
  );
  if (directive) {
    const found = context.resolveWorkspaceFile(viewRelativePath(directive.value));
    return found ? toLocation(found) : undefined;
  }

  const component = parseBladeComponentTags(text).find(
    (c) => c.line === position.line && position.character >= c.startCharacter && position.character <= c.endCharacter,
  );
  if (component) {
    const classLocation = context.findClassLocation(COMPONENT_CLASS_NAMESPACE + componentClassNameFromTag(component.tagName));
    if (classLocation) return classLocation;

    const found = context.resolveWorkspaceFile(viewRelativePath(`components.${component.tagName}`));
    return found ? toLocation(found) : undefined;
  }

  return undefined;
}

/**
 * Fase 6: `{{ $ }}`/`{!! !!}` — suggests the variables this view was actually
 * handed, read from the `view('this-name', [...])`/`compact(...)` call that
 * renders it. Fase 10.6 adds directive-name completion right after an `@`.
 */
export function provideBladeCompletionItems(uri: string, position: Position, context: PluginContext): CompletionItem[] {
  if (!isBladeFile(uri)) return [];

  const text = context.getDocumentText(uri);
  if (!text) return [];

  const line = text.split("\n")[position.line] ?? "";
  const prefix = line.slice(0, position.character);

  const directivePartial = bladeDirectivePartial(prefix);
  if (directivePartial !== undefined) {
    return BLADE_DIRECTIVES.filter((directive) => directive.startsWith(directivePartial)).map((directive) => ({
      label: `@${directive}`,
      kind: DIRECTIVE_COMPLETION_KIND,
      insertText: directive,
    }));
  }

  const partial = bladeVariablePartial(prefix);
  if (partial === undefined) return [];

  const viewName = viewNameOf(uri, context);
  if (!viewName) return [];

  return context
    .getCallDataKeys("view", viewName)
    .filter((key) => key.toLowerCase().startsWith(partial.toLowerCase()))
    .map((key) => ({ label: key, kind: VARIABLE_COMPLETION_KIND, insertText: key }));
}
