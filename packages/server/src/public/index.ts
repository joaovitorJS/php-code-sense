import type { FrameworkPlugin } from "@php-code-sense/shared";

/**
 * Only entry point a framework layer (e.g. the Laravel plugin) may import from
 * the server — never reach into src/internal/* directly (see CLAUDE.md rule 5).
 * No dispatch wiring yet: Fase 0 only establishes the contract boundary, the
 * actual provider-pipeline integration lands with the Symbol Table (Fase 3/4).
 */
export function registerPlugin(plugin: FrameworkPlugin): void {
  void plugin;
}
