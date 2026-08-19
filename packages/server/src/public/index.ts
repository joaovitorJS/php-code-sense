/**
 * Only entry point a framework layer (e.g. the Laravel plugin) may import from
 * the server — never reach into src/internal/* directly (see CLAUDE.md rule 5).
 * `registerPlugin` feeds the same registry every core provider consults
 * (definition.ts, completion.ts) — wired in Fase 4.
 */
export { registerPlugin } from "../pluginRegistry";
export { startServer } from "../index";
