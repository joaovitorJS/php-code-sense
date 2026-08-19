import type { FrameworkPlugin } from "@php-code-sense/shared";

const plugins: FrameworkPlugin[] = [];

/** Registers a framework plugin — called before `startServer()`, from a composition root that also imports the plugin itself (never from server code, which must not import a plugin — CLAUDE.md §1). */
export function registerPlugin(plugin: FrameworkPlugin): void {
  plugins.push(plugin);
}

export function getRegisteredPlugins(): readonly FrameworkPlugin[] {
  return plugins;
}
