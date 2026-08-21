import type { PluginContext, VirtualMember } from "@php-code-sense/shared";

const HINTS_FILE = "ide.json";

interface ManualHintsFile {
  [fqn: string]: {
    properties?: Record<string, string>;
    methods?: Record<string, string>;
  };
}

/** `undefined` for anything not a plain object keyed by FQN, each value itself a plain object — same "diagnóstico ausente é melhor que falso positivo" philosophy as everywhere else this project reads user-authored data. */
function parseHintsFile(text: string): ManualHintsFile | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as ManualHintsFile) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Fase 15: a project-authored `ide.json` at the workspace root — declares
 * magic properties/methods for a class without needing a docblock in the
 * source itself (e.g. for a trait-injected macro, or a property only ever
 * set via `__set`). Format:
 * ```json
 * { "App\\Models\\Post": { "properties": { "slug": "string" }, "methods": { "scopeActive": "static" } } }
 * ```
 * Applies to any class, not just Eloquent models — a plugin-independent,
 * standalone contributor (unlike `eloquent.ts`'s other `VirtualMember`
 * sources, which all gate on `isEloquentModel`).
 */
export function provideManualHintVirtualMembers(fqn: string, context: PluginContext): VirtualMember[] {
  const found = context.resolveWorkspaceFile(HINTS_FILE);
  if (!found) return [];

  const text = context.getDocumentText(found.uri);
  const hints = text ? parseHintsFile(text) : undefined;
  const entry = hints?.[fqn];
  if (!entry) return [];

  return [
    ...Object.entries(entry.properties ?? {}).map(([name, type]): VirtualMember => ({ name, kind: "property", type })),
    ...Object.entries(entry.methods ?? {}).map(([name, type]): VirtualMember => ({ name, kind: "method", type })),
  ];
}
