import { registerPlugin, startServer } from "@php-code-sense/server/public";
import { laravelPlugin } from "./index";

/**
 * Fase 4: the actual composition root the packaged extension launches — the
 * only place allowed to import both `@php-code-sense/server` (for `startServer`)
 * and this plugin, since `server` itself must never import a plugin (CLAUDE.md
 * §1). `registerPlugin` must run before `startServer`, since the server reads
 * the plugin registry per-request, not at some fixed startup snapshot.
 */
registerPlugin(laravelPlugin);
startServer();
