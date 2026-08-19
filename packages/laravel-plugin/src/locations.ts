import type { Location, SymbolLocation } from "@php-code-sense/shared";

export function toLocation(location: SymbolLocation): Location {
  return {
    uri: location.uri,
    range: { start: { line: location.line, character: location.character }, end: { line: location.line, character: location.character } },
  };
}

/** `"admin.dashboard"` → `"resources/views/admin/dashboard.blade.php"` (dot segments become directories) — the convention `view()`, `@extends`, `@include`, and `@component` all resolve view names through. */
export function viewRelativePath(name: string): string {
  return `resources/views/${name.replace(/\./g, "/")}.blade.php`;
}
