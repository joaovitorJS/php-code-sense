import { startServer } from "./index";

/**
 * The actual process entry point for running the pure-PHP server standalone
 * (`node dist/index.js`, per `esbuild.config.mjs`'s `entryPoints`) — anyone
 * who wants PHP-only support with no Laravel plugin runs this build directly.
 *
 * `index.ts` itself must stay a plain library module with no self-executing
 * side effect: `packages/laravel-plugin/src/bootstrap.ts` also imports
 * `startServer` from it (via `@php-code-sense/server/public`) and calls it
 * explicitly after `registerPlugin`. A previous version of `index.ts` guarded
 * its own auto-start with `if (require.main === module)`, intending it to
 * fire only when `index.ts` was run directly — but esbuild bundling inlines
 * that check into whatever single file it ends up compiled into, so once
 * `copy-server-bundle.mjs` copies laravel-plugin's bundled `bootstrap.js`
 * into the packaged extension's `dist/server/index.js`, the guard's own
 * bundled copy became true too: the packaged extension actually ran
 * `startServer()` twice — once via `bootstrap.ts`'s explicit call, once via
 * the inlined guard — each opening its own `connection` on the same
 * stdin/stdout, so every request/notification the real editor sent got
 * answered twice. Moving the unconditional call to its own file removes the
 * ambiguity: this file always means "start", nothing bundled with it ever
 * contains a second copy of that decision.
 */
startServer();
