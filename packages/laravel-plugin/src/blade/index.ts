import type { CompletionItem, Location, PluginContext, Position } from "@php-code-sense/shared";
import { toLocation, viewRelativePath } from "../locations";
import {
  bladeDirectivePartial,
  bladeSectionNamePartial,
  bladeVariablePartial,
  componentClassNameFromTag,
  parseBladeComponentTags,
  parseBladeDirectives,
  parseBladeSectionNames,
} from "./bladeParser";

// LSP's CompletionItemKind.Variable (6) — a raw literal to avoid a direct
// dependency on vscode-languageserver-types just for one enum member.
const VARIABLE_COMPLETION_KIND = 6;
// LSP's CompletionItemKind.Keyword (14).
const DIRECTIVE_COMPLETION_KIND = 14;
// LSP's CompletionItemKind.Field (5) — a declared "slot" name, neither a
// variable nor a keyword.
const SECTION_NAME_COMPLETION_KIND = 5;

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

/**
 * Fase 16: `Blade::directive('name', ...)`/`Blade::if('name', ...)`
 * registrations from anywhere in the project (typically a service
 * provider's `boot()`) — already indexed by the core as a generic
 * string-argument reference (`findCallArgumentValues`), the same way it
 * indexes any other call's first string-literal argument. `Blade::if(...)`
 * has no collision risk (`if` isn't a callable identifier in PHP outside
 * this exact shape); `Blade::directive(...)` could in principle collide
 * with an unrelated method literally named `directive` — accepted gap, same
 * "the plugin decides what a capture means" philosophy used elsewhere.
 */
function customDirectiveNames(context: PluginContext): string[] {
  return [...context.findCallArgumentValues("directive"), ...context.findCallArgumentValues("if")];
}

/**
 * Fase 16: every `@section`/`@yield` name declared anywhere up this view's
 * own `@extends` chain — e.g. for a view `@extends`ing `layouts.app`, which
 * itself `@extends`es `layouts.base`, this walks both ancestors and merges
 * their section names. `visited` guards against ever revisiting the same
 * resolved file (a real Blade project can't actually cycle, but nothing
 * here depends on that being true) — no separate depth cap needed, the
 * guard alone guarantees termination.
 */
function collectAncestorSectionNames(uri: string, context: PluginContext): string[] {
  const names = new Set<string>();
  const visited = new Set<string>([uri]);
  let currentText = context.getDocumentText(uri);

  while (currentText) {
    const extendsDirective = parseBladeDirectives(currentText).find((d) => d.directive === "extends");
    if (!extendsDirective) break;

    const parent = context.resolveWorkspaceFile(viewRelativePath(extendsDirective.value));
    if (!parent || visited.has(parent.uri)) break;
    visited.add(parent.uri);

    const parentText = context.getDocumentText(parent.uri);
    if (!parentText) break;
    for (const name of parseBladeSectionNames(parentText)) names.add(name);
    currentText = parentText;
  }

  return [...names];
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
 * renders it. Fase 10.6 adds directive-name completion right after an `@`
 * (native + Fase 16's project-registered custom ones). Fase 16 also adds
 * `@section('...'`/`@yield('...'` completion, suggesting names already
 * declared up this view's own `@extends` chain.
 */
export function provideBladeCompletionItems(uri: string, position: Position, context: PluginContext): CompletionItem[] {
  if (!isBladeFile(uri)) return [];

  const text = context.getDocumentText(uri);
  if (!text) return [];

  const line = text.split("\n")[position.line] ?? "";
  const prefix = line.slice(0, position.character);

  const directivePartial = bladeDirectivePartial(prefix);
  if (directivePartial !== undefined) {
    const allDirectiveNames = new Set([...BLADE_DIRECTIVES, ...customDirectiveNames(context)]);
    return [...allDirectiveNames]
      .filter((directive) => directive.startsWith(directivePartial))
      .map((directive) => ({ label: `@${directive}`, kind: DIRECTIVE_COMPLETION_KIND, insertText: directive }));
  }

  const sectionNamePartial = bladeSectionNamePartial(prefix);
  if (sectionNamePartial !== undefined) {
    return collectAncestorSectionNames(uri, context)
      .filter((name) => name.startsWith(sectionNamePartial))
      .map((name) => ({ label: name, kind: SECTION_NAME_COMPLETION_KIND, insertText: name }));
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
